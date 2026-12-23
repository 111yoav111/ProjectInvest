// The Alerts page's one feed: the alerts for your stocks and the whole-market alerts together, newest first, each in
// one plain category, with a short line, its stock and its story. Pure functions (tested in feed.test.ts).
import type { MAlert } from "./market";
import type { Alert } from "./watch";

export type Category = "moves" | "leadership" | "lawsuits" | "investigations" | "trouble" | "deals" | "insiders" | "officials" | "other";
// news first, then trades; a fixed order keeps the chips where you expect them
export const CATEGORIES: [Category, string][] = [["moves", "Big moves"], ["leadership", "Leadership"], ["lawsuits", "Lawsuits"],
  ["investigations", "Investigations"], ["trouble", "Red flags"], ["deals", "Deals"], ["insiders", "Insiders"], ["officials", "Officials"], ["other", "Other"]];
export const CATEGORY_LABEL = Object.fromEntries(CATEGORIES) as Record<Category, string>;
export type FeedItem = {
  id: string; at: number; ticker: string; name?: string;
  title: string;                 // the line itself, without the "TICKER: " in front
  detail: string;                // where it comes from (the source, the company, the amount)
  url?: string;                  // the story or filing
  cat: Category; mine: boolean;  // mine: about your own stocks (holdings, watchlist, followed)
  urgent: boolean;
  group: boolean;                // one official's report with many trades (Follow is for one stock, not shown)
  news?: boolean;                // a headline (folded with the same stock's other headlines of the kind that day)
  quiet?: boolean;               // listed, not told (a repeat, found late, past the day's notifications)
  more?: FeedItem[];             // the headlines folded under this one, newest first
};
const TOPIC: Record<string, Category> = {
  leadership: "leadership", management: "leadership", lawsuit: "lawsuits", legal: "lawsuits", investigation: "investigations", regulator: "investigations",
  deal: "deals", move: "moves", level: "moves", solvency: "trouble", delisting: "trouble", accounting: "trouble", incident: "trouble", outlook: "trouble", "trade rules": "other",
  insider: "insiders", "insider buy": "insiders", "insider sell": "insiders", "cluster buy": "insiders", official: "officials",
};
export const categoryOf = (topic: string | undefined): Category => TOPIC[topic ?? ""] ?? "other";
/** "NVDA: Nvidia reinstates…" -> "Nvidia reinstates…" (the stock is shown on its own). */
export const lineOf = (title: string, ticker: string) => (title.startsWith(`${ticker}: `) ? title.slice(ticker.length + 2) : title.startsWith(`${ticker} `) ? title.slice(ticker.length + 1) : title);
/** An older "my stocks" news alert has no topic: its body ends with it ("Reuters · leadership"). */
const topicOfMine = (a: Alert) => a.topic ?? (a.kind === "news" ? a.body.split(" · ").pop() : a.kind);

export function feedOf(mine: Alert[], market: MAlert[]): FeedItem[] {
  const out = new Map<string, FeedItem>();
  // news is shown at the time it was published (a headline found late sits where it belongs, marked)
  for (const a of mine) out.set(a.id, { id: a.id, at: a.pub ?? a.at, ticker: a.ticker, title: lineOf(a.title, a.ticker), url: a.url,
    detail: `${a.note ? `${a.note} · ` : ""}${a.kind === "news" ? a.body.split(" · ")[0] : a.body}`,   // news: its source (the category says why)
    cat: categoryOf(topicOfMine(a)), mine: true, urgent: false, group: false, news: a.kind === "news", quiet: !!a.silent });
  // a repeat (the same company and kind within 7 days) is listed too, marked, but never as urgent
  for (const a of market) if (!out.has(a.id)) out.set(a.id, { id: a.id, at: a.pub ?? a.at, ticker: a.ticker, name: a.name, title: lineOf(a.title, a.ticker),
    detail: `${a.note ? `${a.note} · ` : a.silent ? "Again this week · " : ""}${a.src === "news" || a.src === "event" ? (a.name ?? a.body) : a.body}`, url: a.url, cat: categoryOf(a.topic),
    mine: false, urgent: a.tier === "urgent" && !a.silent, group: !!a.ids?.length, news: a.src === "news", quiet: !!a.silent });
  return fold([...out.values()].sort((a, b) => b.at - a.at));
}
/**
 * One row per story: a stock's headlines of one kind on one day are one row, led by the one that was told (else the
 * first), with "+N more" under it, at the time of the newest. Filings and trades always keep their own rows.
 */
export function fold(items: FeedItem[]): FeedItem[] {
  const groups = new Map<string, FeedItem[]>();
  for (const x of items) {
    if (!x.news) continue;
    const k = `${dayOf(x.at)}|${x.ticker.split(".")[0]}|${x.cat}`;
    groups.set(k, [...(groups.get(k) ?? []), x]);
  }
  const lead = new Map<FeedItem, FeedItem[]>(), under = new Set<FeedItem>();
  for (const xs of groups.values()) {
    if (xs.length < 2) continue;
    const first = [...xs].reverse(), head = first.find((x) => !x.quiet) ?? first[0];
    lead.set(head, xs.filter((x) => x !== head));
    for (const x of xs) if (x !== head) under.add(x);
  }
  return items.filter((x) => !under.has(x)).map((x) => {
    const more = lead.get(x);
    return more ? { ...x, at: Math.max(x.at, ...more.map((y) => y.at)), urgent: x.urgent || more.some((y) => y.urgent), more } : x;
  }).sort((a, b) => b.at - a.at);
}
// the words people search with that a headline may not contain ("leadership change", "lawsuit", Hebrew)
const KEYS: Record<Category, string> = {
  moves: "move moves jump jumps plunge soar surge drop",
  leadership: "ceo cfo chair chief executive management leadership change resigns appointed מנכל יור",
  lawsuits: "lawsuit lawsuits sued court class action fine verdict settlement תביעה",
  investigations: "investigation probe sec doj ftc regulator charges חקירה",
  trouble: "bankruptcy default restatement auditor delisting cyber breach recall warning red flag",
  deals: "merger acquisition takeover buyout deal מיזוג",
  insiders: "insider form 4 bought sold",
  officials: "congress senator rep official",
  other: "",
};
const norm = (s: string) => s.toLowerCase().replace(/["'״׳]/g, "");
/** Search: a ticker typed exactly shows that stock only; otherwise every word must appear (line, company, source, category). */
export function search(items: FeedItem[], q: string): FeedItem[] {
  const words = norm(q).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  if (words.length === 1) {
    const t = words[0].toUpperCase(), hit = items.filter((x) => x.ticker === t || x.ticker.split(".")[0] === t);
    if (hit.length || t.length <= 2) return hit;              // a word this short is a ticker or nothing ("T" is not every "Target")
  }
  return items.filter((x) => {
    const hay = norm(`${x.ticker} ${x.name ?? ""} ${x.title} ${x.detail} ${CATEGORY_LABEL[x.cat]} ${KEYS[x.cat]} ${(x.more ?? []).map((y) => y.title).join(" ")}`);
    return words.every((w) => hay.includes(w));
  });
}
export const counts = (items: FeedItem[]) => {
  const c = {} as Record<Category, number>;
  for (const x of items) c[x.cat] = (c[x.cat] ?? 0) + 1;
  return c;
};
/** The local day (YYYY-MM-DD) of a time, in the phone's time zone. */
export const dayOf = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
/** Today's summary: how many (a story with many headlines is one), how many urgent, and the three that matter most
 *  (urgent and your own first; one per stock, so a busy stock does not fill it). */
export function summaryOf(items: FeedItem[], now: number): { n: number; urgent: number; top: FeedItem[] } {
  const today = items.filter((x) => dayOf(x.at) === dayOf(now));
  const seen = new Set<string>();
  const top = [...today].sort((a, b) => Number(b.urgent) - Number(a.urgent) || Number(b.mine) - Number(a.mine) || b.at - a.at)
    .filter((x) => !seen.has(x.ticker) && !!seen.add(x.ticker)).slice(0, 3);
  return { n: today.length, urgent: today.filter((x) => x.urgent).length, top };
}
