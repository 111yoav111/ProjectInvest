// Ten years of yearly figures on the phone: a line-by-line port of backend/invest/fundamentals.py (same rules, same
// samples: fundamentals.fixture.json). SEC company facts with the user's own contact (through the SEC gate in
// insiders/sec.ts); Yahoo's yearly series per figure when there is no contact, no such figure, or the SEC is a year
// behind. One tag, one unit and the latest filing per year; never a mix within one figure. Memory only, 24 hours.
import type { FinFigure, FinKey, FinPoint, StockFinancials } from "../api";
import { getJson } from "./http";
import { secJson, secTickers } from "./insiders/sec";

const YEARS = 10;
const ANNUAL_FORMS = ["10-K", "10-K/A", "10-KT", "20-F", "20-F/A", "40-F", "40-F/A"];
type Kind = "flow" | "stock" | "per_share" | "shares";
type Key = FinKey | "op_cash" | "capex";
const FIGURES: Record<Exclude<Key, "fcf">, [string, Kind, string[]]> = {
  revenue: ["Revenue", "flow", ["us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax", "us-gaap:Revenues", "us-gaap:SalesRevenueNet",
    "us-gaap:RevenueFromContractWithCustomerIncludingAssessedTax", "ifrs-full:Revenue"]],
  net_income: ["Net income", "flow", ["us-gaap:NetIncomeLoss", "ifrs-full:ProfitLossAttributableToOwnersOfParent"]],
  eps: ["EPS (diluted)", "per_share", ["us-gaap:EarningsPerShareDiluted", "ifrs-full:DilutedEarningsLossPerShare"]],
  op_cash: ["Operating cash flow", "flow", ["us-gaap:NetCashProvidedByUsedInOperatingActivities", "ifrs-full:CashFlowsFromUsedInOperatingActivities"]],
  capex: ["Capital spending", "flow", ["us-gaap:PaymentsToAcquirePropertyPlantAndEquipment", "ifrs-full:PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities"]],
  cash: ["Cash", "stock", ["us-gaap:CashAndCashEquivalentsAtCarryingValue", "ifrs-full:CashAndCashEquivalents"]],
  debt: ["Long-term debt", "stock", ["us-gaap:LongTermDebtNoncurrent", "ifrs-full:NoncurrentPortionOfNoncurrentBorrowings"]],
  shares: ["Shares (diluted)", "shares", ["us-gaap:WeightedAverageNumberOfDilutedSharesOutstanding", "ifrs-full:AdjustedWeightedAverageShares"]],
  buybacks: ["Buybacks", "flow", ["us-gaap:PaymentsForRepurchaseOfCommonStock", "ifrs-full:PaymentsToAcquireOrRedeemEntitysShares"]],
};
const SHOWN: FinKey[] = ["revenue", "net_income", "eps", "fcf", "cash", "debt", "shares", "buybacks"];
const LABELS: Record<string, string> = { ...Object.fromEntries(Object.entries(FIGURES).map(([k, v]) => [k, v[0]])), fcf: "Free cash flow" };
const YAHOO_TYPES: Record<FinKey, string> = { revenue: "annualTotalRevenue", net_income: "annualNetIncome", eps: "annualDilutedEPS",
  fcf: "annualFreeCashFlow", cash: "annualCashAndCashEquivalents", debt: "annualLongTermDebt",
  shares: "annualDilutedAverageShares", buybacks: "annualRepurchaseOfCapitalStock" };

type Fact = { start?: string; end?: string; val?: unknown; form?: string; filed?: string; accn?: string };
type Series = { tag: string; unit: string; points: FinPoint[] };
export type Parsed = { cik?: number; name?: string | null; currency: string | null; figures: Partial<Record<FinKey, FinFigure>> };

const day = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const days = (a: string, b: string) => Math.round((day(b) - day(a)) / 86_400_000);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** x was filed after y (the same day: the higher accession number). */
const later = (x: Fact, y?: Fact) => !y || (cmp(x.filed ?? "", y.filed ?? "") || cmp(x.accn ?? "", y.accn ?? "")) > 0;

function annual(facts: Fact[], kind: Kind, ends: Set<string> | null): Map<string, Fact> {
  const out = new Map<string, Fact>();
  for (const f of facts) {
    if (!ANNUAL_FORMS.includes(f.form ?? "") || typeof f.val !== "number" || !f.end) continue;
    const end = f.end;
    if (kind === "stock") { if (f.start || (ends && !ends.has(end))) continue; }
    else if (!f.start || days(f.start, end) < 350 || days(f.start, end) > 380) continue;
    if (later(f, out.get(end))) out.set(end, f);
  }
  return out;
}

function unitOf(units: Record<string, Fact[]>, kind: Kind): string | null {
  if (kind === "shares") return "shares" in units ? "shares" : null;
  const keys = Object.keys(units).filter((u) => (kind === "per_share" ? u.endsWith("/shares") : !u.includes("/") && u !== "shares" && u !== "pure"));
  let best: string | null = null, bs: [number, number] = [-1, -1];
  for (const u of keys) {
    const s: [number, number] = [units[u].filter((f) => ANNUAL_FORMS.includes(f.form ?? "")).length, u === "USD" ? 1 : 0];
    if (s[0] > bs[0] || (s[0] === bs[0] && s[1] > bs[1])) { best = u; bs = s; }
  }
  return best;
}

type Facts = Record<string, Record<string, { units?: Record<string, Fact[]> }>>;
function series(facts: Facts, key: Exclude<Key, "fcf">, ends: Set<string> | null): Series | null {
  const [, kind, tags] = FIGURES[key];
  let best: { score: [string, number, number]; tag: string; unit: string; pts: Map<string, Fact> } | null = null;
  tags.forEach((tag, rank) => {
    const [ns, name] = tag.split(":");
    const units = facts[ns]?.[name]?.units ?? {};
    const unit = unitOf(units, kind);
    if (!unit) return;
    const pts = annual(units[unit], kind, ends);
    if (!pts.size) return;
    const score: [string, number, number] = [[...pts.keys()].sort().pop()!, pts.size, -rank];
    if (!best || (cmp(score[0], best.score[0]) || score[1] - best.score[1] || score[2] - best.score[2]) > 0) best = { score, tag, unit, pts };
  });
  if (!best) return null;
  const { tag, unit, pts } = best as { tag: string; unit: string; pts: Map<string, Fact> };
  return { tag, unit, points: [...pts.keys()].sort().slice(-YEARS).map((e) => {
    const f = pts.get(e)!;
    return { end: e, value: f.val as number, form: f.form, filed: f.filed ?? null, accn: f.accn ?? null };
  }) };
}

const currency = (unit: string) => unit.split("/")[0];
export const filingUrl = (cik: number, accn?: string | null) =>
  accn ? `https://www.sec.gov/Archives/edgar/data/${cik}/${accn.replace(/-/g, "")}/${accn}-index.htm` : null;

export function parseCompanyFacts(doc: { cik?: number | string; entityName?: string; facts?: Facts }): Parsed {
  const facts = doc.facts ?? {}, cik = Number(doc.cik ?? 0);
  const out: Partial<Record<Key, Series>> = {};
  for (const k of ["revenue", "net_income", "eps", "op_cash", "capex", "shares", "buybacks"] as const) {
    const s = series(facts, k, null);
    if (s) out[k] = s;
  }
  const ends = new Set((["revenue", "net_income"] as const).flatMap((k) => out[k]?.points.map((p) => p.end) ?? []));
  for (const k of ["cash", "debt"] as const) {
    const s = series(facts, k, ends.size ? ends : null);
    if (s) out[k] = s;
  }
  const baseKey = (["revenue", "net_income"] as const).find((k) => out[k]);
  const base = baseKey ? currency(out[baseKey]!.unit) : null;
  for (const k of Object.keys(out) as Exclude<Key, "fcf">[]) {
    if (FIGURES[k][1] !== "shares" && base && currency(out[k]!.unit) !== base) delete out[k];
  }
  if (out.op_cash && out.capex) {
    const cap = new Map(out.capex.points.map((p) => [p.end, p]));
    const pts = out.op_cash.points.filter((p) => cap.has(p.end)).map((p) => ({ ...p, value: p.value - cap.get(p.end)!.value }));
    if (pts.length) out.fcf = { tag: `${out.op_cash.tag} - ${out.capex.tag}`, unit: out.op_cash.unit, points: pts };
  }
  const figures: Partial<Record<FinKey, FinFigure>> = {};
  for (const k of SHOWN) {
    const s = out[k];
    if (s) figures[k] = { label: LABELS[k], source: "SEC", tag: s.tag, unit: s.unit, points: s.points.map((p) => ({ ...p, url: filingUrl(cik, p.accn) })) };
  }
  return { cik, name: doc.entityName ?? null, currency: base, figures };
}

type YRow = { asOfDate?: string; periodType?: string; currencyCode?: string | null; reportedValue?: { raw?: unknown } } | null;
export function parseYahoo(doc: unknown): Parsed {
  const res = ((doc as { timeseries?: { result?: Record<string, unknown>[] } })?.timeseries?.result) ?? [];
  const byType = new Map<string, YRow[]>();
  for (const r of res) {
    const t = ((r.meta as { type?: string[] } | undefined)?.type ?? [])[0];
    if (t) byType.set(t, ((r[t] as YRow[] | undefined) ?? []).filter((x) => x));
  }
  const figures: Partial<Record<FinKey, FinFigure>> = {};
  let cur: string | null = null;
  for (const k of SHOWN) {
    const t = YAHOO_TYPES[k];
    const rows = new Map<string, [number, string | null]>();
    for (const x of byType.get(t) ?? []) {
      const v = x?.reportedValue?.raw;
      if ((x?.periodType ?? "12M") !== "12M" || typeof v !== "number" || !x?.asOfDate) continue;
      rows.set(x.asOfDate, [k === "buybacks" ? -v : v, x.currencyCode ?? null]);
    }
    if (!rows.size) continue;
    const ends = [...rows.keys()].sort().slice(-YEARS);
    const c = rows.get(ends[ends.length - 1])![1];
    if (k !== "shares") {
      if (ends.some((e) => { const rc = rows.get(e)![1]; return rc !== null && rc !== c; })) continue;
      cur = cur || c;
      if (c && cur && c !== cur) continue;
    }
    const unit = k === "shares" ? "shares" : k === "eps" ? `${c}/shares` : String(c);
    figures[k] = { label: LABELS[k], source: "Yahoo", tag: `yahoo:${t}`, unit, points: ends.map((e) => ({ end: e, value: rows.get(e)![0] })) };
  }
  return { currency: cur, figures };
}

export function merge(sec: Parsed | null, yahoo: Parsed | null) {
  const sf = sec?.figures ?? {}, yf = yahoo?.figures ?? {};
  const base = sec?.currency || yahoo?.currency || null;
  const out: Partial<Record<FinKey, FinFigure>> = {};
  for (const k of SHOWN) {
    const s = sf[k], y = yf[k];
    let pick = s;
    if (s && y && days(s.points[s.points.length - 1].end, y.points[y.points.length - 1].end) > 200) pick = y;
    pick = pick || y;
    if (pick && k !== "shares" && base && currency(pick.unit) !== base) pick = pick === y ? s : undefined;
    if (pick) out[k] = pick;
  }
  const srcs = [...new Set(Object.values(out).map((f) => f!.source))].sort((a, b) => (a !== "SEC" ? 1 : 0) - (b !== "SEC" ? 1 : 0));
  const filed = Object.values(out).filter((f) => f!.source === "SEC").flatMap((f) => f!.points.map((p) => p.filed ?? "")).sort();
  return { currency: base, figures: out, source: srcs.join(" + ") || null, last_filed: filed[filed.length - 1] || null };
}

// --------------------------------------------------------------------------- network (phone)
const cache = new Map<string, { at: number; v: Parsed | null }>();
const TTL = 24 * 3600_000;
async function cached(key: string, fn: () => Promise<Parsed | null>): Promise<Parsed | null> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.v;
  const v = await fn();
  cache.set(key, { at: Date.now(), v });
  return v;
}
async function yahooAnnual(ticker: string): Promise<Parsed> {
  const now = Math.floor(Date.now() / 1000);
  const q = `symbol=${encodeURIComponent(ticker)}&type=${Object.values(YAHOO_TYPES).join(",")}&period1=${now - 12 * 366 * 86400}&period2=${now + 86400}`;
  let last: unknown = null;
  for (const host of ["https://query2.finance.yahoo.com", "https://query1.finance.yahoo.com"]) {
    try { return parseYahoo(await getJson(`${host}/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(ticker)}?${q}`)); }
    catch (e) { last = e; }
  }
  throw new Error(`Yahoo's yearly figures did not load (${(last as Error)?.message ?? "no answer"})`);
}
async function secAnnual(ticker: string, contact: string): Promise<Parsed | null> {
  const c = (await secTickers(contact)).get(ticker.trim().toUpperCase().replace(/[./]/g, "-"));
  if (!c) return null;
  return parseCompanyFacts(await secJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${String(c).padStart(10, "0")}.json`, contact));
}

/** The stock page's ten years (same answer as the PC's /api/stock/{t}/financials). */
export async function stockFinancials(ticker: string, contact: string): Promise<StockFinancials> {
  const notes: string[] = [];
  let s: Parsed | null = null;
  if (!contact) notes.push("Yearly figures are from Yahoo. Add your SEC contact in Settings > Data sources for 10 years from the filings.");
  else {
    try {
      s = await cached(`sec:${ticker}`, () => secAnnual(ticker, contact));
      if (!s) notes.push("No SEC filer for this symbol: yearly figures are from Yahoo.");
    } catch (e) { notes.push(`The SEC did not answer (${String((e as Error).message).slice(0, 80)}): yearly figures are from Yahoo.`); }
  }
  let y: Parsed | null = null;
  try { y = await cached(`yahoo:${ticker}`, () => yahooAnnual(ticker)); }
  catch (e) { if (!s) throw new Error(`Yearly figures did not load: ${(e as Error).message}`); }
  const m = merge(s, y);
  if (!Object.keys(m.figures).length) throw new Error(`No yearly figures for ${ticker}`);
  return { ticker, cik: s?.cik ?? null, name: s?.name ?? null, ...m, notes, fetched_at: Date.now() / 1000 };
}
