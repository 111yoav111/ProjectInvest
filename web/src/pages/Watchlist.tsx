import { Info } from "../components/Info";
import { useEffect, useState } from "react";
import { api, type WatchItem } from "../api";
import { TickerInput } from "../components/Modals";
import { phoneUi } from "../device";
import { pct, price, tone } from "../format";

export function Watchlist({ tick, onOpenStock }: { tick: number; onOpenStock?: (t: string) => void }) {
  const [items, setItems] = useState<WatchItem[] | null>(null);
  const [t, setT] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.watchlist().then(setItems).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [tick]);

  /** Add by symbol; if what was typed is a company name ("tesla"), use the top search match. */
  async function add(typed = t) {
    const q = typed.trim();
    if (!q || busy) return;
    setErr(null);
    setBusy(true);
    try {
      try {
        await api.watch(q);
      } catch (first) {
        const hit = (await api.lookup(q).catch(() => []))[0];
        if (!hit || hit.ticker === q.toUpperCase()) throw first;
        await api.watch(hit.ticker);
      }
      setT("");
      await load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="card">
      <div className="card-head"><div><h2>Watchlist <Info>Stocks you follow but don’t own. Pick a result to add it.</Info></h2></div></div>
      {err && <div className="err" role="alert">{err}</div>}
      <form className="row" style={{ marginBottom: 16, alignItems: "flex-start" }} onSubmit={(e) => { e.preventDefault(); add(); }}>
        <TickerInput value={t} onChange={setT} onPick={(sym) => add(sym)} />
        <button className="btn primary" style={{ flex: "none" }} disabled={busy || !t.trim()}>{busy ? "Adding…" : "Add"}</button>
      </form>
      {!items ? <div className="skeleton" style={{ height: 120 }} /> : items.length === 0 ? <p className="muted">Nothing here yet. Search a company above, or open any stock and tap ☆ Watch.</p> : phoneUi() ? (
        <div className="hold-list">
          {items.map((w) => (
            <div className="watch-row" key={w.ticker}>
              <button className="hold-item" onClick={() => onOpenStock?.(w.ticker)} aria-label={`Open ${w.ticker}`}>
                <div className="tk">{w.ticker}</div>
                <div className="r">{w.quote ? price(w.quote.price, w.quote.currency) : "—"}</div>
                <div className="sub">{w.name ?? ""}</div>
                <div className={`r small ${tone(w.quote?.change_pct)}`}>{pct(w.quote?.change_pct)}</div>
              </button>
              <button className="btn sm ghost" onClick={() => api.unwatch(w.ticker).then(load)} aria-label={`Remove ${w.ticker}`}>✕</button>
            </div>
          ))}
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th scope="col">Ticker</th><th scope="col">Price</th><th scope="col">Today</th><th scope="col">Added</th><th scope="col"><span className="visually-hidden">Remove</span></th></tr></thead>
            <tbody>
              {items.map((w) => (
                <tr key={w.ticker} className="click" onClick={() => onOpenStock?.(w.ticker)}>
                  <td><div className="tk">{onOpenStock ? <button type="button" className="cell-link" aria-label={`Open ${w.ticker}`}>{w.ticker}</button> : w.ticker}</div><div className="tk-name">{w.name}</div></td>
                  <td>{w.quote ? price(w.quote.price, w.quote.currency) : "—"}</td>
                  <td className={tone(w.quote?.change_pct)}>{pct(w.quote?.change_pct)}</td>
                  <td className="muted small">{w.added_at.slice(0, 10)}</td>
                  <td><button type="button" className="btn sm ghost danger" onClick={(e) => { e.stopPropagation(); api.unwatch(w.ticker).then(load); }} aria-label={`Remove ${w.ticker}`}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
