// Rates and the economic calendar on the phone: a line-by-line port of the PC's backend/invest/macro.py.
// Official, free, keyless sources read by the app itself (native HTTP: no CORS), kept in memory only:
//   - US Treasury daily par yield curve (home.treasury.gov XML feed): 2-, 10-, 30-year yields and the curve's shape;
//   - New York Fed Markets API (markets.newyorkfed.org): the EFFR and the FOMC target range, day by day;
//   - Federal Reserve Board FOMC calendar page (federalreserve.gov): past and upcoming meetings;
//   - BLS Public Data API v1 (api.bls.gov, no key, 25 requests a day per internet address, shared with the PC app):
//     CPI, payrolls, unemployment, all three in ONE request (a POST), at most every 12 hours.
// BLS release DATES are not shown: www.bls.gov refuses automated requests, so a number is shown with its month.
// Fail closed: what cannot be confirmed is null, never guessed. macro.fixture.json (a copy of the PC's
// tests/macro_fixture.json) pins this file and the Python one to the same answers.
import type { Macro, MacroEvent } from "../api";
import { getJson, getRaw, postJson } from "./http";
import { localDay } from "../format";

export const TREASURY = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml";
export const NYFED = "https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json";
export const FOMC = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm";
export const BLS = "https://api.bls.gov/publicAPI/v1/timeseries/data/";
export const SERIES = { cpi: "CUUR0000SA0", jobs: "CES0000000001", unemployment: "LNS14000000" } as const;
type Source = "treasury" | "nyfed" | "fomc" | "bls";
// how long a good answer is kept, and how long to wait after a failure before asking again (BLS: 25 requests a day)
export const TTL: Record<Source, number> = { treasury: 3600, nyfed: 3600, fomc: 12 * 3600, bls: 12 * 3600 };
const RETRY: Record<Source, number> = { treasury: 600, nyfed: 600, fomc: 1800, bls: 3 * 3600 };
const WINDOW = 400;                     // days of history and future the calendar covers
const MINUS = "\u2212";
export const NOTE = "BLS release dates are not shown: bls.gov refuses automated requests. CPI and jobs numbers are shown with their month.";
const MONTHS: Record<string, number> = Object.fromEntries(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].map((m, i) => [m, i + 1]));

export type YieldRow = { date: string; m3: number | null; y2: number | null; y10: number | null; y30: number | null };
export type EffrRow = { date: string; effr: number | null; low: number; high: number };
export type Meeting = { start: string; end: string };
export type BlsRow = { period: string; value: number; preliminary: boolean };
type Bls = { cpi: BlsRow[] | null; jobs: BlsRow[] | null; unemployment: BlsRow[] | null };

// ---------------------------------------------------------------- parsers (pure; the PC has the same ones)
function num(s: string | null | undefined): number | null {
  if (s == null || s === "" || s === "-") return null;
  const v = Number(s);
  return Number.isFinite(v) && String(s).trim() !== "" ? v : null;
}
const str = (v: unknown): string | null => (v == null || typeof v === "boolean" ? null : String(v));
/** Python's round(x, n) for these values (no exact binary halves occur in them). */
const round = (x: number, n = 0) => Number(x.toFixed(n));
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar day `n` days after an ISO day (UTC math: no time zone or DST shift). */
export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** A valid calendar day as ISO, or null ("2026-02-30" is not one). */
function isoDay(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}

const ENTRY = /<m:properties>([\s\S]*?)<\/m:properties>/g;
const FIELD = /<d:(NEW_DATE|BC_3MONTH|BC_2YEAR|BC_10YEAR|BC_30YEAR)\b[^>]*>([^<]*)<\/d:\1>/g;

/** Treasury's XML feed -> [{date, m3, y2, y10, y30}] oldest first. A field the feed leaves empty is null. */
export function parseYields(xml: string): YieldRow[] {
  const out: YieldRow[] = [];
  for (const block of (xml || "").matchAll(ENTRY)) {
    const f: Record<string, string> = {};
    for (const m of block[1].matchAll(FIELD)) f[m[1]] = m[2];
    const day = (f.NEW_DATE || "").slice(0, 10);
    if (!ISO_DAY.test(day)) continue;
    out.push({ date: day, m3: num(f.BC_3MONTH), y2: num(f.BC_2YEAR), y10: num(f.BC_10YEAR), y30: num(f.BC_30YEAR) });
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return out;
}

/** The newest day with both the 2- and the 10-year yield; the curve is "inverted" when the 10-year is below the 2-year. */
export function yieldsSummary(rows: YieldRow[]): Macro["yields"] {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.y2 != null && r.y10 != null) {
      const spread = round(r.y10 - r.y2, 2);
      return { ...r, y2: r.y2, y10: r.y10, spread, curve: spread < 0 ? "inverted" : "normal" };
    }
  }
  return null;
}

/** NY Fed EFFR answer -> [{date, effr, low, high}] oldest first; rows without a target range are left out. */
export function parseEffr(data: unknown): EffrRow[] {
  const rows = data && typeof data === "object" ? (data as { refRates?: unknown }).refRates : null;
  const out: EffrRow[] = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r !== "object" || ((r as Record<string, unknown>).type ?? "EFFR") !== "EFFR") continue;
    const o = r as Record<string, unknown>;
    const day = String(o.effectiveDate ?? ""), lo = num(str(o.targetRateFrom)), hi = num(str(o.targetRateTo));
    if (ISO_DAY.test(day) && lo != null && hi != null && lo <= hi) out.push({ date: day, effr: num(str(o.percentRate)), low: lo, high: hi });
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return out;
}

const YEAR = /<h4>\s*<a[^>]*>\s*(\d{4}) FOMC Meetings\s*<\/a>\s*<\/h4>/g;
const MEETING = /fomc-meeting__month[^>]*>\s*<strong>([^<]+)<\/strong>[\s\S]*?fomc-meeting__date[^>]*>([^<]+)</g;

/** The Fed's FOMC calendar page -> [{start, end}] oldest first (`end` is the decision day). Scheduled meetings only. */
export function parseFomc(html: string): Meeting[] {
  const out: Meeting[] = [];
  const page = html || "";
  const heads = [...page.matchAll(YEAR)];
  heads.forEach((h, i) => {
    const year = Number(h[1]);
    const part = page.slice((h.index ?? 0) + h[0].length, i + 1 < heads.length ? heads[i + 1].index : page.length);
    for (const [, month, days] of part.matchAll(MEETING)) {
      const d = /^(\d{1,2})(?:-(\d{1,2}))?\*?$/.exec(days.trim());
      const ms = month.split("/").map((m) => MONTHS[m.trim().slice(0, 3).toLowerCase()]);
      if (!d || !ms.length || ms.some((m) => m === undefined) || ms.length > 2) continue;
      const m1 = ms[0], m2 = ms[ms.length - 1];
      const d1 = Number(d[1]), d2 = Number(d[2] || d[1]);
      const start = isoDay(year, m1, d1), end = isoDay(year + (m2 < m1 ? 1 : 0), m2, d2);
      if (!start || !end) continue;
      const span = (Date.parse(end) - Date.parse(start)) / 86400000;
      if (start <= end && span <= 3) out.push({ start, end });
    }
  });
  out.sort((a, b) => (a.end < b.end ? -1 : a.end > b.end ? 1 : 0));
  const uniq: Meeting[] = [];
  for (const m of out) if (!uniq.length || uniq[uniq.length - 1].end !== m.end) uniq.push(m);
  return uniq;
}

type BlsAnswer = { status?: string; message?: unknown[]; Results?: { series?: { seriesID?: string; data?: Record<string, unknown>[] }[] } };
/** A BLS v1 answer for one series -> [{period: "YYYY-MM", value, preliminary}] oldest first; "-" months are left out. */
export function parseBls(data: unknown): BlsRow[] {
  const d = data as BlsAnswer;
  if (!d || typeof d !== "object" || d.status !== "REQUEST_SUCCEEDED") {
    const why = d && typeof d === "object" ? (d.message ?? []).map(String).join("; ") : "no data";
    throw new Error(`BLS did not answer: ${why}`.slice(0, 200));
  }
  const series = d.Results?.series ?? [];
  const out: BlsRow[] = [];
  for (const r of series.length ? series[0].data ?? [] : []) {
    const p = String(r.period ?? ""), y = String(r.year ?? ""), v = num(str(r.value));
    if (!/^M(0[1-9]|1[0-2])$/.test(p) || !/^\d{4}$/.test(y) || v == null) continue;
    const pre = (Array.isArray(r.footnotes) ? r.footnotes : []).some((f) => !!f && typeof f === "object" && (f as { code?: unknown }).code === "P");
    out.push({ period: `${y}-${p.slice(1)}`, value: v, preliminary: pre });
  }
  out.sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : 0));
  return out;
}

/** One BLS v1 answer for several series (one POST) -> {key: rows}, each series read exactly as parseBls reads a
 *  one-series answer. A series missing from the answer fails the read (never half a set). */
export function parseBlsAll<K extends string>(data: unknown, series: Record<K, string>): Record<K, BlsRow[]> {
  const d = data as BlsAnswer;
  if (!d || typeof d !== "object" || d.status !== "REQUEST_SUCCEEDED") parseBls(data);     // throws with BLS's own message
  const by = new Map((d.Results?.series ?? []).filter((s) => !!s && typeof s === "object").map((s) => [s.seriesID, s]));
  const out = {} as Record<K, BlsRow[]>;
  for (const k of Object.keys(series) as K[]) {
    const s = by.get(series[k]);
    if (!s) throw new Error(`BLS sent no ${k} numbers`);
    out[k] = parseBls({ status: d.status, Results: { series: [s] } });
  }
  return out;
}

function back(period: string, months: number): string {
  const y = Number(period.slice(0, 4)), m = Number(period.slice(5));
  const k = y * 12 + (m - 1) - months;
  return `${String(Math.floor(k / 12)).padStart(4, "0")}-${String((k % 12) + 1).padStart(2, "0")}`;
}

/** CPI-U, not seasonally adjusted (BLS's headline 12-month change): the newest month whose year-earlier month exists. */
export function cpiYoy(rows: BlsRow[]): Macro["data"]["cpi"] {
  const by = new Map(rows.map((r) => [r.period, r.value]));
  for (let i = rows.length - 1; i >= 0; i--) {
    const prev = by.get(back(rows[i].period, 12));
    if (prev) return { period: rows[i].period, yoy: round((rows[i].value / prev - 1) * 100, 1) };
  }
  return null;
}

/** Nonfarm payrolls (thousands, seasonally adjusted): the newest month's change from the month before. */
export function jobsChange(rows: BlsRow[]): Macro["data"]["jobs"] {
  const by = new Map(rows.map((r) => [r.period, r]));
  for (let i = rows.length - 1; i >= 0; i--) {
    const prev = by.get(back(rows[i].period, 1));
    if (prev) return { period: rows[i].period, change_k: round(rows[i].value - prev.value), preliminary: rows[i].preliminary };
  }
  return null;
}

const latest = (rows: BlsRow[]): Macro["data"]["unemployment"] => (rows.length ? { period: rows[rows.length - 1].period, rate: rows[rows.length - 1].value } : null);
const bpOf = (a: number, b: number) => round((b - a) * 100);
const move = (bp: number) => `${bp > 0 ? "+" : MINUS}${(Math.abs(bp) / 100).toFixed(2)}`;
const range = (lo: number, hi: number) => `${lo.toFixed(2)}\u2013${hi.toFixed(2)}%`;

/** FOMC meetings and Fed rate changes as calendar events within WINDOW days of today (see macro.py fed_events). */
export function fedEvents(meetings: Meeting[], effr: EffrRow[], today: string): MacroEvent[] {
  const loDay = addDays(today, -WINDOW), hiDay = addDays(today, WINDOW), t = today;
  const events: MacroEvent[] = [], used = new Set<string>();
  for (const m of meetings) {
    const end = m.end;
    if (!(loDay <= end && end <= hiDay)) continue;
    if (end >= t) {
      events.push({ date: end, kind: "fed", label: "Fed decision", detail: "FOMC rate decision due", past: false, bp: null });
      continue;
    }
    const week = addDays(end, 7), weekBefore = addDays(end, -7);
    let before: EffrRow | undefined;
    for (let i = effr.length - 1; i >= 0; i--) if (weekBefore <= effr[i].date && effr[i].date <= end) { before = effr[i]; break; }
    const after = effr.find((r) => end < r.date && r.date <= week);
    if (!before || !after) {
      events.push({ date: end, kind: "fed", label: "Fed decision", detail: "Result not confirmed", past: true, bp: null });
      continue;
    }
    const bp = bpOf(before.high, after.high);
    let label: string, detail: string;
    if (bp === 0 && bpOf(before.low, after.low) === 0) {
      label = "Fed hold"; detail = `Fed held at ${range(after.low, after.high)}`;
    } else {
      used.add(after.date);
      label = `Fed ${move(bp)}`;
      detail = `Fed ${bp > 0 ? "raised" : "cut"} ${(Math.abs(bp) / 100).toFixed(2)} \u2192 ${range(after.low, after.high)}`;
    }
    events.push({ date: end, kind: "fed", label, detail, past: true, bp });
  }
  for (let i = 0; i + 1 < effr.length; i++) {
    const a = effr[i], b = effr[i + 1];
    if ((a.low === b.low && a.high === b.high) || used.has(b.date) || !(loDay <= b.date && b.date <= t)) continue;
    const bp = bpOf(a.high, b.high);
    events.push({ date: b.date, kind: "fed_change", label: `Fed ${move(bp)}`, detail: `Target range ${range(b.low, b.high)} from this day`, past: true, bp });
  }
  events.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  return events;
}

/** Everything the strip and the calendar show, from the parsed sources (null = that source failed). */
export function summary(yields: YieldRow[] | null, effr: EffrRow[] | null, meetings: Meeting[] | null, bls: Bls, today: string): Omit<Macro, "sources" | "as_of"> {
  const last = effr && effr.length ? effr[effr.length - 1] : null;
  const fed = last ? { date: last.date, effr: last.effr, low: last.low, high: last.high } : null;
  const events = meetings != null || (effr && effr.length) ? fedEvents(meetings ?? [], effr ?? [], today) : [];
  return {
    fed,
    yields: yields && yields.length ? yieldsSummary(yields) : null,
    events,
    next: events.find((e) => !e.past) ?? null,
    data: { cpi: bls.cpi && bls.cpi.length ? cpiYoy(bls.cpi) : null,
            jobs: bls.jobs && bls.jobs.length ? jobsChange(bls.jobs) : null,
            unemployment: bls.unemployment && bls.unemployment.length ? latest(bls.unemployment) : null },
    note: NOTE,
  };
}

// ---------------------------------------------------------------- live reading (memory cache, fail closed)
const cache = new Map<Source, { at: number; v: unknown }>();
const errors = new Map<Source, { at: number; msg: string }>();

async function cached<T>(name: Source, read: () => Promise<T>, now: number): Promise<[T | null, number | null, string | null]> {
  const hit = cache.get(name) as { at: number; v: T } | undefined;
  if (hit && now - hit.at < TTL[name]) return [hit.v, hit.at, null];
  const err = errors.get(name);
  if (err && now - err.at < RETRY[name]) return hit ? [hit.v, hit.at, err.msg] : [null, null, err.msg];
  try {
    const v = await read();
    cache.set(name, { at: now, v });
    errors.delete(name);
    return [v, now, null];
  } catch (e) {                          // network, HTTP error, bad answer: fail closed for this part only
    const msg = `${(e as Error).name || "Error"}: ${(e as Error).message}`.slice(0, 200);
    errors.set(name, { at: now, msg });
    return hit ? [hit.v, hit.at, msg] : [null, null, msg];
  }
}

async function text(url: string): Promise<string> {
  const r = await getRaw(url);
  if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
  return typeof r.data === "string" ? r.data : JSON.stringify(r.data);
}

const ym = (iso: string) => iso.slice(0, 7).replace("-", "");

async function readTreasury(today: string): Promise<YieldRow[]> {
  const url = (m: string) => `${TREASURY}?data=daily_treasury_yield_curve&field_tdr_date_value_month=${m}`;
  let rows = parseYields(await text(url(ym(today))));
  if (!rows.length) rows = parseYields(await text(url(ym(addDays(`${today.slice(0, 7)}-01`, -1)))));     // the month before
  if (!rows.length) throw new Error("no yields in Treasury's feed");
  return rows;
}

async function readEffr(today: string): Promise<EffrRow[]> {
  const rows = parseEffr(await getJson(`${NYFED}?startDate=${addDays(today, -(WINDOW + 10))}&endDate=${today}`));
  if (!rows.length) throw new Error("no EFFR rows from the NY Fed");
  return rows;
}

async function readFomc(): Promise<Meeting[]> {
  const rows = parseFomc(await text(FOMC));
  if (!rows.length) throw new Error("no meetings on the Fed's FOMC calendar page");
  return rows;
}

async function readBls(): Promise<Record<keyof typeof SERIES, BlsRow[]>> {
  // all three series in one request (BLS counts requests, not series): 1 per read, at most every 12 hours
  return parseBlsAll(await postJson(BLS, { seriesid: Object.values(SERIES) }), SERIES);
}

/** The rates strip and the calendar's macro events (same answer as the PC's /api/macro). */
export async function macro(today: string = localDay()): Promise<Macro> {
  const now = Date.now() / 1000;
  const [t, n, f, b] = await Promise.all([
    cached("treasury", () => readTreasury(today), now), cached("nyfed", () => readEffr(today), now),
    cached("fomc", readFomc, now), cached("bls", readBls, now)]);
  const bls = b[0] ?? { cpi: null, jobs: null, unemployment: null };
  const src = (x: [unknown, number | null, string | null]) => ({ ok: x[0] != null, read_at: x[1], error: x[2] });
  return { ...summary(t[0], n[0], f[0], bls, today), sources: { treasury: src(t), nyfed: src(n), fomc: src(f), bls: src(b) }, as_of: now };
}

/** Tests: forget what was read. */
export function resetMacro() { cache.clear(); errors.clear(); }
