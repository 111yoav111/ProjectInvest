import { Info } from "../components/Info";
import { useEffect, useRef, useState } from "react";
import { api, getBackend, type PriceAlert, type WatchItem } from "../api";
import { LevelsForm, LevelsText } from "../components/PriceLevels";
import { TickerInput } from "../components/Modals";
import { Tick } from "../components/Tick";
import { phoneUi } from "../device";
import * as offline from "../offline";
import { pct, price, shortDay, sqlDay, tone } from "../format";

export function Watchlist({ tick, poll = 0, onOpenStock }: { tick: number; poll?: number; onOpenStock?: (t: string) => void }) {
  const [items, setItems] = useState<WatchItem[] | null>(null);
  const [t, setT] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [alerts, setAlerts] = useState<Record<string, PriceAlert>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const canEdit = !!getBackend().setPriceAlert;
  // only the newest list request may show its answer: a price poll that answers late must not drop a stock just added
  const seq = useRef(0);
  const saved = (t: string) => (a: PriceAlert | null, note?: string | null) => {
    setAlerts((m) => { const n = { ...m }; if (a) n[t] = a; else delete n[t]; return n; });
    if (note !== undefined) setItems((l) => l?.map((w) => (w.ticker === t ? { ...w, note } : w)) ?? l);
  };
  const extra = (w: WatchItem) => (<>
    {w.note && <div className="watch-note muted">{w.note}</div>}
    <LevelsText a={alerts[w.ticker]} now={w.quote?.price} currency={w.quote?.currency ?? "USD"} />
  </>);
  const form = (w: WatchItem) => (
    <LevelsForm ticker={w.ticker} a={alerts[w.ticker]} currency={w.quote?.currency ?? "USD"} note={w.note ?? ""} onSaved={saved(w.ticker)} onClose={() => setEditing(null)} />);
  const editBtn = (w: WatchItem) => canEdit && (
    <button type="button" className="btn sm ghost" aria-expanded={editing === w.ticker} onClick={(e) => { e.stopPropagation(); setEditing(editing === w.ticker ? null : w.ticker); }}
            aria-label={`Note and price alert for ${w.ticker}`} title="Note and price alert">✎</button>);
  const [cachedAt, setCachedAt] = useState<number | null>(null);   // phone, offline: the saved list from then
  const loadAlerts = () => api.priceAlerts!().then((l) => setAlerts(Object.fromEntries(l.map((a) => [a.ticker, a])))).catch(() => undefined);
  const load = () => { loadAlerts(); const n = ++seq.current; return api.watchlist().then(async (w) => {
    if (n !== seq.current) return;
    if (phoneUi()) {
      const sameList = (c: WatchItem[]) => c.map((x) => x.ticker).join() === w.map((x) => x.ticker).join();
      const c = w.length && w.every((x) => !x.quote) ? await offline.loadWatch() : null;
      if (c && sameList(c.data)) { setItems(c.data); setCachedAt(c.at); return; }
      offline.saveWatch(w).catch(() => undefined);
    }
    setItems(w);
    setCachedAt(null);
  }).catch(async (e) => {
    const c = phoneUi() && offline.isNetworkError(e) ? await offline.loadWatch() : null;
    if (n !== seq.current) return;
    if (c) { setItems(c.data); setCachedAt(c.at); } else setErr(e.message);
  }); };
  const fetchList = () => { const n = ++seq.current; return api.watchlist().then((l) => { if (n === seq.current) setItems(l); }); };
  useEffect(() => { load(); }, [tick]);
  // the app's price poll (every refresh interval, only while it is on screen): the prices here stay live too
  useEffect(() => { if (poll && !document.hidden) fetchList().catch(() => undefined); }, [poll]);

  // ✕ hides the stock at once and offers Undo for 5 s; the removal is saved when that time is up (or on leaving
  // the page, or on the next ✕). Undo simply cancels it, so the stock keeps its place and its "added" date.
  const [gone, setGone] = useState<string[]>([]);
  const [undoable, setUndoable] = useState<string | null>(null);
  const pending = useRef<{ t: string; timer: number } | null>(null);
  const commit = async () => {
    const p = pending.current;
    if (!p) return;
    window.clearTimeout(p.timer);
    pending.current = null;
    await api.unwatch(p.t).then(load).catch((e) => { setGone((g) => g.filter((x) => x !== p.t)); setErr((e as Error).message); });
  };
  const arm = (t: string) => {
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = { t, timer: window.setTimeout(() => { commit(); setUndoable(null); }, 5000) };
  };
  const remove = (t: string) => {
    commit();
    setGone((g) => [...g, t]);
    setUndoable(t);
    arm(t);
  };
  const undo = () => {
    const p = pending.current;
    if (!p) return;
    window.clearTimeout(p.timer);
    pending.current = null;
    setGone((g) => g.filter((x) => x !== p.t));
    setUndoable(null);
  };
  useEffect(() => () => { commit(); }, []);        // leaving the page saves a pending removal
  const shown = items?.filter((w) => !gone.includes(w.ticker)) ?? null;

  /** Add by symbol; if what was typed is a company name ("tesla"), use the top search match. */
  async function add(typed = t) {
    const q = typed.trim();
    if (!q || busy) return;
    setErr(null);
    setBusy(true);
    await commit();              // a removal still waiting for Undo is saved first (the stock may be added back now)
    setUndoable(null);
    try {
      try {
        await api.watch(q);
      } catch (first) {
        const hit = (await api.lookup(q).catch(() => []))[0];
        if (!hit || hit.ticker === q.toUpperCase()) throw first;
        await api.watch(hit.ticker);
      }
      setT("");
      setGone([]);
      await load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="card">
      <div className="card-head"><div><h2>Watchlist <Info>Stocks you follow but don’t own. Pick a result to add it.</Info></h2></div></div>
      {cachedAt != null && <div className="offline-bar" role="status"><span className="dot-live stale" />{offline.asOfText(cachedAt, navigator.onLine)}</div>}
      {err && <div className="err" role="alert">{err}</div>}
      <form className="row" style={{ marginBottom: 16, alignItems: "flex-start" }} onSubmit={(e) => { e.preventDefault(); add(); }}>
        <TickerInput value={t} onChange={setT} onPick={(sym) => add(sym)} />
        <button className="btn primary" style={{ flex: "none" }} disabled={busy || !t.trim()}>{busy ? "Adding…" : "Add"}</button>
      </form>
      {!shown ? <div className="skeleton" style={{ height: 120 }} /> : shown.length === 0 ? <p className="muted">Nothing here yet. Search a company above, or open any stock and tap ☆ Watch.</p> : phoneUi() ? (
        <div className="hold-list">
          {shown.map((w) => (
            <div key={w.ticker}>
              <div className="watch-row">
                <button className="hold-item" onClick={() => onOpenStock?.(w.ticker)} aria-label={`Open ${w.ticker}`}>
                  <div className="tk">{w.ticker}</div>
                  <div className="r"><Tick value={w.quote?.price}>{w.quote ? price(w.quote.price, w.quote.currency) : "—"}</Tick></div>
                  <div className="sub">{w.name ?? ""}{extra(w)}</div>
                  <div className={`r small ${tone(w.quote?.change_pct)}`}>{pct(w.quote?.change_pct)}</div>
                </button>
                {editBtn(w)}
                <button className="btn sm ghost" onClick={() => remove(w.ticker)} aria-label={`Remove ${w.ticker}`}>✕</button>
              </div>
              {editing === w.ticker && form(w)}
            </div>
          ))}
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th scope="col">Ticker</th><th scope="col">Price</th><th scope="col">Today</th><th scope="col">Added</th><th scope="col"><span className="visually-hidden">Remove</span></th></tr></thead>
            <tbody>
              {shown.map((w) => [
                <tr key={w.ticker} className="click" onClick={() => onOpenStock?.(w.ticker)}>
                  <td><div className="tk">{onOpenStock ? <button type="button" className="cell-link" aria-label={`Open ${w.ticker}`}>{w.ticker}</button> : w.ticker}</div><div className="tk-name">{w.name}</div>{extra(w)}</td>
                  <td><Tick value={w.quote?.price}>{w.quote ? price(w.quote.price, w.quote.currency) : "—"}</Tick></td>
                  <td className={tone(w.quote?.change_pct)}>{pct(w.quote?.change_pct)}</td>
                  <td className="muted small">{shortDay(sqlDay(w.added_at), true) || w.added_at.slice(0, 10)}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{editBtn(w)}<button type="button" className="btn sm ghost danger" onClick={(e) => { e.stopPropagation(); remove(w.ticker); }} aria-label={`Remove ${w.ticker}`}>✕</button></td>
                </tr>,
                editing === w.ticker && <tr key={`${w.ticker}-edit`}><td colSpan={5}>{form(w)}</td></tr>,
              ])}
            </tbody>
          </table>
        </div>
      )}
      {undoable && <UndoToast key={undoable} text={`Removed ${undoable}`} onUndo={undo} onPause={(p) => (p ? pending.current && window.clearTimeout(pending.current.timer) : arm(undoable))} />}
    </div>
  );
}

/** "Removed NVDA · Undo": a native popover="manual" toast (stays until its time is up; no light-dismiss). The time is
 *  paused while focus is inside it, so a keyboard user can reach Undo. */
function UndoToast({ text, onUndo, onPause }: { text: string; onUndo: () => void; onPause: (paused: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    try { if (el && "showPopover" in el && !el.matches(":popover-open")) el.showPopover(); } catch { /* shown in place without the popover API */ }
  }, []);
  return (
    <div ref={ref} popover="manual" className="undo-toast" role="status"
         onFocus={() => onPause(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onPause(false); }}>
      <span>{text}</span>
      <button type="button" className="btn sm ghost" onClick={onUndo}>Undo</button>
    </div>
  );
}
