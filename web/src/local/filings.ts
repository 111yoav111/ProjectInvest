// New SEC filings on the user's holdings, as short neutral lines for the portfolio page: a few 8-K items worth a look,
// open-market insider buys (Form 4, code P) and famous funds opening or closing a position (13F). The PC server and
// the phone read the filings the same way (with the user's own SEC contact); this file only picks and words them.
import type { FamousHolder, InsiderTrade, SecFiling } from "../api";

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

export type FilingNote = { ticker: string; date: string; kind: "8-K" | "buy" | "fund"; what: string; url: string };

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
