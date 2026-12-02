"use client";

import { addressUrl, invoiceAbi, txUrl } from "@aevum-kit/aevum";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { formatUnits, isHash, isHex, parseEventLogs, type Hex } from "viem";
import { useReadContract, useTransactionReceipt } from "wagmi";
import { useToken } from "@/components/useToken";
import { networkByChainId } from "@/lib/env";
import { useNetwork } from "@/lib/network";
import { formatDateTime, invoiceLabel } from "@/lib/invoice";

const ZERO = "0x0000000000000000000000000000000000000000";

export default function InvoiceReceiptPage() {
  const { net: appNet } = useNetwork();
  const params = useParams<{ invoiceId: string }>();
  const search = useSearchParams();
  // Receipt links carry their chain, so they still work after you switch networks.
  const net = networkByChainId(Number(search.get("chain"))) ?? appNet;
  const appChain = net.chain;
  const invoiceAddress = net.invoice;
  const hasExplorer = net.hasExplorer;
  const invoiceId = params.invoiceId;
  const rawTx = search.get("tx");
  // Anything else in ?tx= is ignored, never shown: a receipt must not display text from the URL.
  const tx = rawTx && isHash(rawTx) ? rawTx : undefined;
  const validId = isHex(invoiceId) && invoiceId.length === 66;
  const token = useToken();

  const invoice = useReadContract({
    address: invoiceAddress,
    abi: invoiceAbi,
    functionName: "invoiceOf",
    args: validId ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validId && Boolean(invoiceAddress) },
  });
  const receipt = useTransactionReceipt({ hash: tx, chainId: appChain.id, query: { enabled: Boolean(tx) } });
  const merchant = useReadContract({
    address: invoiceAddress,
    abi: invoiceAbi,
    functionName: "merchant",
    chainId: appChain.id,
    query: { enabled: Boolean(invoiceAddress) },
  });

  if (!validId) {
    return (
      <main className="shell">
        <h1>Receipt not found</h1>
        <p className="lede">That invoice id isn&apos;t valid. Invoice ids are 32-byte hex values (0x + 64 characters).</p>
      </main>
    );
  }

  const inv = invoice.data;
  const exists = Boolean(inv && inv.createdAt !== 0n);
  const paid = Boolean(inv && inv.paid && inv.payer !== ZERO);
  // Unlike a bare checkout, a "wrong amount" receipt is impossible here: the contract only
  // ever pays exactly the amount pinned to the invoice at creation.
  const paidLog =
    receipt.data && invoiceAddress
      ? parseEventLogs({ abi: invoiceAbi, logs: receipt.data.logs, eventName: "Paid" }).find(
          (l) => l.address.toLowerCase() === invoiceAddress.toLowerCase() && l.args.invoiceId.toLowerCase() === invoiceId.toLowerCase(),
        )
      : undefined;
  const txMatches = Boolean(paidLog);

  return (
    <main className="shell" style={{ maxWidth: 760 }}>
      <div>
        <p className="eyebrow">Kwitansi · dibaca dari {appChain.name}</p>
        <h1>{inv?.title ? inv.title : `Invoice ${invoiceLabel(invoiceId as Hex)}`}</h1>
      </div>

      <section className="card stack">
        {!invoiceAddress ? (
          <div className="stack">
            <span className="status-pill warn">Can&apos;t check</span>
            <p style={{ color: "var(--text-muted)" }}>No Invoice contract is configured for {appChain.name} in this app.</p>
          </div>
        ) : invoice.isLoading ? (
          <p className="empty">Membaca invoice…</p>
        ) : invoice.isError ? (
          <div className="stack">
            <span className="status-pill warn">Can&apos;t check</span>
            <p style={{ color: "var(--text-muted)" }}>
              Tidak bisa membaca invoice dari {appChain.name}. RPC mungkin sibuk.{" "}
              <button type="button" className="btn small" onClick={() => invoice.refetch()}>
                Coba lagi
              </button>
            </p>
          </div>
        ) : !exists ? (
          <div className="stack">
            <span className="status-pill warn">Tidak ditemukan</span>
            <p style={{ color: "var(--text-muted)" }}>Tidak ada invoice dengan id ini di {appChain.name}.</p>
          </div>
        ) : !paid ? (
          <div className="stack">
            <span className="status-pill warn">Belum dibayar</span>
            <p style={{ color: "var(--text-muted)" }}>
              Invoice ini belum lunas di {appChain.name}. Jumlahnya {formatUnits(inv!.amount, token.decimals)} {token.symbol}.{" "}
              <Link href={`/pay/${invoiceId}`}>Bayar sekarang</Link>
            </p>
          </div>
        ) : (
          <>
            <div className="check-top" style={{ alignItems: "center" }}>
              <span className="status-pill good">Lunas ✓</span>
              <span className="fine">{formatDateTime(inv!.paidAt)}</span>
            </div>
            <div className="receipt-amount">
              {formatUnits(inv!.amount, token.decimals)} <small style={{ fontSize: "0.4em", color: "var(--text-muted)" }}>{token.symbol}</small>
            </div>
            <p className="fine">
              Jumlah ini dijamin kontrak: invoice ini hanya bisa dibayar tepat sejumlah yang ditetapkan merchant saat dibuat.
            </p>
            <dl className="kv">
              <dt>Invoice id</dt>
              <dd>{invoiceId}</dd>
              <dt>Pembayar</dt>
              <dd>{hasExplorer ? <a href={addressUrl(inv!.payer)} target="_blank" rel="noreferrer">{inv!.payer}</a> : inv!.payer}</dd>
              <dt>Merchant</dt>
              <dd>{merchant.data ? (hasExplorer ? <a href={addressUrl(merchant.data)} target="_blank" rel="noreferrer">{merchant.data}</a> : merchant.data) : "—"}</dd>
              <dt>Kontrak Invoice</dt>
              <dd>{invoiceAddress}</dd>
              {inv!.note && (
                <>
                  <dt>Catatan</dt>
                  <dd>{inv!.note}</dd>
                </>
              )}
              {txMatches && receipt.data && (
                <>
                  <dt>Blok</dt>
                  <dd>{receipt.data.blockNumber.toString()}</dd>
                  <dt>Gas dipakai</dt>
                  <dd>{receipt.data.gasUsed.toString()}</dd>
                  <dt>Dikirim oleh</dt>
                  <dd>{receipt.data.from}</dd>
                  <dt>Transaksi</dt>
                  <dd>{hasExplorer ? <a href={txUrl(tx!)} target="_blank" rel="noreferrer">{tx}</a> : tx}</dd>
                </>
              )}
            </dl>
            {tx && receipt.data && !txMatches && (
              <p className="fine">Transaksi di link ini bukan pembayaran untuk invoice ini, jadi tidak ditampilkan.</p>
            )}
            {txMatches && receipt.data && receipt.data.from.toLowerCase() !== inv!.payer.toLowerCase() && (
              <p className="fine">Pembayar tidak mengirim transaksi ini sendiri: relayer yang mengirim tanda tangannya (mode gasless).</p>
            )}
          </>
        )}
      </section>

      <p className="fine">
        Halaman ini hanya percaya pada chain: memanggil <code>Invoice.invoiceOf(invoiceId)</code> dan memeriksa event{" "}
        <code>Paid</code>. <Link href="/invoices">Kembali ke dashboard</Link>
      </p>
    </main>
  );
}
