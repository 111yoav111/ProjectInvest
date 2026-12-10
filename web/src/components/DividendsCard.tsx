// The portfolio page's dividends card: estimated dividend income per year and per holding, from your trades and each
// stock's dividends per share (before tax). The math is the PC's dividend_income / local dividendIncome.
import { useEffect, useState } from "react";
import { api, getBackend, type Dividends, type Snapshot } from "../api";
import { money } from "../format";
import { Hint } from "./Hint";

let cached: { at: number; key: string; d: Dividends } | null = null;      // kept for 10 minutes

export function DividendsCard({ snap, onOpenStock }: { snap: Snapshot; onOpenStock: (t: string) => void }) {
  const key = snap.holdings.map((h) => `${h.ticker}:${h.shares}`).sort().join(",");
  const [d, setD] = useState<Dividends | null>(cached?.key === key ? cached.d : null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    setD(cached?.key === key ? cached.d : null); setFailed(null);   // other holdings: never the old ones' dividends
    if (!getBackend().dividends || (cached?.key === key && Date.now() - cached.at < 600_000)) return;
    let alive = true;
    api.dividends!()
      .then((x) => { cached = { at: Date.now(), key, d: x }; if (alive) { setD(x); setFailed(null); } })
      .catch((e) => alive && setFailed((e as Error).message));
    return () => { alive = false; };
  }, [key]);
  if (!getBackend().dividends) return null;
  const years = (d?.years ?? []).slice(0, 5);
  const shown = open ?? years[0]?.year ?? null;
  const rows = (d?.rows ?? []).filter((r) => r.year === shown);
  return (
    <section className="divs card" aria-label="Dividends">
      <h2 className="risk-h">Dividends <Hint label="About the dividends card">{d?.note ?? "Estimated from your trades, before tax."}</Hint></h2>
      {failed ? <p className="muted small fil-none">Dividends could not be read: {failed}</p>
        : !d ? <span className="skeleton risk-sk" />
        : !years.length ? <p className="muted small fil-none">No dividends on what you held{d.unread.length ? " (some stocks could not be read)" : ""}.</p>
        : <>
          <div className="seg divs-years" role="group" aria-label="Year">
            {years.map((y) => (
              <button key={y.year} type="button" className={y.year === shown ? "on" : ""} aria-pressed={y.year === shown} onClick={() => setOpen(y.year)}>
                {y.year} <b>{money(y.total, d.base_currency, true)}</b>{y.complete ? "" : "*"}
              </button>))}
          </div>
          <ul className="fil-list">
            {rows.map((r) => (
              <li key={r.ticker}>
                <button type="button" className="risk-tk" onClick={() => onOpenStock(r.ticker)}>{r.ticker}</button>
                <span className="fil-what">{money(r.amount, r.currency)}</span>
                <span className="muted small">{r.payments} payment{r.payments === 1 ? "" : "s"}</span>
              </li>))}
          </ul>
          {years.some((y) => !y.complete) && <p className="muted small fil-none">* Not in the total: no exchange rate for some currencies right now.</p>}
        </>}
      {d && d.unread.length > 0 && <p className="muted small fil-none">Not read this time: {d.unread.join(", ")} (asked again in 10 minutes).</p>}
    </section>
  );
}
