// Moving a portfolio between devices (PC <-> phone, or phone -> new phone).
// The export is a short "transfer code": PIT1: + base64url(deflate-raw(JSON backup)),
// small enough to send to yourself in a chat or email and paste into Import on the
// other device. Works the same on the PC server and on the phone (no network needed).
import { api, getBackend } from "./api";
import type { Data, LocalBackend } from "./local/backend";
import { todayUnits } from "./importer";
import { MAX_IMPORT_CHARS, parseJsonSafe } from "./safe";

export const CODE_PREFIX = "PIT1:";

/** Everything needed to rebuild the portfolio elsewhere: trades, cash, watchlist, names. */
export async function buildBackup(): Promise<Data> {
  const b = getBackend();
  if ("exportData" in b) return (b as LocalBackend).exportData();     // the phone has the whole document (assets of sold stocks too)
  const { guessCurrency } = await import("./local/backend");
  const [txs, snap, watch] = await Promise.all([api.trades(), api.portfolio(), api.watchlist()]);
  const assets: Data["assets"] = Object.fromEntries(snap.holdings.map((h) => [h.ticker, {
    ticker: h.ticker, name: h.name ?? h.ticker, kind: h.kind ?? "stock", currency: h.currency,
    exchange: null, sector: h.sector ?? null, industry: null, country: null }]));
  // Every ticker in the trades and the watchlist needs its currency (sold stocks too: their history is in another currency).
  for (const w of watch) if (!assets[w.ticker] && w.quote) assets[w.ticker] = { ticker: w.ticker, name: w.name ?? w.ticker,
    kind: w.ticker.endsWith("-USD") ? "crypto" : "stock", currency: w.quote.currency, exchange: null, sector: null, industry: null, country: null };
  const rest = [...new Set([...txs.map((t) => t.ticker), ...watch.map((w) => w.ticker)])].filter((t) => !assets[t]);
  await Promise.all(rest.map(async (t) => {
    const currency = await api.stockSeries(t, "1M").then((r) => r.currency).catch(() => guessCurrency(t));
    assets[t] = { ticker: t, name: t, kind: t.endsWith("-USD") ? "crypto" : "stock", currency, exchange: null, sector: null, industry: null, country: null };
  }));
  return {
    v: 1, next_id: Math.max(0, ...txs.map((t) => t.id)) + 1,
    txs: txs.map((t) => ({ id: t.id, ticker: t.ticker, side: t.side, shares: t.shares, price: t.price, fee: t.fee, date: t.date,
                           cost_known: (t.cost_known ? 1 : 0) as 0 | 1, source: (t.source as Data["txs"][number]["source"]) ?? "trade", note: t.note ?? null,
                           // the day a typed holding was true, and the split since: the other side counts the same shares
                           ...(t.created_at ? { created_at: t.created_at } : {}), ...(t.split_factor && t.split_factor !== 1 ? { split_factor: t.split_factor } : {}) })),
    cash: Object.fromEntries(snap.cash.filter((c) => c.amount).map((c) => [c.currency, c.amount])),
    assets, watchlist: watch.map((w) => ({ ticker: w.ticker, note: w.note, added_at: w.added_at })), settings: {},
  };
}

export function toB64url(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream)).arrayBuffer());
}

/** Inflates at most `max` bytes: a tiny code can expand to gigabytes (a "zip bomb"), so stop early. */
export async function inflateLimited(bytes: Uint8Array, max = MAX_IMPORT_CHARS): Promise<Uint8Array> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel().catch(() => undefined); throw new RangeError("too large"); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export async function encodeTransfer(d: Data): Promise<string> {
  return CODE_PREFIX + toB64url(await pipe(new TextEncoder().encode(JSON.stringify(d)), new CompressionStream("deflate-raw")));
}

/** Finds a transfer code anywhere in pasted text (chat apps add text around it). Returns the backup JSON text. */
export async function decodeTransfer(text: string): Promise<string | null> {
  const m = text.match(/PIT1:([A-Za-z0-9_-]+)/);
  if (!m) return null;
  let json: string;
  try {
    json = new TextDecoder().decode(await inflateLimited(fromB64url(m[1])));
  } catch (e) {
    if (e instanceof RangeError) throw new Error("This transfer code unpacks to more than a portfolio backup can be.");
    throw new Error("The transfer code is cut off or damaged. Copy the whole code again (it starts with PIT1:).");
  }
  let d: Partial<Data>;
  try { d = parseJsonSafe<Partial<Data>>(json); } catch { throw new Error("This code is not a ProjectInvest portfolio."); }
  if (d?.v !== 1 || !Array.isArray(d.txs)) throw new Error("This code is not a ProjectInvest portfolio.");
  return JSON.stringify(d);                              // re-serialized: no __proto__ / constructor keys survive
}

export function downloadText(name: string, text: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function holdingsCsv(d: Data): string {
  const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  // positions from the trades, same math as everywhere else
  const pos = new Map<string, { shares: number; cost: number; known: boolean; first: string }>();
  for (const t of todayUnits(d.txs).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))) {
    const p = pos.get(t.ticker) ?? { shares: 0, cost: 0, known: true, first: t.date };
    if (!t.cost_known) p.known = false;
    if (t.side === "buy") { p.shares += t.shares; p.cost += t.shares * t.price + t.fee; }
    else { const avg = p.shares > 0 ? p.cost / p.shares : 0; p.cost -= avg * t.shares; p.shares -= t.shares; }
    pos.set(t.ticker, p);
  }
  const rows = [["Symbol", "Name", "Shares", "Average cost", "Currency", "First bought"]];
  for (const [t, p] of pos) if (p.shares > 1e-9) rows.push([t, d.assets[t]?.name ?? "", String(+p.shares.toFixed(8)),
    p.known ? String(+(p.cost / p.shares).toFixed(6)) : "", d.assets[t]?.currency ?? "", p.first]);
  for (const [cur, amt] of Object.entries(d.cash)) rows.push(["Cash", cur, "", String(amt), cur, ""]);
  return rows.map((r) => r.map(q).join(",")).join("\n");
}
