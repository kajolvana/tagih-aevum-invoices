"use client";

import { getLogsChunked, invoiceAbi, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { formatUnits, getAbiItem, type Hex, type PublicClient } from "viem";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import { readContract, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useConfig } from "wagmi";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import {
  formatAmount,
  formatDueDate,
  invoiceLabel,
  invoicePayUrl,
  statusOf,
  STATUS_LABEL,
  type InvoiceData,
  type InvoiceStatus,
} from "@/lib/invoice";
import { short } from "@/lib/order";

type Row = { id: Hex; data: InvoiceData; blockNumber: bigint };

const FILTERS: { id: "all" | InvoiceStatus; label: string }[] = [
  { id: "all", label: "Semua" },
  { id: "open", label: "Belum dibayar" },
  { id: "overdue", label: "Jatuh tempo" },
  { id: "paid", label: "Lunas" },
  { id: "cancelled", label: "Dibatalkan" },
];

export default function InvoicesPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const invoiceAddress = net.invoice;
  const deployBlock = net.deployBlock;
  const hasExplorer = net.hasExplorer;
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;
  const config = useConfig();
  const { address, isConnected } = useAccount();
  const token = useToken();
  const [filter, setFilter] = useState<"all" | InvoiceStatus>("all");
  const [copied, setCopied] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<Hex | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const merchant = useReadContract({
    address: invoiceAddress,
    abi: invoiceAbi,
    functionName: "merchant",
    chainId: appChain.id,
    query: { enabled: Boolean(invoiceAddress) },
  });
  const isMerchant = Boolean(address && merchant.data && address.toLowerCase() === merchant.data.toLowerCase());

  const invoices = useQuery({
    queryKey: ["invoices", appChain.id, invoiceAddress],
    enabled: Boolean(client && invoiceAddress),
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      let from = head > 20_000n ? head - 20_000n + 1n : 0n;
      if (deployBlock !== undefined && deployBlock > from) from = deployBlock;
      const created = await getLogsChunked(client!, {
        address: invoiceAddress!,
        event: getAbiItem({ abi: invoiceAbi, name: "InvoiceCreated" }),
        fromBlock: from,
        toBlock: head,
      });
      const ids = [...new Set(created.map((l) => l.args.invoiceId as Hex))].reverse();
      if (ids.length === 0) return { items: [] as Row[], from, head };
      const results = await client!.multicall({
        contracts: ids.map((id) => ({
          address: invoiceAddress!,
          abi: invoiceAbi,
          functionName: "invoiceOf",
          args: [id],
        })),
      });
      const items: Row[] = [];
      results.forEach((r, i) => {
        if (r.status === "success") {
          const d = r.result as unknown as InvoiceData;
          items.push({ id: ids[i], data: d, blockNumber: created.find((l) => l.args.invoiceId === ids[i])?.blockNumber ?? 0n });
        }
      });
      return { items, from, head };
    },
  });

  const activity = useQuery({
    queryKey: ["invoice-paid-logs", appChain.id, invoiceAddress],
    enabled: Boolean(client && invoiceAddress),
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      let from = head > 20_000n ? head - 20_000n + 1n : 0n;
      if (deployBlock !== undefined && deployBlock > from) from = deployBlock;
      const logs = await getLogsChunked(client!, {
        address: invoiceAddress!,
        event: getAbiItem({ abi: invoiceAbi, name: "Paid" }),
        fromBlock: from,
        toBlock: head,
      });
      return [...logs].reverse().slice(0, 10);
    },
  });

  const rows = invoices.data?.items ?? [];
  const paidTotal = rows.filter((r) => r.data.paid).reduce((s, r) => s + r.data.amount, 0n);
  const openTotal = rows.filter((r) => !r.data.paid && !r.data.cancelled).reduce((s, r) => s + r.data.amount, 0n);
  const filtered = filter === "all" ? rows : rows.filter((r) => statusOf(r.data) === filter);
  const byId = new Map(rows.map((r) => [r.id.toLowerCase(), r]));

  async function copyLink(id: Hex) {
    const url = `${window.location.origin}${invoicePayUrl(id)}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt("Salin link bayar ini:", url);
      return;
    }
    setCopied(id);
    setTimeout(() => setCopied((c) => (c === id ? null : c)), 2000);
  }

  async function cancel(id: Hex) {
    if (!invoiceAddress || !address) return;
    setCancelError(null);
    setCancelling(id);
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: invoiceAddress,
        abi: invoiceAbi,
        functionName: "cancelInvoice",
        args: [id],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      await invoices.refetch();
    } catch (e) {
      setCancelError(explain(e));
    } finally {
      setCancelling(null);
    }
  }

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Tagih · Dashboard merchant</p>
          <h1>Tagihanmu</h1>
          <p className="lede">
            Semua invoice dari kontrak Invoice. Jumlahnya dikunci di chain saat invoice dibuat — pembeli hanya bisa bayar tepat sejumlah itu.
          </p>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
          <Link href="/invoices/new" className="btn">
            + Buat invoice
          </Link>
        </div>
      </div>

      {!invoiceAddress ? (
        <div className="card empty">
          Belum ada kontrak Invoice untuk {net.label}. Deploy dulu dengan <code>make deploy-invoice-fork</code> (lokal) atau{" "}
          <code>make deploy-invoice-aevum</code>, lalu isi <code>NEXT_PUBLIC_INVOICE_{net.key.toUpperCase()}</code> di{" "}
          <code>web/.env.local</code>.
        </div>
      ) : (
        <>
          {isConnected && !isMerchant && merchant.data && (
            <div className="notice warn" role="status" style={{ marginBottom: 16 }}>
              <strong>Kamu melihat sebagai pengunjung</strong>
              <span>
                Merchant kontrak ini adalah {short(merchant.data)}. Hanya wallet merchant yang bisa membuat dan membatalkan invoice.
              </span>
            </div>
          )}

          <section className="grid-2" aria-label="Ringkasan" style={{ marginBottom: 16 }}>
            <div className="card">
              <p className="fine">Total masuk (lunas)</p>
              <p className="score-num" style={{ fontSize: 32 }}>
                {formatAmount(paidTotal, token.decimals, token.symbol)}
              </p>
              <p className="fine">
                {rows.filter((r) => r.data.paid).length} invoice lunas dari {rows.length}
              </p>
            </div>
            <div className="card">
              <p className="fine">Masih ditagih (belum dibayar)</p>
              <p className="score-num" style={{ fontSize: 32 }}>
                {formatAmount(openTotal, token.decimals, token.symbol)}
              </p>
              <p className="fine">
                {rows.filter((r) => !r.data.paid && !r.data.cancelled).length} invoice menunggu pembayaran
              </p>
            </div>
          </section>

          <section className="card flush">
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", padding: "16px 20px", borderBottom: "1px solid var(--line)" }}>
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`btn small ${filter === f.id ? "" : "secondary"}`}
                  aria-pressed={filter === f.id}
                  onClick={() => setFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
              <button type="button" className="btn small secondary" style={{ marginLeft: "auto" }} onClick={() => void invoices.refetch()}>
                Muat ulang
              </button>
            </div>

            {invoices.isPending && <p className="empty">Membaca invoice dari chain…</p>}
            {invoices.isError && <p className="empty">Tidak bisa membaca invoice: {(invoices.error as Error).message}</p>}
            {invoices.data && rows.length === 0 && (
              <p className="empty">
                Belum ada invoice. <Link href="/invoices/new">Buat invoice pertama</Link>.
              </p>
            )}
            {invoices.data && filtered.length === 0 && rows.length > 0 && <p className="empty">Tidak ada invoice dengan status ini.</p>}

            {filtered.length > 0 && (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th className="right">Jumlah</th>
                      <th>Jatuh tempo</th>
                      <th>Status</th>
                      <th>Pembayar</th>
                      <th>Aksi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((r) => {
                      const status = statusOf(r.data);
                      return (
                        <tr key={r.id}>
                          <td>
                            <Link href={`/pay/${r.id}`} className="mono">
                              {invoiceLabel(r.id)}
                            </Link>
                            <div className="fine" style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" }}>
                              {r.data.title || "—"}
                            </div>
                          </td>
                          <td className="right num">
                            {formatUnits(r.data.amount, token.decimals)} {token.symbol}
                          </td>
                          <td>{formatDueDate(r.data.dueAt)}</td>
                          <td>
                            <span className={`status-pill ${status === "paid" ? "good" : "warn"}`}>{STATUS_LABEL[status]}</span>
                          </td>
                          <td className="mono">{r.data.paid ? short(r.data.payer) : "—"}</td>
                          <td>
                            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                              <button type="button" className="btn small secondary" onClick={() => void copyLink(r.id)}>
                                {copied === r.id ? "Disalin ✓" : "Salin link"}
                              </button>
                              {r.data.paid && (
                                <Link href={`/receipts/invoice/${r.id}`}>Kwitansi</Link>
                              )}
                              {!r.data.paid && !r.data.cancelled && isMerchant && (
                                <button
                                  type="button"
                                  className="btn small secondary"
                                  disabled={cancelling === r.id}
                                  onClick={() => void cancel(r.id)}
                                >
                                  {cancelling === r.id ? "Membatalkan…" : "Batalkan"}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {cancelError && (
            <div className="notice bad" role="alert" style={{ marginTop: 16 }}>
              <strong>Tidak bisa membatalkan</strong>
              <span>{cancelError}</span>
            </div>
          )}

          <section className="card" style={{ marginTop: 16 }}>
            <h2>Aktivitas terbaru</h2>
            <p className="sub">Pembayaran terakhir (event Paid dari kontrak Invoice).</p>
            {activity.isPending && <p className="empty">Memuat…</p>}
            {activity.data && activity.data.length === 0 && <p className="empty">Belum ada pembayaran.</p>}
            {activity.data && activity.data.length > 0 && (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th>Pembayar</th>
                      <th className="right">Jumlah</th>
                      <th className="right">Blok</th>
                      <th>Link</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activity.data.map((l) => {
                      const row = l.args.invoiceId ? byId.get((l.args.invoiceId as string).toLowerCase()) : undefined;
                      return (
                        <tr key={`${l.transactionHash}-${l.logIndex}`}>
                          <td className="mono">{l.args.invoiceId ? invoiceLabel(l.args.invoiceId as Hex) : "—"}</td>
                          <td className="mono">{short(l.args.payer ?? "")}</td>
                          <td className="right num">
                            {formatUnits(l.args.amount ?? 0n, token.decimals)} {token.symbol}
                          </td>
                          <td className="right num">{l.blockNumber?.toString()}</td>
                          <td style={{ display: "flex", gap: 14 }}>
                            {l.args.invoiceId && <Link href={`/receipts/invoice/${l.args.invoiceId}`}>Kwitansi</Link>}
                            {hasExplorer && l.transactionHash && (
                              <a href={txUrl(l.transactionHash)} target="_blank" rel="noreferrer">
                                Tx
                              </a>
                            )}
                            {row && <span className="fine">{row.data.title}</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </main>
  );
}
