import { formatUnits, keccak256, parseUnits, toHex, type Hex } from "viem";

/** What `Invoice.invoiceOf` returns (viem decodes the struct with named fields). */
export interface InvoiceData {
  amount: bigint;
  dueAt: bigint;
  createdAt: bigint;
  paidAt: bigint;
  payer: `0x${string}`;
  paid: boolean;
  cancelled: boolean;
  title: string;
  note: string;
}

export type InvoiceStatus = "paid" | "cancelled" | "overdue" | "open";

/** An invoice id nobody can guess: 32 random bytes, hashed. Only the pay link reveals it. */
export function newInvoiceId(): Hex {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return keccak256(toHex(bytes));
}

/** Short, human-friendly label for a bytes32 invoice id. */
export function invoiceLabel(invoiceId: Hex): string {
  return `#${invoiceId.slice(2, 6).toUpperCase()}-${invoiceId.slice(-4).toUpperCase()}`;
}

/** Shareable link a merchant sends to the payer. */
export function invoicePayUrl(invoiceId: Hex): string {
  return `/pay/${invoiceId}`;
}

/** "12.50" (tUSD8, 6 decimals) → 12500000n. Returns an error message instead of throwing. */
export function parseInvoiceAmount(input: string, decimals: number): { amount?: bigint; error?: string } {
  const text = input.trim().replace(",", ".");
  if (!text) return { error: "Isi jumlahnya dulu." };
  if (!/^\d+(\.\d{1,6})?$/.test(text)) return { error: "Jumlah harus angka, contoh: 12.50" };
  try {
    const amount = parseUnits(text, decimals);
    if (amount <= 0n) return { error: "Jumlah harus lebih dari 0." };
    return { amount };
  } catch {
    return { error: "Jumlah terlalu besar." };
  }
}

export function formatAmount(amount: bigint, decimals: number, symbol: string): string {
  return `${formatUnits(amount, decimals)} ${symbol}`;
}

export function statusOf(inv: InvoiceData, nowSeconds = Math.floor(Date.now() / 1000)): InvoiceStatus {
  if (inv.paid) return "paid";
  if (inv.cancelled) return "cancelled";
  if (inv.dueAt !== 0n && Number(inv.dueAt) < nowSeconds) return "overdue";
  return "open";
}

export const STATUS_LABEL: Record<InvoiceStatus, string> = {
  paid: "Lunas",
  cancelled: "Dibatalkan",
  overdue: "Jatuh tempo",
  open: "Belum dibayar",
};

export function formatDueDate(dueAt: bigint): string {
  if (dueAt === 0n) return "Tanpa jatuh tempo";
  return new Date(Number(dueAt) * 1000).toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function formatDateTime(ts: bigint): string {
  if (ts === 0n) return "—";
  return new Date(Number(ts) * 1000).toLocaleString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
