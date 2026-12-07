// The stock page's "Insiders & officials" box on the phone: a line-by-line port of stock_summary in the PC's
// backend/invest/disclosures/service.py (same counts, lines and ranking; summary.test.ts pins them to the PC's numbers).
// Facts only: counts, people, amounts, dates.
import type { InsiderTrade, OfficialTrade, StockInsiders } from "../../api";

const STOCKLIKE = ["stock", "option", "ETF"];
const SENIOR = ["chief executive", "ceo", "chief financial", "cfo", "president", "chair", "chief operating", "coo", "founder"];
export const HOW_TO_READ = "Insiders buying with their own money is the stronger sign; they sell for many reasons (taxes, "
  + "diversifying, planned sales). Officials report up to 45 days late and in ranges. None of this is advice.";

type Counts = StockInsiders["insiders"]["d90"];
type Note = StockInsiders["notable"][number];
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** One key per member (filings spell names differently): the House district and surname, a senator's full name. */
const whoOf = (t: OfficialTrade) => t.chamber === "senate" ? `senate|${t.name.toLowerCase().split(/\s+/).join(" ")}`
  : `${t.district ?? ""}|${(t.name.split(" ").pop() || "").toLowerCase()}`;

function window<T>(rows: T[], since: string, date: (r: T) => string, side: (r: T) => string, who: (r: T) => string, amount: (r: T) => number): Counts {
  let buys = 0, sells = 0, buyAmount = 0, sellAmount = 0;
  const buyers = new Set<string>(), sellers = new Set<string>();
  for (const r of rows) {
    if (date(r).slice(0, 10) < since) continue;
    if (side(r) === "buy") { buys++; buyers.add(who(r)); buyAmount += amount(r) || 0; }
    else { sells++; sellers.add(who(r)); sellAmount += amount(r) || 0; }
  }
  return { buys, sells, buyers: buyers.size, sellers: sellers.size, buy_amount: buyAmount, sell_amount: sellAmount };
}

function line(w: Counts, who: string, days: number): string {
  const n = (k: number) => `${k} ${k !== 1 ? who : who.slice(0, -1)}`;          // "1 insider", "3 insiders"
  if (!w.buys && !w.sells) return `No ${who} bought or sold in the last ${days} days.`;
  if (w.buys && !w.sells) return `${n(w.buyers)} bought, none sold, in the last ${days} days.`;
  if (w.sells && !w.buys) return `${n(w.sellers)} sold, none bought, in the last ${days} days.`;
  return `${n(w.buyers)} bought and ${w.sellers} sold in the last ${days} days.`;
}

export function stockSummary(o: { ticker: string; partial: boolean; insiders: InsiderTrade[]; officials: OfficialTrade[]; gaps: string[];
  insiderSource: string | null; today?: Date }): StockInsiders {
  const today = o.today ?? new Date();
  const back = (days: number) => iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() - days));
  const d90 = back(90), d365 = back(365);
  const ins = o.insiders.filter((r) => (r.kind === "buy" || r.kind === "sell") && r.date);
  const off = o.officials.filter((t) => STOCKLIKE.includes(t.type) && !t.date_suspect && (t.tx === "buy" || t.tx.startsWith("sell")));
  const oSide = (t: OfficialTrade) => (t.tx === "buy" ? "buy" : "sell");
  const iWin = (since: string) => window(ins, since, (r) => r.date, (r) => r.kind, (r) => r.name ?? "None", (r) => Number(r.value || 0));
  const oWin = (since: string) => window(off, since, (t) => t.date, oSide, whoOf, (t) => t.amount_min || 0);
  const i90 = iWin(d90), i365 = iWin(d365), o90 = oWin(d90), o365 = oWin(d365);

  // Who to read first: one line per person and side; an insider's open-market buy ranks highest (see the PC's comment).
  const people = new Map<string, Note>();
  const note = (group: Note["group"], who: string, role: string | null, side: Note["side"], date: string, lo: number, hi: number | null,
    extra: { planned?: boolean; owner?: string | null; reported?: string | null; late_days?: number | null; source?: string | null }) => {
    const key = `${group}\u0000${who}\u0000${side}`;
    let n = people.get(key);
    if (!n) people.set(key, n = { group, who, role, side, n: 0, first: date, date, amount: 0, amount_max: 0, open_ended: false, planned: true,
      owner: null, reported: null, late_days: null, source: null });
    n.n++;
    n.first = n.first < date ? n.first : date;
    n.date = n.date > date ? n.date : date;
    n.amount = (n.amount ?? 0) + (lo || 0);
    n.amount_max = (n.amount_max ?? 0) + (hi ?? (lo || 0));
    n.open_ended = n.open_ended || (hi == null && group === "official");
    n.planned = n.planned && !!extra.planned;
    if (date === n.date) {
      for (const k of ["owner", "reported", "late_days", "source"] as const) if (k in extra) (n as Record<string, unknown>)[k] = extra[k] ?? null;
    }
  };
  for (const r of ins) {
    const d = r.date.slice(0, 10);
    if (d >= d365) { const v = Number(r.value || 0); note("insider", r.name || "?", r.role || null, r.kind as Note["side"], d, v, v, { planned: r.planned_10b5_1, source: r.source ?? null }); }
  }
  for (const t of off) {
    if (t.date >= d365) note("official", t.name, t.district ?? null, oSide(t), t.date, t.amount_min || 0, t.amount_max,
      { owner: t.owner && t.owner !== "self" ? t.owner : null, reported: t.notified, late_days: t.late_days, source: t.source });
  }
  const score = (n: Note) => {
    let x = n.date >= d90 ? 2 : 1;
    const amount = n.amount ?? 0, role = n.role ?? "";
    if (n.group === "insider") {
      x *= (n.side === "buy" ? 3 : 1) * (SENIOR.some((k) => role.toLowerCase().includes(k)) ? 1.6 : 1);
      x *= (n.planned ? 0.4 : 1) * (1 + Math.min(amount, 5e7) / 1e6 * 0.15);
    } else {
      x *= (n.side === "buy" ? 1.5 : 1) * (1 + Math.min(amount, 5e6) / 1e5 * 0.2);
      x *= role && !/\d/.test(role) && role !== "Senate" ? 1.3 : 1;        // executive branch
    }
    return x;
  };
  const all = [...people.values()];
  const top: Note[] = [];
  for (const g of ["insider", "official"] as const) {
    top.push(...all.filter((n) => n.group === g).sort((a, b) => score(b) - score(a) || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).slice(0, 3));
  }
  top.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  for (const n of top) n.planned = n.planned && n.group === "insider";
  return {
    ticker: o.ticker, partial: o.partial, gaps: o.gaps, insider_source: o.insiderSource,
    insiders: { d90: i90, d365: i365, line: i90.buys || i90.sells ? line(i90, "insiders", 90) : line(i365, "insiders", 365) },
    officials: { d90: o90, d365: o365, line: o90.buys || o90.sells ? line(o90, "officials", 90) : line(o365, "officials", 365) },
    notable: top, how_to_read: HOW_TO_READ,
  };
}
