/** A typed buy price far from the stock's price: most often a total typed as a per-share price ($5 for a fractional
 *  share of a $284 stock), or a Tel Aviv/London price typed in agorot/pence. Warns with a fix, never blocks. */
export type PriceHint = { kind: "total" | "minor" | "far"; fix: number | null; text: string };

const near = (x: number, lo: number, hi: number) => x >= lo && x <= hi;

/** `entered`: the per-share price typed; `shares`: how many; `live`: the stock's price now (same currency);
 *  `date`: the trade's date, "" for today; `ticker`: Tel Aviv and London prices are often quoted in agorot/pence.
 *  Buys more than a year old are not checked (splits and real moves). */
export function priceCheck(entered: number | undefined | null, shares: number | undefined | null, live: number | null | undefined,
                           date = "", ticker = "", today = new Date().toISOString().slice(0, 10)): PriceHint | null {
  if (!entered || !(entered > 0) || !live || !(live > 0)) return null;
  if (date && (Date.parse(today) - Date.parse(date)) / 864e5 > 366) return null;
  const r = entered / live;
  if (near(r, 0.1, 10)) return null;
  const minor = { kind: "minor" as const, fix: entered / 100, text: "This looks like agorot or pence: prices are in shekels or pounds." };
  if (near(r, 50, 200) && /\.(TA|L|IL)$/i.test(ticker)) return minor;
  if (shares && shares > 0) {
    const each = entered / shares;                 // the number typed was what all the shares cost together
    if (near(each / live, 0.5, 2)) return { kind: "total", fix: each, text: "This looks like the total paid, not the price of one share." };
  }
  return { kind: "far", fix: null, text: `This is ${r < 1 ? `${Math.round(1 / r)}x below` : `${Math.round(r)}x above`} today's price.` };
}
