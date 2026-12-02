"use client";

import { invoiceAbi } from "@aevum-kit/aevum";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { Hex } from "viem";
import { useAccount, useConfig, useReadContract } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import { invoiceLabel, invoicePayUrl, newInvoiceId, parseInvoiceAmount } from "@/lib/invoice";
import { short } from "@/lib/order";

type Phase = "idle" | "working" | "done" | "error";

export default function NewInvoicePage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const invoiceAddress = net.invoice;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  const [title, setTitle] = useState("");
  const [amountText, setAmountText] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [note, setNote] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<Hex | null>(null);
  const [createdAmount, setCreatedAmount] = useState("");
  const [copied, setCopied] = useState(false);

  const merchant = useReadContract({
    address: invoiceAddress,
    abi: invoiceAbi,
    functionName: "merchant",
    chainId: appChain.id,
    query: { enabled: Boolean(invoiceAddress) },
  });
  const isMerchant = Boolean(address && merchant.data && address.toLowerCase() === merchant.data.toLowerCase());

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!invoiceAddress || !address) return;
    setFieldError(null);
    setError(null);
    if (title.trim().length === 0) return setFieldError("Isi judul invoice, contoh: Jasa desain logo.");
    if (title.trim().length > 120) return setFieldError("Judul maksimal 120 karakter.");
    const parsed = parseInvoiceAmount(amountText, token.decimals);
    if (parsed.error || parsed.amount === undefined) return setFieldError(parsed.error ?? "Jumlah tidak valid.");
    let dueAt = 0n;
    if (dueDate) {
      const ms = new Date(`${dueDate}T23:59:59`).getTime();
      if (Number.isNaN(ms)) return setFieldError("Tanggal jatuh tempo tidak valid.");
      dueAt = BigInt(Math.floor(ms / 1000));
      if (dueAt <= BigInt(Math.floor(Date.now() / 1000))) return setFieldError("Jatuh tempo harus tanggal besok atau sesudahnya.");
    }

    setPhase("working");
    try {
      const id = newInvoiceId();
      const { request } = await simulateContract(config, {
        account: address,
        address: invoiceAddress,
        abi: invoiceAbi,
        functionName: "createInvoice",
        args: [id, parsed.amount, dueAt, title.trim(), note.trim()],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("Transaksi gagal di chain. Tidak ada invoice yang dibuat.");
      setCreatedId(id);
      setCreatedAmount(amountText.trim());
      setPhase("done");
    } catch (err) {
      setError(explain(err));
      setPhase("error");
    }
  }

  function reset() {
    setTitle("");
    setAmountText("");
    setDueDate("");
    setNote("");
    setFieldError(null);
    setError(null);
    setCreatedId(null);
    setPhase("idle");
  }

  async function copyLink() {
    if (!createdId) return;
    const url = `${window.location.origin}${invoicePayUrl(createdId)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Salin link bayar ini:", url);
    }
  }

  return (
    <main className="shell" style={{ maxWidth: 760 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">Tagih · Buat invoice</p>
          <h1>Invoice baru</h1>
          <p className="lede">
            Jumlah yang kamu isi di sini dikunci di kontrak. Pembeli hanya bisa bayar tepat sejumlah itu — tidak lebih, tidak kurang.
          </p>
        </div>
      </div>

      {!invoiceAddress ? (
        <div className="card empty">
          Belum ada kontrak Invoice untuk {net.label}. Deploy dulu dengan <code>make deploy-invoice-fork</code> lalu isi{" "}
          <code>NEXT_PUBLIC_INVOICE_{net.key.toUpperCase()}</code> di <code>web/.env.local</code>.
        </div>
      ) : !isConnected ? (
        <div className="card empty">Hubungkan wallet merchant dulu (tombol di kanan atas) untuk membuat invoice.</div>
      ) : !onChain ? (
        <div className="card empty">
          Wallet kamu ada di network lain. Pindah ke {appChain.name} ({appChain.id}) dulu.
        </div>
      ) : merchant.data && !isMerchant ? (
        <div className="notice warn" role="status">
          <strong>Wallet ini bukan merchant</strong>
          <span>
            Kontrak Invoice ini milik {short(merchant.data)}. Hanya wallet itu yang bisa membuat invoice. Ganti wallet ke akun merchant.
          </span>
        </div>
      ) : phase === "done" && createdId ? (
        <section className="card stack">
          <div className="notice good" role="status">
            <strong>Invoice dibuat ✓</strong>
            <span>
              {invoiceLabel(createdId)} · {createdAmount} {token.symbol}
              {title ? ` · ${title}` : ""}
            </span>
          </div>
          <dl className="kv">
            <dt>Invoice id</dt>
            <dd className="mono">{createdId}</dd>
            <dt>Link bayar</dt>
            <dd className="mono">
              {window.location.origin}
              {invoicePayUrl(createdId)}
            </dd>
          </dl>
          <p className="fine">
            Kirim link ini ke pembeli (chat, email, atau QR). Siapa pun yang punya link bisa membayar — id-nya tidak bisa ditebak, jadi
            jangan disebar ke publik.
          </p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button type="button" className="btn" onClick={() => void copyLink()}>
              {copied ? "Link disalin ✓" : "Salin link bayar"}
            </button>
            <Link href={invoicePayUrl(createdId)} className="btn secondary">
              Lihat halaman bayar
            </Link>
            <Link href="/invoices" className="btn secondary">
              Ke dashboard
            </Link>
            <button type="button" className="btn secondary" onClick={reset}>
              Buat invoice lagi
            </button>
          </div>
        </section>
      ) : (
        <form className="card stack" onSubmit={onSubmit}>
          <div>
            <label htmlFor="inv-title" style={{ fontWeight: 600, display: "block", marginBottom: 6 }}>
              Judul / nama barang atau jasa *
            </label>
            <input
              id="inv-title"
              type="text"
              value={title}
              maxLength={120}
              placeholder="Contoh: Jasa desain logo"
              onChange={(e) => setTitle(e.target.value)}
              disabled={phase === "working"}
            />
          </div>

          <div>
            <label htmlFor="inv-amount" style={{ fontWeight: 600, display: "block", marginBottom: 6 }}>
              Jumlah ({token.symbol}) *
            </label>
            <input
              id="inv-amount"
              type="text"
              inputMode="decimal"
              value={amountText}
              placeholder="Contoh: 12.50"
              onChange={(e) => setAmountText(e.target.value)}
              disabled={phase === "working"}
            />
            <p className="fine">Jumlah ini dikunci di kontrak — pembeli tidak bisa mengubahnya saat membayar.</p>
          </div>

          <div>
            <label htmlFor="inv-due" style={{ fontWeight: 600, display: "block", marginBottom: 6 }}>
              Jatuh tempo (opsional)
            </label>
            <input id="inv-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} disabled={phase === "working"} />
            <p className="fine">Kosongkan bila tidak ada batas waktu. Invoice yang lewat jatuh tempo tetap bisa dibayar, tapi dashboard menandainya.</p>
          </div>

          <div>
            <label htmlFor="inv-note" style={{ fontWeight: 600, display: "block", marginBottom: 6 }}>
              Catatan (opsional)
            </label>
            <textarea
              id="inv-note"
              value={note}
              maxLength={280}
              rows={3}
              placeholder="Contoh: Transfer sebelum barang dikirim. Terima kasih!"
              onChange={(e) => setNote(e.target.value)}
              disabled={phase === "working"}
            />
          </div>

          {fieldError && (
            <div className="notice warn" role="alert">
              <span>{fieldError}</span>
            </div>
          )}
          {error && (
            <div className="notice bad" role="alert">
              <strong>Invoice tidak jadi dibuat</strong>
              <span>{error}</span>
            </div>
          )}

          <button type="submit" className="btn big block" disabled={phase === "working"}>
            {phase === "working" ? "Menunggu wallet…" : `Buat invoice`}
          </button>
          <p className="fine">Satu transaksi dari wallet merchant (gas tQDAY). Judul dan catatan tersimpan di chain bersama invoice.</p>
        </form>
      )}
    </main>
  );
}
