import { useEffect, useState } from "react";
import { api, type WatchItem } from "../api";
import { TickerInput } from "../components/Modals";
import { pct, price, tone } from "../format";

export function Watchlist({ tick, onOpenStock }: { tick: number; onOpenStock?: (t: string) => void }) {
  const [items, setItems] = useState<WatchItem[] | null>(null);
  const [t, setT] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.watchlist().then(setItems).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [tick]);

  async function add() {
    if (!t.trim()) return;
    setErr(null);
    try { await api.watch(t.trim()); setT(""); load(); } catch (e) { setErr((e as Error).message); }
  }

  return (
    <div className="card">
      <div className="card-head"><div><h2>Watchlist</h2><p className="sub" style={{ margin: 0 }}>Stocks you follow but don’t own. The advisor scans these too.</p></div></div>
      {err && <div className="err">{err}</div>}
      <form className="row" style={{ marginBottom: 16, alignItems: "flex-start" }} onSubmit={(e) => { e.preventDefault(); add(); }}>
        <TickerInput value={t} onChange={setT} />
        <button className="btn primary" style={{ flex: "none" }}>Add</button>
      </form>
      {!items ? <p className="muted">Loading…</p> : items.length === 0 ? <p className="muted">Nothing here yet.</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Ticker</th><th>Price</th><th>Today</th><th>Added</th><th /></tr></thead>
            <tbody>
              {items.map((w) => (
                <tr key={w.ticker} className="click" onClick={() => onOpenStock?.(w.ticker)}>
                  <td><div className="tk">{w.ticker}</div><div className="tk-name">{w.name}</div></td>
                  <td>{w.quote ? price(w.quote.price, w.quote.currency) : "—"}</td>
                  <td className={tone(w.quote?.change_pct)}>{pct(w.quote?.change_pct)}</td>
                  <td className="muted small">{w.added_at.slice(0, 10)}</td>
                  <td><button className="btn sm ghost danger" onClick={(e) => { e.stopPropagation(); api.unwatch(w.ticker).then(load); }}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
