// The portfolio page's risk card: what the portfolio leans on, what moves as one, and how far today's mix fell in
// the last year. A few short lines; the math is in local/risk.ts (shared by the PC and the phone).
import { useEffect, useMemo, useState } from "react";
import { api, type History, type Snapshot } from "../api";
import { pct, shortDay, tone } from "../format";
import { riskOf, TOGETHER } from "../local/risk";
import { Hint } from "./Hint";

let cached: { at: number; key: string; h: History } | null = null;      // one year of history: kept for 10 minutes

export function RiskCard({ snap, onOpenStock }: { snap: Snapshot; onOpenStock: (t: string) => void }) {
  const key = snap.holdings.map((h) => `${h.ticker}:${h.shares}`).sort().join(",");
  const [hist, setHist] = useState<History | null>(cached?.key === key ? cached.h : null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // other holdings than the data on screen: their own (cached, else none until it loads), never the old ones
    setHist(cached?.key === key ? cached.h : null); setFailed(false);
    if (cached?.key === key && Date.now() - cached.at < 600_000) return;
    let alive = true;
    api.history("1Y", "current")
      .then((h) => { cached = { at: Date.now(), key, h }; if (alive) setHist(h); })
      .catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, [key]);
  const r = useMemo(() => riskOf(snap, hist), [snap, hist]);     // pairwise correlations: not on every hover above
  if (snap.holdings.length < 2) return null;
  const loading = !hist && !failed;
  const tk = (t: string) => <button type="button" className="risk-tk" onClick={() => onOpenStock(t)}>{t}</button>;
  return (
    <section className="risk card" aria-label="Risk">
      <h2 className="risk-h">Risk <Hint label="About the risk card">
        Shares of your whole portfolio (cash included). "Move together": holdings whose daily moves over the last year
        were correlated at {TOGETHER} or more, so they tend to rise and fall as one. "Worst drop": today's holdings,
        valued back over the last year, from a high to the lowest point after it. Past moves, not a forecast.
      </Hint></h2>
      <dl className="risk-rows">
        {r.top && <div><dt>Largest</dt><dd>{tk(r.top.ticker)} <b>{pct(r.top.weight, false, 0)}</b>
          {r.top3 != null && <span className="muted"> · top 3 {pct(r.top3, false, 0)}</span>}</dd></div>}
        {r.sector && <div><dt>Sector</dt><dd>{r.sector.name} <b>{pct(r.sector.weight, false, 0)}</b></dd></div>}
        {r.country && <div><dt>Country</dt><dd>{r.country.name} <b>{pct(r.country.weight, false, 0)}</b></dd></div>}
        <div><dt>Move together</dt><dd>{loading ? <span className="skeleton risk-sk" />
          : r.pairs.length ? r.pairs.map((p) => (
            <span key={`${p.a}${p.b}`} className="risk-pair" title={`Correlation of daily moves: ${p.corr.toFixed(2)}`}>
              {tk(p.a)}<span aria-hidden>↔</span>{tk(p.b)}</span>))
          : <span className="muted">{failed || r.days < 60 ? "Not enough history" : "No close pairs"}</span>}</dd></div>
        <div><dt>Worst drop <span className="muted small">1 yr</span></dt><dd>{loading ? <span className="skeleton risk-sk" />
          : r.drop ? <><b className={tone(r.drop.pct)}>{pct(r.drop.pct, true, 0)}</b>
              <span className="muted"> {shortDay(r.drop.from)} → {shortDay(r.drop.to)}</span></>
          : <span className="muted">{failed || r.days < 60 ? "Not enough history" : "None"}</span>}</dd></div>
      </dl>
    </section>
  );
}
