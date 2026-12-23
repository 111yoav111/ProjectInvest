/** The size of a stock's label in the map's units, or 0 when it could not be read: under 8 px on screen, or much wider
 *  than its dot. `px` is how many screen pixels one unit takes at this zoom (0 until the map was measured). */
export function labelSize(r: number, chars: number, px: number): number {
  const want = Math.min(13, Math.max(6, r * 0.62));
  if (!(px > 0)) return r >= 10 ? want : 0;
  const size = Math.max(want, 8 / px);
  return chars * size * 0.6 <= r * 2.4 ? size : 0;
}
/** A sector's name: at least 9 px on screen. */
export const sectorSize = (r: number, zoom: number, px: number): number =>
  Math.max(Math.max(11, Math.min(18, r / 5)) / Math.sqrt(zoom), px > 0 ? 9 / px : 0);
const SHORT: Record<string, string> = { "Communication Services": "Communication", "Consumer Defensive": "Staples", "Consumer Cyclical": "Consumer", "Financial Services": "Financials", "Basic Materials": "Materials" };
/** A sector's name where there is little room (a phone's map): its title keeps the full one. */
export const shortSector = (s: string) => SHORT[s] ?? s;
