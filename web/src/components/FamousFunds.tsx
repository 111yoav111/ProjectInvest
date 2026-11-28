// "Famous funds holding this" on a stock page: which of the famous investors' funds held the stock at their latest Form 13F,
// and how the position changed in that quarter. Matched by CUSIP only (the server or the phone's reader decides when the
// company can be told apart; when it cannot, or no fund holds it, or no SEC contact is set, nothing is shown).
import { useEffect, useMemo, useState } from "react";
import { api, getBackend, type FamousFunds as Answer, type FamousHolder } from "../api";
import { FAMOUS_INVESTORS, famousByCik, filerMatches, shortFund } from "../famousInvestors";
import { shortDay } from "../format";

const CIKS = FAMOUS_INVESTORS.map((f) => f.cik);
const SHOW = 5;
const moved = (h: FamousHolder) => h.split ? `split ${h.split}` : h.change === "new" ? "new"
  : (h.change === "added" || h.change === "reduced") && h.change_pct != null ? `${h.change_pct > 0 ? "+" : "−"}${Math.abs(h.change_pct)}%` : "";

export function FamousFunds({ ticker }: { ticker: string }) {
  const [d, setD] = useState<Answer | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (!getBackend().famousFunds) return;
    let alive = true, timer = 0;
    const until = Date.now() + 180_000;                    // the cold scan takes about a minute; never a poll forever
    setD(null); setAll(false);
    const tick = () => api.famousFunds!(ticker, CIKS).then((r) => {
      if (!alive) return;
      setD(r);
      if (r.partial && Date.now() < until) timer = window.setTimeout(tick, 3000);
    }).catch(() => undefined);                             // a side note: an error shows nothing
    tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [ticker]);
  // the famous list names a filer number: the SEC's own name for it must match, or that fund is left out
  // and a fund that stopped filing (Burry's last 13F is Sep 2025) is not "holding" it now: the latest quarter or the one before only
  const list = useMemo(() => {
    const newest = (d?.holders ?? []).map((h) => h.period).sort().pop() ?? "";
    const floor = newest ? new Date(Date.parse(`${newest}T00:00:00Z`) - 100 * 86_400_000).toISOString().slice(0, 10) : "";
    return (d?.holders ?? []).flatMap((h) => {
      const f = famousByCik(h.cik);
      return f && filerMatches(f, h.name) && h.period >= floor ? [{ h, f }] : [];
    });
  }, [d]);
  if (!d || d.needs_contact || !list.length) return null;
  const shown = all ? list : list.slice(0, SHOW), period = list.map((x) => x.h.period).sort().pop();
  return (
    <p className="famous-funds small">
      <span className="muted">Famous funds holding this: </span>
      {shown.map(({ h, f }, i) => {
        const m = moved(h);
        return <span key={h.cik}>{i ? ", " : ""}<a href={`#/insiders/investor/${h.cik}`} title={`${f.person} · ${f.fund} · 13F of ${shortDay(h.period, true)}`}>{shortFund(f)}</a>
          {m && <span className={h.change === "reduced" ? "down" : h.split ? "muted" : "up"}> ({m})</span>}</span>;
      })}
      {list.length > shown.length && <> <button className="more" onClick={() => setAll(true)}>+{list.length - shown.length} more</button></>}
      <span className="muted"> · 13F, {shortDay(period, true)}{d.partial ? ` · checking ${d.progress.done} of ${d.progress.total}` : ""}</span>
    </p>
  );
}
