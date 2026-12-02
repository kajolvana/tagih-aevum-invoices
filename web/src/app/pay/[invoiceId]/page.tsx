"use client";

import { authorizationWindow, erc20Abi, invoiceAbi, invoiceTypedData, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { isHex, type Hash, type Hex } from "viem";
import { useAccount, useConfig, useReadContract } from "wagmi";
import { readContract, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CheckIcon } from "@/components/Icons";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import { formatAmount, formatDateTime, formatDueDate, invoiceLabel, statusOf, STATUS_LABEL } from "@/lib/invoice";
import { short } from "@/lib/order";

type Mode = "gasless" | "standard";
type Phase = "idle" | "working" | "done" | "error";

const STEPS: Record<Mode, { title: string; who: string }[]> = {
  gasless: [
    { title: "Sign payment authorization", who: "EIP-3009 · your wallet signs, no gas" },
    { title: "Relayer submits transaction", who: "payWithAuthorization · the relayer pays gas" },
    { title: "Confirmed on Aevum", who: "The Paid event is your receipt" },
  ],
  standard: [
    { title: "Approve tUSD8", who: "approve(Invoice, exact total) · you pay gas" },
    { title: "Pay invoice", who: "Invoice.pay(invoiceId) · you pay gas" },
    { title: "Confirmed on Aevum", who: "The Paid event is your receipt" },
  ],
};

export default function PayInvoicePage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const invoiceAddress = net.invoice;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const params = useParams<{ invoiceId: string }>();
  const invoiceId = params.invoiceId;
  const validId = isHex(invoiceId) && invoiceId.length === 66;

  const [mode, setMode] = useState<Mode>("gasless");
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [block, setBlock] = useState<bigint | null>(null);

  const invoice = useReadContract({
    address: invoiceAddress,
    abi: invoiceAbi,
    functionName: "invoiceOf",
    args: validId ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validId && Boolean(invoiceAddress), refetchInterval: phase === "done" ? false : 5000 },
  });
  const merchant = useReadContract({
    address: invoiceAddress,
    abi: invoiceAbi,
    functionName: "merchant",
    chainId: appChain.id,
    query: { enabled: Boolean(invoiceAddress) },
  });

  const relay = useQuery({
    queryKey: ["relay-status-invoice", appChain.id],
    queryFn: async () =>
      (await fetch(`/api/relay?chainId=${appChain.id}&kind=invoice`)).json() as Promise<{ enabled: boolean; relayer: string | null }>,
  });
  const gaslessAvailable = relay.data?.enabled ?? false;

  const balance = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: onChain && Boolean(token.address) },
  });

  const inv = invoice.data;
  const exists = Boolean(inv && inv.createdAt !== 0n);
  const amount = inv?.amount ?? 0n;
  const status = inv ? statusOf(inv) : "open";
  const enoughBalance = balance.data === undefined || balance.data >= amount;
  const busy = phase === "working";

  function reset(nextMode = mode) {
    setMode(nextMode);
    setStep(0);
    setPhase("idle");
    setError(null);
    setTxHash(null);
    setBlock(null);
  }

  async function assertUnpaid(id: Hex) {
    if (!invoiceAddress) return;
    const paid = await readContract(config, { address: invoiceAddress, abi: invoiceAbi, functionName: "isPaid", args: [id], chainId: appChain.id });
    if (paid) throw new Error("This invoice is already paid.");
  }

  async function payGasless() {
    if (!address || !invoiceAddress || !token.address || !validId) return;
    await assertUnpaid(invoiceId as Hex);
    const nonce = await readContract(config, { address: invoiceAddress, abi: invoiceAbi, functionName: "authorizationNonce", args: [invoiceId as Hex], chainId: appChain.id });
    const { validAfter, validBefore } = authorizationWindow(600);
    const signature = await signTypedData(config, {
      account: address,
      ...invoiceTypedData(appChain.id, token.address, { from: address, to: invoiceAddress, value: amount, validAfter, validBefore, nonce }),
    });
    setStep(1);
    const res = await fetch("/api/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "invoice",
        chainId: appChain.id,
        invoiceId,
        from: address,
        amount: amount.toString(),
        validAfter: validAfter.toString(),
        validBefore: validBefore.toString(),
        signature,
      }),
    });
    const data = (await res.json()) as { hash?: Hash; error?: string };
    if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the payment.");
    setTxHash(data.hash);
    setStep(2);
    return data.hash;
  }

  async function payStandard() {
    if (!address || !invoiceAddress || !token.address || !validId) return;
    await assertUnpaid(invoiceId as Hex);
    const allowance = await readContract(config, { address: token.address, abi: erc20Abi, functionName: "allowance", args: [address, invoiceAddress], chainId: appChain.id });
    if (allowance < amount) {
      const approveHash = await writeContract(config, { address: token.address, abi: erc20Abi, functionName: "approve", args: [invoiceAddress, amount], chainId: appChain.id });
      await waitForTransactionReceipt(config, { hash: approveHash, chainId: appChain.id });
    }
    setStep(1);
    const { request } = await simulateContract(config, { account: address, address: invoiceAddress, abi: invoiceAbi, functionName: "pay", args: [invoiceId as Hex], chainId: appChain.id });
    const hash = await writeContract(config, request);
    setTxHash(hash);
    setStep(2);
    return hash;
  }

  async function onPay() {
    setError(null);
    setPhase("working");
    setStep(0);
    try {
      const hash = mode === "gasless" ? await payGasless() : await payStandard();
      if (!hash) throw new Error("Connect your wallet first.");
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was charged.");
      setBlock(receipt.blockNumber);
      setStep(3);
      setPhase("done");
      balance.refetch();
      invoice.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  const cta = (() => {
    if (!isConnected) return "Connect a wallet to pay";
    if (!onChain) return "Switch network to pay";
    if (!invoiceAddress) return "Invoice contract not deployed";
    if (phase === "done") return "Paid ✓";
    if (phase === "error") return mode === "gasless" ? "Sign again" : "Try again";
    if (busy) return ["Check your wallet…", mode === "gasless" ? "Waiting for relayer…" : "Check your wallet…", "Confirming…"][step] ?? "Working…";
    return mode === "gasless"
      ? `Sign & pay ${formatAmount(amount, token.decimals, token.symbol)}`
      : `Approve & pay ${formatAmount(amount, token.decimals, token.symbol)}`;
  })();
  const ctaDisabled = !onChain || !invoiceAddress || busy || status !== "open" || (!enoughBalance && phase !== "done");

  if (!validId) {
    return (
      <main className="shell">
        <h1>Invoice tidak ditemukan</h1>
        <p className="lede">Link bayar ini tidak valid. Invoice id harus 32-byte hex (0x + 64 karakter).</p>
      </main>
    );
  }

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Tagih · Bayar invoice</p>
          <h1>{inv?.title ? inv.title : `Invoice ${invoiceLabel(invoiceId as Hex)}`}</h1>
          <p className="lede">Bayar dengan tUSD8 di Aevum. Jumlahnya sudah dikunci merchant — kamu tidak bisa salah bayar.</p>
        </div>
      </div>

      {!invoiceAddress ? (
        <div className="card empty">
          Belum ada kontrak Invoice untuk {net.label}. Deploy dulu dengan <code>make deploy-invoice-fork</code>.
        </div>
      ) : invoice.isLoading ? (
        <p className="empty">Membaca invoice dari chain…</p>
      ) : invoice.isError ? (
        <div className="card empty">
          Tidak bisa membaca invoice. RPC mungkin sibuk.{" "}
          <button type="button" className="btn small" onClick={() => invoice.refetch()}>
            Coba lagi
          </button>
        </div>
      ) : !exists ? (
        <div className="card empty">
          Invoice ini tidak ada di {appChain.name}. Periksa link-nya, atau pastikan kamu ada di network yang benar.
        </div>
      ) : (
        <div className="row">
          <section className="card stack" aria-label="Invoice" style={{ flex: "1 1 340px" }}>
            <div className="check-top" style={{ alignItems: "baseline" }}>
              <h2>Invoice</h2>
              <span className="mono" style={{ color: "var(--text-muted)" }}>
                {invoiceLabel(invoiceId as Hex)}
              </span>
            </div>
            <div className="lines">
              <div className="line" style={{ alignItems: "baseline" }}>
                <span style={{ fontWeight: 600 }}>Total</span>
                <span className="total">
                  {formatAmount(amount, token.decimals, token.symbol)}
                </span>
              </div>
            </div>
            <dl className="kv" style={{ fontSize: 13 }}>
              <dt>Status</dt>
              <dd>
                <span className={`status-pill ${status === "paid" ? "good" : "warn"}`}>{STATUS_LABEL[status]}</span>
              </dd>
              <dt>Merchant</dt>
              <dd>{merchant.data ? short(merchant.data) : "—"}</dd>
              <dt>Jatuh tempo</dt>
              <dd>{inv ? formatDueDate(inv.dueAt) : "—"}</dd>
              <dt>Dibuat</dt>
              <dd>{inv ? formatDateTime(inv.createdAt) : "—"}</dd>
              {inv?.note && (
                <>
                  <dt>Catatan</dt>
                  <dd>{inv.note}</dd>
                </>
              )}
              {inv?.paid && (
                <>
                  <dt>Dibayar oleh</dt>
                  <dd>{short(inv.payer)}</dd>
                  <dt>Dibayar pada</dt>
                  <dd>{formatDateTime(inv.paidAt)}</dd>
                </>
              )}
            </dl>
            {status === "paid" && (
              <Link href={`/receipts/invoice/${invoiceId}${txHash ? `?tx=${txHash}&chain=${appChain.id}` : ""}`} className="btn secondary block">
                Lihat kwitansi
              </Link>
            )}
          </section>

          {status === "open" && (
            <section className="card stack" aria-label="Payment" style={{ flex: "1.3 1 420px" }}>
              <div className="modes" role="radiogroup" aria-label="Payment mode">
                {(
                  [
                    { id: "gasless", title: "Gasless", tag: "EIP-3009", desc: gaslessAvailable ? "Sign once. A relayer submits it. You need no tQDAY." : "Off: set RELAYER_PRIVATE_KEY in web/.env.local to enable." },
                    { id: "standard", title: "Standard", tag: "approve + pay", desc: "Two wallet transactions. You pay gas in tQDAY." },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    className="mode"
                    aria-checked={mode === m.id}
                    disabled={busy || (m.id === "gasless" && !gaslessAvailable)}
                    onClick={() => reset(m.id)}
                  >
                    <span className="mode-top">
                      {m.title}
                      <span className="tag">{m.tag}</span>
                    </span>
                    <span className="mode-desc">{m.desc}</span>
                  </button>
                ))}
              </div>

              <ol className="steps">
                {STEPS[mode].map((s, i) => {
                  const done = step > i;
                  const active = busy && step === i;
                  return (
                    <li key={s.title} className={`step ${done ? "done" : active ? "active" : ""}`}>
                      <div className="step-dot">{done ? <CheckIcon /> : i + 1}</div>
                      <div className="step-body">
                        <div className="step-top">
                          <span className="step-title">{s.title}</span>
                          <span className="step-state">{done ? "Done" : active ? "In progress…" : "Waiting"}</span>
                        </div>
                        <p className="step-who">{s.who}</p>
                      </div>
                    </li>
                  );
                })}
              </ol>

              {!enoughBalance && phase !== "done" && (
                <div className="notice warn" role="status">
                  <strong>Not enough {token.symbol}</strong>
                  <span>
                    This invoice needs {formatAmount(amount, token.decimals, token.symbol)}. See the <Link href="/">Setup</Link> page for how to
                    get test tokens.
                  </span>
                </div>
              )}

              {error && (
                <div className="notice bad" role="alert">
                  <strong>Payment didn&apos;t go through</strong>
                  <span>{error}</span>
                </div>
              )}

              {phase === "done" && txHash && (
                <div className="notice good" role="status">
                  <div className="row-between">
                    <strong>
                      Paid {formatAmount(amount, token.decimals, token.symbol)}
                      {block !== null ? ` · confirmed in block ${block.toLocaleString("en-US")}` : ""}
                    </strong>
                    <span style={{ display: "flex", gap: 16 }}>
                      {hasExplorer && (
                        <a href={txUrl(txHash)} target="_blank" rel="noreferrer">
                          Explorer
                        </a>
                      )}
                      <Link href={`/receipts/invoice/${invoiceId}?tx=${txHash}&chain=${appChain.id}`}>View receipt</Link>
                    </span>
                  </div>
                </div>
              )}

              <button type="button" className="btn big block" disabled={ctaDisabled} onClick={onPay}>
                {cta}
              </button>
              <p className="fine">
                {mode === "gasless"
                  ? "The signature is valid for 10 minutes, for this exact amount, and only for this invoice."
                  : "The approval is for the exact invoice total, never unlimited. The contract pays exactly that amount."}
              </p>
            </section>
          )}

          {status === "cancelled" && (
            <section className="card stack" style={{ flex: "1.3 1 420px" }}>
              <div className="notice warn" role="status">
                <strong>Invoice ini dibatalkan merchant</strong>
                <span>Invoice yang dibatalkan tidak bisa dibayar. Hubungi merchant bila ini keliru.</span>
              </div>
            </section>
          )}

          {status === "paid" && phase !== "done" && (
            <section className="card stack" style={{ flex: "1.3 1 420px" }}>
              <div className="notice good" role="status">
                <strong>Invoice ini sudah lunas</strong>
                <span>
                  Dibayar {inv ? formatAmount(inv.amount, token.decimals, token.symbol) : ""} oleh {inv ? short(inv.payer) : ""} pada{" "}
                  {inv ? formatDateTime(inv.paidAt) : ""}.
                </span>
              </div>
              <Link href={`/receipts/invoice/${invoiceId}`} className="btn secondary block">
                Lihat kwitansi
              </Link>
            </section>
          )}
        </div>
      )}
    </main>
  );
}
