// New SEC filings on the user's holdings, as short neutral lines for the portfolio page: a few 8-K items worth a look,
// open-market insider buys (Form 4, code P), famous funds opening or closing a position (13F) and officials' trades
// (Congress, the executive branch) reported lately. The PC server and the phone read the filings the same way (with the
// user's own SEC contact); this file only picks and words them.
import type { FamousHolder, InsiderTrade, OfficialTrade, SecFiling } from "../api";

/** 8-K items shown (Form 8-K General Instructions B): the rest are routine (results, votes, exhibits, ...). Named as filed. */
export const ITEMS: Record<string, string> = {
  "1.03": "Bankruptcy or receivership",
  "2.04": "Event that speeds up or adds to a debt",
  "2.06": "Material impairment",
  "3.01": "Delisting notice or a listing rule not met",
  "4.01": "Change of auditor",
  "4.02": "Earlier financial statements no longer to be relied on",
  "5.02": "Officers or directors: departure, appointment or pay",
};
export const BUY_MIN = 100_000;          // smaller open-market buys are left out
export const DAYS = 30;                  // 8-Ks and insider buys filed in the last 30 days
export const FUND_DAYS = 45;             // 13Fs are due 45 days after the quarter: one filing season

export type FilingNote = { ticker: string; date: string; kind: "8-K" | "buy" | "fund" | "official"; what: string; url: string };

/** "YYYY-MM-DD", `days` before `today`. */
export function daysBefore(today: string, days: number): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/** One line per 8-K filed on or after `since` that reports any of ITEMS. */
export function eightKNotes(ticker: string, filings: SecFiling[], since: string): FilingNote[] {
  return filings.filter((f) => /^8-K/.test(f.form) && f.date >= since).flatMap((f) => {
    const hit = f.items.map((i) => i.trim()).filter((i) => ITEMS[i]);
    return hit.length ? [{ ticker, date: f.date, kind: "8-K" as const, url: f.url,
      what: `${f.form}: ${hit.map((i) => ITEMS[i]).join("; ")}` }] : [];
  });
}

/** Open-market buys on or after `since`, one line per person and day, when they add up to BUY_MIN or more. */
export function buyNotes(ticker: string, buys: InsiderTrade[], since: string): FilingNote[] {
  const by = new Map<string, { t: InsiderTrade; value: number }>();
  for (const t of buys) {
    if (t.kind !== "buy" || !t.value || t.date < since) continue;
    const k = `${t.name}|${t.date}`;
    const x = by.get(k);
    by.set(k, { t: x?.t ?? t, value: (x?.value ?? 0) + t.value });
  }
  return [...by.values()].filter((x) => x.value >= BUY_MIN).map(({ t, value }) => ({
    ticker, date: t.date, kind: "buy" as const, url: t.source ?? "",
    what: `Insider buy: ${t.name}${t.role ? ` (${t.role})` : ""}, ${money(value)}`,
  }));
}

/** Famous funds whose 13F, filed on or after `since`, opened or closed a position in this stock. */
export function fundNotes(ticker: string, holders: FamousHolder[], since: string, nameOf: (cik: number) => string | undefined): FilingNote[] {
  return holders.filter((h) => (h.change === "new" || h.change === "sold out") && h.filed >= since).map((h) => ({
    ticker, date: h.filed, kind: "fund" as const, url: h.url,
    what: `${nameOf(h.cik) ?? h.name} ${h.change === "new" ? "opened a position" : "sold its whole position"} (13F, ${quarter(h.period)})`,
  }));
}

/** Newest first, at most `max` lines. */
export const newestFirst = (notes: FilingNote[], max = 6) =>
  [...notes].sort((a, b) => (a.date === b.date ? a.ticker.localeCompare(b.ticker) : a.date < b.date ? 1 : -1)).slice(0, max);

const money = (v: number) => v >= 1e6 ? `$${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : `$${Math.round(v / 1e3)}K`;
const quarter = (period: string) => {
  const m = /^(\d{4})-(\d{2})/.exec(period);
  return m ? `Q${Math.ceil(Number(m[2]) / 3)} ${m[1]}` : period;
};

const OWNER: Record<string, string> = { spouse: "spouse's account", joint: "joint account", child: "dependent child's account", dependent: "dependent child's account" };
const STOCKLIKE = ["stock", "option", "ETF"];
/** Officials' buys and sales of this stock reported on or after `since` (as reported: amounts are ranges, the report can
 *  come up to 45 days after the trade): one line per person, side and report, with whose account it was. Never more. */
export function officialNotes(ticker: string, trades: OfficialTrade[], since: string): FilingNote[] {
  const by = new Map<string, { t: OfficialTrade; n: number; lo: number; hi: number; open: boolean; first: string; last: string }>();
  for (const t of trades) {
    if (!STOCKLIKE.includes(t.type) || t.date_suspect || !(t.tx === "buy" || t.tx.startsWith("sell"))) continue;
    const day = t.notified || t.date;
    if (!day || day < since) continue;
    const side = t.tx === "buy" ? "buy" : "sell", k = `${t.name}|${side}|${day}|${t.owner}`;
    const x = by.get(k) ?? { t, n: 0, lo: 0, hi: 0, open: false, first: t.date, last: t.date };
    by.set(k, x);
    x.n++; x.lo += t.amount_min ?? 0; x.hi += t.amount_max ?? t.amount_min ?? 0; x.open ||= t.amount_max == null;
    if (t.date < x.first) x.first = t.date;
    if (t.date > x.last) x.last = t.date;
  }
  return [...by.values()].map(({ t, n, lo, hi, open, first, last }) => {
    const side = t.tx === "buy" ? (n > 1 ? `${n} buys` : "a buy") : (n > 1 ? `${n} sales` : "a sale");
    const amount = !lo && !hi ? (t.amount || "amount not given") : open ? `over ${money(lo)}` : lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`;
    const whose = t.owner && t.owner !== "self" ? `, ${OWNER[t.owner.toLowerCase()] ?? `${t.owner} account`}` : "";
    const when = first === last ? first : `${first} to ${last}`;
    return { ticker, date: t.notified || t.date, kind: "official" as const, url: t.source ?? "",
      what: `${t.name}${t.district ? ` (${t.district})` : ""} reported ${side}, ${amount}${whose}, traded ${when}` };
  });
}
