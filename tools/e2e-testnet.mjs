// Live end-to-end test on Aevum testnet (chain 44005) for Tagih Invoice.
// Merchant = Muse testnet wallet; buyer = fresh throwaway test wallet funded here.
// Keys are read/generated at runtime and NEVER printed.
// Usage: node tools/e2e-testnet.mjs
import { readFileSync } from "node:fs";
import { JsonRpcProvider, Wallet, Contract, parseUnits, formatUnits, keccak256, toUtf8Bytes } from "/home/hatch/workspace/aiprove/node_modules/ethers/lib.commonjs/ethers.js";

const RPC = "https://rpc-test.qday.info";
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const INVOICE = "0x21D847b98362F466FA04599b18F34c2B117aEB93";
const KEY_PATH = "/home/hatch/workspace/muse-wallet/private-key.txt";
const EXPLORER = "https://explorer-test.qday.info";

const artifact = JSON.parse(readFileSync("/home/hatch/workspace/aevum-builder/contracts/out/Invoice.sol/Invoice.json", "utf8"));
const tusd8Abi = ["function approve(address spender, uint256 amount) returns (bool)", "function balanceOf(address) view returns (uint256)", "function transfer(address to, uint256 amount) returns (bool)"];

const provider = new JsonRpcProvider(RPC);
const merchant = new Wallet(readFileSync(KEY_PATH, "utf8").trim(), provider);
const buyer = Wallet.createRandom().connect(provider);
const invoice = new Contract(INVOICE, artifact.abi, merchant);
const tusd8 = new Contract(TUSD8, tusd8Abi, merchant);
const gas = { gasPrice: 1_000_000_000n };
const logTx = (label, tx) => console.log(`${label.padEnd(14)} ${tx.hash}  ${EXPLORER}/tx/${tx.hash}`);

console.log("merchant", merchant.address);
console.log("buyer   ", buyer.address);

// 1. Fund buyer: gas + 2 tUSD8
let tx = await merchant.sendTransaction({ to: buyer.address, value: parseUnits("0.01", 18), ...gas });
await tx.wait(); logTx("fund gas", tx);
tx = await tusd8.transfer(buyer.address, parseUnits("2", 6), gas);
await tx.wait(); logTx("fund tUSD8", tx);
console.log("buyer tUSD8", formatUnits(await tusd8.balanceOf(buyer.address), 6));

// 2. Merchant creates invoice: 1.00 tUSD8
const invoiceId = keccak256(toUtf8Bytes("tagih-demo-001"));
console.log("invoiceId", invoiceId);
tx = await invoice.createInvoice(invoiceId, parseUnits("1", 6), 0, "Tagihan Demo - Kopi Gayo 1kg", "Demo Tagih di Aevum testnet", gas);
await tx.wait(); logTx("createInvoice", tx);

// 3. Buyer approves + pays
const buyerTusd8 = tusd8.connect(buyer);
const buyerInvoice = invoice.connect(buyer);
tx = await buyerTusd8.approve(INVOICE, parseUnits("1", 6), gas);
await tx.wait(); logTx("approve", tx);
tx = await buyerInvoice.pay(invoiceId, gas);
const receipt = await tx.wait(); logTx("pay", tx);
console.log("pay status", receipt.status, "block", receipt.blockNumber);

// 4. Verify on-chain
const data = await invoice.invoiceOf(invoiceId);
console.log("isPaid   ", await invoice.isPaid(invoiceId));
console.log("payer    ", data.payer);
console.log("paidAt   ", data.paidAt.toString());
console.log("amount   ", formatUnits(data.amount, 6), "tUSD8");
console.log("merchant tUSD8", formatUnits(await tusd8.balanceOf(merchant.address), 6));
console.log("invoice  ", `${EXPLORER}/address/${INVOICE}`);
