// The advisor's pictures (PC): what the server draws up (backend/invest/pictures.py: same kinds, same fields; every
// number and sentence is made there, from live data) and the pure layout math the drawings use. No DOM here.
export type Half = { title: string; answer: string; tickers: string[]; notes: string[]; sources: string[]; as_of?: string };
export type RaceStock = { t: string; name: string; wins: number; size?: number | null };
export type Round = { key: string; q: string; win?: number | null; pos: (number | null)[]; vals: (string | null)[]; say: string; how: string };
export type Mark = { k: string; label: string; p: number; say: string };
export type Part = { k: string; label: string; v: number; say: string };
export type Pull = { t: string; name: string; v: number; say: string };
export type Dot = { t: string; name: string; off: number; q: number; size?: number | null; say: string };
export type Coin = { t: string; name: string; sector: string; w: number; coins: number; say: string };
export type Side = { n: number; people: number; value: number; shown: string; say: string };
export type Slot = { time: string; low: number; chance: number; say: string };
export type Scene = Half & (
  | { kind: "race"; stocks: RaceStock[]; rounds: Round[] }
  | { kind: "hill"; ticker: string; currency: string; price: number; marks: Mark[]; last_trade?: string | null }
  | { kind: "push"; ticker: string; day?: string; total: number; parts: Part[]; usual?: number | null; as_big?: string | null;
      events: { time: string; text: string; url?: string | null; by?: string | null }[] }
  | { kind: "money"; ticker: string; period?: string; sales?: string | null; net: number; parts: Part[]; was?: { period: string; net: number } | null;
      marks: { q: string; actual: number; est: number }[]; marks_say?: string | null; next?: string | null }
  | { kind: "deals"; dots: Dot[]; q_max: number }
  | { kind: "tug" | "market"; unit: "per100" | "pct"; total?: number | null; up: Pull[]; down: Pull[]; flat: string[] }
  | { kind: "hundred"; rows: Coin[]; sectors: { name: string; w: number }[]; drop?: string | null }
  | { kind: "insiders"; ticker: string; buy: Side; sell: Side; top: string[]; funds?: { up: number; down: number; say: string } | null }
  | { kind: "clock"; ticker: string; level: string; days?: number; slots: Slot[]; win?: { start: string; end: string } | null });
export type Kind = Scene["kind"];

const LISTS: Record<Kind, string[]> = {
  race: ["stocks", "rounds"], hill: ["marks"], push: ["parts", "events"], money: ["parts", "marks"], deals: ["dots"], tug: ["up", "down", "flat"],
  market: ["up", "down", "flat"], hundred: ["rows", "sectors"], insiders: ["top"], clock: ["slots"],
};
/** A saved picture, or null when it is not one this version can draw (an old or damaged one shows nothing, not an error). */
export function asScene(x: unknown): Scene | null {
  const s = x as Record<string, unknown> | null;
  if (!s || typeof s !== "object" || typeof s.kind !== "string" || !Object.hasOwn(LISTS, s.kind) || typeof s.title !== "string") return null;
  if (!LISTS[s.kind as Kind].every((k) => Array.isArray(s[k]) && (s[k] as unknown[]).every((v) => v != null))) return null;
  if (s.kind === "insiders" && !(s.buy && s.sell)) return null;
  if (s.kind === "race" && !(s.rounds as Round[]).every((r) => Array.isArray(r.pos) && Array.isArray(r.vals))) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((z): z is string => typeof z === "string") : []);
  return { ...s, answer: String(s.answer ?? ""), notes: list(s.notes), sources: list(s.sources), tickers: list(s.tickers) } as unknown as Scene;
}

/** An answer split at its picture marks: `[[picture 12]]` becomes the picture, the rest stays text. */
export function splitAnswer(text: string): (string | number)[] {
  const out: (string | number)[] = [];
  text.split(/[ \t]*`?\[\[picture (\d{1,9})\]\]`?[ \t]*/g).forEach((p, i) => {
    if (i % 2) out.push(Number(p));
    else if (p.trim()) out.push(p.replace(/\n{3,}/g, "\n\n").trim());
  });
  return out;
}

/** Labels over a line of points: each goes to the lowest row where it does not touch another. Returns each label's
 *  row and its middle x, kept inside 0..w. `xs` and `widths` in px. */
export function placeLabels(xs: number[], widths: number[], w: number, gap = 10): { row: number; x: number }[] {
  const ends: [number, number][][] = [];
  const out: { row: number; x: number }[] = xs.map(() => ({ row: 0, x: 0 }));
  for (const i of xs.map((_, i) => i).sort((a, b) => xs[a] - xs[b])) {
    const h = Math.min(widths[i], w) / 2, x = Math.min(w - h, Math.max(h, xs[i]));
    let row = 0;
    while (ends[row]?.some(([a, b]) => x - h < b + gap && x + h > a - gap)) row++;
    (ends[row] ??= []).push([x - h, x + h]);
    out[i] = { row, x };
  }
  return out;
}

/** The hill's shape: 0..1 across the price range -> 0..1 of its height (gentle foot, steep middle, round top). */
export const slope = (u: number) => { const x = Math.min(1, Math.max(0, u)); return 0.08 + 0.86 * x * x * (3 - 2 * x); };

/** Steps of a move that adds up: each part from where the last one ended. */
export function steps(parts: { v: number }[]): { from: number; to: number }[] {
  let at = 0;
  return parts.map((p) => { const from = at; at = Math.round((at + p.v) * 100) / 100; return { from, to: at }; });
}

/** $100 of sales as streams: what comes in (sales, and whatever had to be added) and where it goes. Both sides are equal. */
export function streams(s: { parts: Part[]; net: number }): { ins: Part[]; outs: Part[]; total: number } {
  const ins: Part[] = [{ k: "sales", label: "$100 of sales", v: 100, say: "Everything customers paid, as $100." }];
  const outs = s.parts.filter((p) => p.v > 0);
  for (const p of s.parts) if (p.v < 0) ins.push({ ...p, label: "Other income", v: -p.v });
  if (s.net >= 0) outs.push({ k: "keep", label: "It keeps", v: s.net, say: `Profit: ${dollars(s.net)} of every $100 is left for the owners.` });
  else ins.push({ k: "hole", label: "Paid from savings or loans", v: -s.net, say: `The costs are bigger than the sales: ${dollars(-s.net)} more had to come from somewhere else.` });
  const sum = (l: Part[]) => l.reduce((a, p) => a + p.v, 0);
  return { ins, outs, total: Math.max(sum(ins), sum(outs)) };
}
export const dollars = (v: number) => `$${Math.abs(v).toFixed(2).replace(/\.00$/, "")}`;
export const signed = (v: number, unit: "pct" | "per100" = "pct") =>
  `${v > 0 ? "+" : v < 0 ? "−" : ""}${unit === "pct" ? `${Math.abs(v).toFixed(2)}%` : dollars(v)}`;

/** How far the scale tips, -1 (all sold) .. 1 (all bought); 0 when nobody traded. */
export const tilt = (buy: number, sell: number) => (buy + sell > 0 ? (buy - sell) / (buy + sell) : 0);
