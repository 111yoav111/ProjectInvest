import type { Holding } from "./api";

/** What you hold of a sector. `unknown`: holdings whose sector the data source has not given yet, so the share can be higher. */
export function sectorShare(holdings: Holding[], name: string, total: number) {
  const mine = holdings.filter((h) => (h.sector || "Unknown") === name);
  const value = mine.reduce((a, h) => a + h.value, 0);
  return { mine, value, share: total ? value / total : 0, unknown: name === "Unknown" ? [] : holdings.filter((h) => !h.sector).map((h) => h.ticker) };
}

/** The sentence under "Already in your portfolio": "room to add" only when every holding's sector is known. */
export function shareNote(share: number, unknown: string[]): string {
  if (share > 0.3) return "A large share already; adding more raises concentration.";
  return unknown.length ? "At least this much: some holdings have no sector yet." : "Room to add without heavy concentration.";
}
