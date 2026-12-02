/**
 * End-to-end check of Tagih on a local Aevum fork (chain 440050):
 *   create invoice → pay standard → pay gasless via the web relayer →
 *   cancel invoice → relayer refuses a tampered amount.
 *
 *   # terminal 1: make fork
 *   # terminal 2: make deploy-invoice-fork   (note the Invoice address)
 *   # terminal 3: pnpm dev  (in web/, with NEXT_PUBLIC_NETWORKS=fork +
 *   #             NEXT_PUBLIC_INVOICE_FORK=<address> + RELAYER_PRIVATE_KEY set)
 *   RPC_URL=http://127.0.0.1:8555 INVOICE_ADDRESS=0x... MERCHANT_KEY=0x... BUYER_KEY=0x... \
 *     pnpm example e2e-fork
 *
 * Keys here must be anvil's public default test accounts (fork/local only, never
 * real funds). Derive them with:
 *   cast wallet private-key --mnemonic "test test test test test test test test test test test junk" --mnemonic-index N
 * Merchant = anvil #0, buyer = anvil #1, relayer = anvil #2 (in web/.env.local).
 */
import { createWalletClient, http, keccak256, parseUnits, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevumFork, erc20Abi, invoiceAbi, invoiceTypedData, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import { connect, requiredAddress, requiredKey } from "./env";

const { client, chain, rpcUrl } = await connect();
if (chain.id !== aevumFork.id) {
  console.error(`This check needs the fork (chain ${aevumFork.id}). Got chain ${chain.id} from ${rpcUrl}. Run: make fork`);
  process.exit(1);
}
const INVOICE = requiredAddress("INVOICE_ADDRESS");
const RELAY = process.env.RELAY_URL?.trim() || "http://localhost:3000/api/relay";
const merchant = privateKeyToAccount(requiredKey("MERCHANT_KEY"));
const buyer = privateKeyToAccount(requiredKey("BUYER_KEY"));
const merchantClient = createWalletClient({ account: merchant, chain, transport: http(rpcUrl) });
const buyerClient = createWalletClient({ account: buyer, chain, transport: http(rpcUrl) });

const randId = () => keccak256(toHex(crypto.getRandomValues(new Uint8Array(32))));

async function waitTx(hash: `0x${string}`) {
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`tx reverted: ${hash}`);
  return receipt;
}

const results: { name: string; ok: boolean; extra?: string }[] = [];
function check(name: string, ok: boolean, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) process.exitCode = 1;
}

async function main() {
  // 0. Sanity: contract + merchant on the fork.
  const token = await client.readContract({ address: INVOICE, abi: invoiceAbi, functionName: "token" });
  const merch = await client.readContract({ address: INVOICE, abi: invoiceAbi, functionName: "merchant" });
  check("Invoice.token() is real tUSD8", token.toLowerCase() === TUSD8_ADDRESS.toLowerCase(), token);
  check("Invoice.merchant() is the merchant key", merch.toLowerCase() === merchant.address.toLowerCase(), merch);

  // 1. Merchant creates invoice #1 (12.50 tUSD8, due in 7 days), buyer pays STANDARD.
  const id1 = randId();
  const amount1 = parseUnits("12.50", 6);
  const due1 = BigInt(Math.floor(Date.now() / 1000) + 7 * 86400);
  let hash = await merchantClient.writeContract({
    address: INVOICE,
    abi: invoiceAbi,
    functionName: "createInvoice",
    args: [id1, amount1, due1, "Jasa desain logo", "E2E fork: standard"],
  });
  let receipt = await waitTx(hash);
  check("createInvoice #1 mined", true, `tx ${hash} block ${receipt.blockNumber}`);
  const inv1 = await client.readContract({ address: INVOICE, abi: invoiceAbi, functionName: "invoiceOf", args: [id1] });
  check("invoiceOf #1 stores amount + title", inv1.amount === amount1 && inv1.title === "Jasa desain logo");

  const merchantBefore = await client.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [merchant.address] });
  hash = await buyerClient.writeContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "approve", args: [INVOICE, amount1] });
  await waitTx(hash);
  hash = await buyerClient.writeContract({ address: INVOICE, abi: invoiceAbi, functionName: "pay", args: [id1] });
  receipt = await waitTx(hash);
  const merchantAfter = await client.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [merchant.address] });
  check("pay #1 (standard) moved exactly 12.50 tUSD8 to merchant", merchantAfter - merchantBefore === amount1, `tx ${hash}`);
  check("isPaid #1 is true", (await client.readContract({ address: INVOICE, abi: invoiceAbi, functionName: "isPaid", args: [id1] })) === true);

  // Second payment must revert.
  try {
    hash = await buyerClient.writeContract({ address: INVOICE, abi: invoiceAbi, functionName: "pay", args: [id1] });
    await waitTx(hash);
    check("second pay #1 reverts", false, "it mined!");
  } catch {
    check("second pay #1 reverts", true, "AlreadyPaid");
  }

  // 2. Merchant creates invoice #2 (5.00 tUSD8, no due date), buyer pays GASLESS via the relay.
  const id2 = randId();
  const amount2 = parseUnits("5", 6);
  hash = await merchantClient.writeContract({
    address: INVOICE,
    abi: invoiceAbi,
    functionName: "createInvoice",
    args: [id2, amount2, 0n, "Langganan bulanan", "E2E fork: gasless"],
  });
  await waitTx(hash);
  check("createInvoice #2 mined", true);

  const nonce = await client.readContract({ address: INVOICE, abi: invoiceAbi, functionName: "authorizationNonce", args: [id2] });
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 600);
  const signature = await buyerClient.signTypedData({
    account: buyer,
    ...invoiceTypedData(chain.id, TUSD8_ADDRESS, { from: buyer.address, to: INVOICE, value: amount2, validAfter: 0n, validBefore, nonce }),
  });
  const res = await fetch(RELAY, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "invoice",
      chainId: chain.id,
      invoiceId: id2,
      from: buyer.address,
      amount: amount2.toString(),
      validAfter: "0",
      validBefore: validBefore.toString(),
      signature,
    }),
  });
  const data = (await res.json()) as { hash?: `0x${string}`; error?: string };
  check("relay accepted gasless payment for #2", res.ok && Boolean(data.hash), res.ok ? `tx ${data.hash}` : JSON.stringify(data));
  if (data.hash) {
    receipt = await waitTx(data.hash);
    check("relay tx mined", true, `block ${receipt.blockNumber}`);
  }
  check(
    "isPaid #2 is true (gasless)",
    (await client.readContract({ address: INVOICE, abi: invoiceAbi, functionName: "isPaid", args: [id2] })) === true,
  );
  const inv2 = await client.readContract({ address: INVOICE, abi: invoiceAbi, functionName: "invoiceOf", args: [id2] });
  check("invoice #2 payer is the buyer", inv2.payer.toLowerCase() === buyer.address.toLowerCase());

  // 3. Merchant creates invoice #3 and cancels it; paying it must fail.
  const id3 = randId();
  hash = await merchantClient.writeContract({
    address: INVOICE,
    abi: invoiceAbi,
    functionName: "createInvoice",
    args: [id3, parseUnits("1", 6), 0n, "Dibatalkan", "E2E fork: cancel"],
  });
  await waitTx(hash);
  hash = await merchantClient.writeContract({ address: INVOICE, abi: invoiceAbi, functionName: "cancelInvoice", args: [id3] });
  await waitTx(hash);
  check(
    "isCancelled #3 is true",
    (await client.readContract({ address: INVOICE, abi: invoiceAbi, functionName: "isCancelled", args: [id3] })) === true,
  );
  try {
    hash = await buyerClient.writeContract({ address: INVOICE, abi: invoiceAbi, functionName: "pay", args: [id3] });
    await waitTx(hash);
    check("pay #3 (cancelled) reverts", false, "it mined!");
  } catch {
    check("pay #3 (cancelled) reverts", true, "InvoiceIsCancelled");
  }

  // 4. Relay refuses a wrong amount (dust / tampered signature value).
  const id4 = randId();
  hash = await merchantClient.writeContract({
    address: INVOICE,
    abi: invoiceAbi,
    functionName: "createInvoice",
    args: [id4, parseUnits("7", 6), 0n, "Anti dust", "E2E fork: relay guard"],
  });
  await waitTx(hash);
  const nonce4 = await client.readContract({ address: INVOICE, abi: invoiceAbi, functionName: "authorizationNonce", args: [id4] });
  const sig4 = await buyerClient.signTypedData({
    account: buyer,
    ...invoiceTypedData(chain.id, TUSD8_ADDRESS, { from: buyer.address, to: INVOICE, value: parseUnits("7", 6), validAfter: 0n, validBefore, nonce: nonce4 }),
  });
  const res4 = await fetch(RELAY, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "invoice",
      chainId: chain.id,
      invoiceId: id4,
      from: buyer.address,
      amount: parseUnits("0.01", 6).toString(), // tampered: 0.01 instead of 7
      validAfter: "0",
      validBefore: validBefore.toString(),
      signature: sig4,
    }),
  });
  check("relay refuses tampered amount (0.01 vs 7.00)", !res4.ok, `HTTP ${res4.status}: ${JSON.stringify(await res4.json())}`);

  console.log("\n---");
  console.log(`Invoice contract (fork): ${INVOICE}`);
  console.log(`Invoice #1 (standard, paid): ${id1}`);
  console.log(`Invoice #2 (gasless, paid):  ${id2}`);
  console.log(`Invoice #3 (cancelled):      ${id3}`);
  console.log(`Invoice #4 (unpaid):         ${id4}`);
  console.log(`Pay links: http://localhost:3000/pay/<id>`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed === 0 ? "E2E FORK: ALL GREEN" : `E2E FORK: ${failed} FAILED`);
}

main().catch((e) => {
  console.error("E2E FAILED:", e);
  process.exit(1);
});
