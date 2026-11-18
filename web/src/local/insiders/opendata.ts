// A second source for the reports the phone cannot read itself, the same as
// backend/invest/disclosures/opendata.py: kadoa's open STOCK Act dataset (the latest ~5,000 trades,
// refreshed daily; https://github.com/kadoa-org/congress-trading-monitor, MIT). Only scanned paper House
// reports, scanned executive reports (the President's) and the Senate (the phone does not read it) come
// from it; each row is marked and links to the official PDF. Kept in memory.
import type { OfficialTrade } from "../../api";
import { getJson } from "../http";

export const URL = "https://raw.githubusercontent.com/kadoa-org/congress-trading-monitor/main/public/data/trades.json";
export const VIA = "kadoa open dataset";
const TTL = 3 * 3600 * 1000;
const TX: Record<string, string> = { purchase: "buy", "sale (full)": "sell", sale: "sell", "sale (partial)": "sell (partial)", exchange: "exchange" };
const OWNER: Record<string, string> = { self: "self", sp: "spouse", spouse: "spouse", jt: "joint", joint: "joint", dc: "dependent child", child: "dependent child", "dependent child": "dependent child" };
const TYPES: Record<string, string> = { st: "stock", stock: "stock", op: "option", "stock option": "option", ef: "ETF", gs: "government security",
  "municipal security": "government security", cs: "corporate bond", "corporate bond": "corporate bond", hn: "hedge fund", ot: "other", other: "other", ct: "crypto", cryptocurrency: "crypto" };

export type DataRow = Omit<OfficialTrade, "late_days"> & { last: string; filed: string; doc_id: string; notified_late?: boolean | null; via: string };
type Raw = { source_id?: string; transaction_date?: string; filing_date?: string; owner?: string | null; ticker?: string | null; asset_name?: string;
  asset_type?: string | null; transaction_type?: string; amount_range_low?: number | null; amount_range_high?: number | null; amount_range_label?: string;
  filer_name?: string; office?: string | null; agency?: string | null; doc_url?: string; id?: string; comment?: string | null; notification_received_over_30d?: number | null };

const day = /^\d{4}-\d{2}-\d{2}$/;
export function toRow(r: Raw): DataRow | null {
  const date = (r.transaction_date ?? "").slice(0, 10), filed = (r.filing_date ?? "").slice(0, 10);
  const tx = TX[(r.transaction_type ?? "").trim().toLowerCase()];
  if (!day.test(date) || !day.test(filed) || !tx) return null;
  const chamber = r.source_id === "senate_efd" ? "senate" : r.source_id === "oge_executive" ? "executive" : "house";
  const office = r.office ?? "";
  const d = /\b([A-Z]{2})-(\d{2}|AL)\b/.exec(office);
  const district = chamber === "house" ? (d ? `${d[1]}${d[2] === "AL" ? "00" : d[2]}` : null) : chamber === "senate" ? "Senate" : (office.split("·")[0].trim() || r.agency || "").slice(0, 60);
  const name = (r.filer_name ?? "").replace(/"/g, "").replace(/\s+/g, " ").trim();
  const raw = (r.ticker ?? "").trim().toUpperCase();
  const ticker = /^[A-Z][A-Z0-9.\-]{0,6}$/.test(raw) ? raw : (/\(([A-Z][A-Z.\-]{0,5})\)\s*$/.exec(r.asset_name ?? "")?.[1] ?? null);
  const lo = r.amount_range_low ?? null, hi = r.amount_range_high ?? null;
  return { name, last: name.split(" ").pop() ?? "", district, agency: r.agency ?? null, asset: (r.asset_name ?? "").trim(), ticker,
           type: TYPES[(r.asset_type ?? "").trim().toLowerCase()] ?? (ticker ? "stock" : "other"), tx, date, notified: filed, filed,
           owner: OWNER[(r.owner ?? "").trim().toLowerCase()] ?? "self", amount: r.amount_range_label ?? "", amount_min: lo || null,
           amount_max: hi && (!lo || hi > lo) ? hi : null, source: r.doc_url ?? "", doc_id: r.doc_url ?? r.id ?? "", chamber,
           date_suspect: date > filed, comment: r.comment ?? null, notified_late: chamber === "executive" ? !!r.notification_received_over_30d : null, via: VIA };
}

/** A scanned paper House report: its id is short and starts with 8 or 9 (…/ptr-pdfs/2026/9116403.pdf). */
export const isPaperUrl = (u: string) => { const m = /\/ptr-pdfs\/\d{4}\/(\d+)\.pdf$/.exec(u); return !!m && m[1].length <= 8 && "89".includes(m[1][0]); };

let cache: { at: number; rows: DataRow[] } | null = null;
let running: Promise<void> | null = null;
let error: string | null = null;

/** The rows read so far (empty while the first read runs); refreshes in the background. */
export function dataRows(): DataRow[] {
  if ((!cache || Date.now() - cache.at > TTL) && !running) {
    running = getJson<Raw[]>(URL).then((j) => { cache = { at: Date.now(), rows: (Array.isArray(j) ? j : []).map(toRow).filter((x): x is DataRow => !!x) }; error = null; })
      .catch((e: unknown) => { error = (e as Error).message; if (!cache) cache = { at: Date.now() - TTL + 5 * 60 * 1000, rows: [] }; })
      .finally(() => { running = null; });
  }
  return cache?.rows ?? [];
}
export const dataStatus = () => ({ source: "Open dataset", state: (running && !cache ? "loading" : error && !cache?.rows.length ? "error" : "ready") as "loading" | "error" | "ready",
  done: cache ? 1 : 0, total: 1, error: cache?.rows.length ? null : error, rows: cache?.rows.length ?? 0, loaded_at: cache ? cache.at / 1000 : null });
export function setDataRows(rows: DataRow[] | null) { cache = rows ? { at: Date.now(), rows } : null; error = null; }
