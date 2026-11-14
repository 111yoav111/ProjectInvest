import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api, type Holding, type LookupHit, type Snapshot, type Trade } from "../api";
import { money, shares } from "../format";
import { parseNumber } from "../importer";

export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  // Rendered at the end of <body>: the page's entrance animation creates its own layer, which kept
  // the quick-ask panel drawn above dialogs. From here the dialog covers everything.
  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <h3>{title}</h3>
        {children}
      </div>
    </div>,
    document.body,
  );
}

const looksLikeSymbol = (v: string) => /^[A-Za-z0-9.\-=^]{1,15}$/.test(v.trim());

/** Symbol box with live search. Arrow keys move, Enter (or a click) picks; `onPick`
 *  fires with the chosen symbol so callers can act at once (e.g. add to the watchlist). */
export function TickerInput({ value, onChange, autoFocus, onPick }: {
  value: string; onChange: (v: string) => void; autoFocus?: boolean; onPick?: (ticker: string) => void;
}) {
  const [hits, setHits] = useState<LookupHit[]>([]);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "searching" | "done" | "error">("idle");
  const [err, setErr] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const timer = useRef<number>(0);
  const seq = useRef(0);
  const enterPending = useRef(false);      // Enter was pressed before the results arrived: pick when they do
  useEffect(() => {
    window.clearTimeout(timer.current);
    const q = value.trim();
    if (!open || q.length < 1) { setHits([]); setState("idle"); enterPending.current = false; return; }
    setState("searching");
    timer.current = window.setTimeout(() => {
      const my = ++seq.current;
      api.lookup(q)
        .then((h) => {
          if (my !== seq.current) return;
          setHits(h); setState("done"); setErr(null); setActive(0);
          if (enterPending.current) {
            enterPending.current = false;
            const Q = q.toUpperCase();
            const pick = h.find((x) => x.ticker === Q)?.ticker ?? h[0]?.ticker ?? (looksLikeSymbol(Q) ? Q : null);
            if (pick) choose(pick);
          }
        })
        .catch((e) => {
          if (my !== seq.current) return;
          setHits([]); setState("error"); setErr((e as Error).message);
          if (enterPending.current) { enterPending.current = false; if (looksLikeSymbol(q.toUpperCase())) choose(q.toUpperCase()); }
        });
    }, 250);
    return () => window.clearTimeout(timer.current);
  }, [value, open]);

  const typed = value.trim().toUpperCase();
  // The exact symbol first, then the other matches, then "use what I typed" as a last resort.
  const options: { ticker: string; name: string; meta: string }[] = [
    ...[...hits].sort((a, b) => Number(b.ticker === typed) - Number(a.ticker === typed))
      .map((h) => ({ ticker: h.ticker, name: h.name ?? "", meta: [h.exchange, h.kind].filter(Boolean).join(" · ") })),
    ...(looksLikeSymbol(typed) && !hits.some((h) => h.ticker === typed)
      ? [{ ticker: typed, name: "Use this symbol as typed", meta: state === "searching" ? "searching…" : "" }] : []),
  ];
  const choose = (t: string) => { onChange(t); setOpen(false); onPick?.(t); };
  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Enter" && onPick && value.trim() && (!open || (!options.length && state === "searching"))) {
      e.preventDefault(); setOpen(true); enterPending.current = true; return;      // typed fast, list not up yet
    }
    if (!open || !options.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => (a + 1) % options.length); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (a - 1 + options.length) % options.length); }
    else if (e.key === "Escape") { e.stopPropagation(); setOpen(false); }
    else if (e.key === "Enter" && state === "searching" && onPick) { e.preventDefault(); enterPending.current = true; }
    else if (e.key === "Enter" && state !== "searching") {
      const o = options[Math.min(active, options.length - 1)];
      // Enter on a company name picks the top match instead of submitting the name.
      if (o.ticker !== typed || onPick) { e.preventDefault(); choose(o.ticker); }
    }
  }

  return (
    <div className="ticker-input">
      <input value={value} autoFocus={autoFocus} autoCapitalize="characters" autoCorrect="off" spellCheck={false} role="combobox"
             aria-expanded={open && options.length > 0} aria-autocomplete="list"
             placeholder="Company name or symbol: apple, AAPL, TEVA.TA, BTC-USD"
             onChange={(e) => { onChange(e.target.value); setOpen(true); }} onFocus={() => value && setOpen(true)} onKeyDown={onKey}
             onBlur={() => setTimeout(() => setOpen(false), 200)} />
      {open && typed && (
        <div className="suggest" role="listbox">
          {options.map((o, i) => (
            // Act on pointer down, before the input loses focus and the list closes (mouse and touch).
            <button key={o.ticker} type="button" role="option" aria-selected={i === active} className={i === active ? "on" : ""}
                    onPointerDown={(e) => { e.preventDefault(); choose(o.ticker); }} onMouseEnter={() => setActive(i)}>
              <b>{o.ticker}</b><span>{o.name}</span><small>{o.meta}</small>
            </button>
          ))}
          {state === "searching" && !options.length && <div className="suggest-msg">Searching…</div>}
          {state === "done" && !options.length && <div className="suggest-msg">No matches. Try the company name or the exact symbol.</div>}
          {state === "error" && <div className="suggest-msg">Search unavailable: {err} You can still type the exact symbol.</div>}
        </div>
      )}
    </div>
  );
}

type Mode = "shares" | "amount" | "trade";

export function HoldingModal({ base, edit, onClose, onSaved }: {
  base: string; edit?: Holding; onClose: () => void; onSaved: () => void;
}) {
  const [mode, setMode] = useState<Mode>("shares");
  const [ticker, setTicker] = useState(edit?.ticker ?? "");
  const [shares, setShares] = useState(edit ? String(+edit.shares.toFixed(6)) : "");
  const [cost, setCost] = useState(edit?.avg_cost != null ? String(+edit.avg_cost.toFixed(4)) : "");
  const [amount, setAmount] = useState("");
  const [basis, setBasis] = useState("");
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [price, setPrice] = useState("");
  const [fee, setFee] = useState("");
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Typed numbers: "150,25" (decimal comma) and "1,500.5" both work; anything else is a readable error, not NaN.
  const n = (s: string) => {
    if (s.trim() === "") return undefined;
    const v = parseNumber(s);
    if (!isFinite(v)) throw new Error(`"${s.trim()}" is not a number.`);
    return v;
  };

  async function save() {
    setErr(null);
    if (!ticker.trim()) return setErr("Enter a ticker.");
    setBusy(true);
    try {
      if (mode === "shares") {
        await api.setHolding({ mode, ticker, shares: n(shares), avg_cost: n(cost), date: date || undefined });
      } else if (mode === "amount") {
        await api.setHolding({ mode, ticker, amount: n(amount), currency: base, cost_basis: n(basis), date: date || undefined });
      } else {
        await api.addTrade({ ticker, side, shares: n(shares), price: n(price), fee: n(fee) ?? 0, date: date || undefined });
      }
      onSaved();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={edit ? `Edit ${edit.ticker}` : "Add holding"} onClose={onClose}>
      <div className="seg" style={{ marginBottom: 16 }}>
        <button className={mode === "shares" ? "on" : ""} onClick={() => setMode("shares")}>Shares</button>
        <button className={mode === "amount" ? "on" : ""} onClick={() => setMode("amount")}>Money amount</button>
        <button className={mode === "trade" ? "on" : ""} onClick={() => setMode("trade")}>Log a trade</button>
      </div>
      {err && <div className="err">{err}</div>}
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="field">
          <label>Ticker</label>
          {edit ? <input value={ticker} disabled /> : <TickerInput value={ticker} onChange={setTicker} autoFocus />}
        </div>

        {mode === "shares" && (
          <>
            <div className="row">
              <div className="field"><label>Shares</label><input inputMode="decimal" value={shares} onChange={(e) => setShares(e.target.value)} /></div>
              <div className="field"><label>Avg buy price (optional)</label><input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="in the stock's currency" /></div>
            </div>
            <p className="hint small muted">Sets your position to exactly this. Without a buy price, profit/loss shows “—”.</p>
          </>
        )}
        {mode === "amount" && (
          <>
            <div className="row">
              <div className="field"><label>Current value ({base})</label><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 5000" /></div>
              <div className="field"><label>Total paid ({base}, optional)</label><input inputMode="decimal" value={basis} onChange={(e) => setBasis(e.target.value)} /></div>
            </div>
            <p className="hint small muted">“I have {base} 5,000 in this stock.” Converted to shares at today’s price.</p>
          </>
        )}
        {mode === "trade" && (
          <>
            <div className="row">
              <div className="field"><label>Side</label>
                <select value={side} onChange={(e) => setSide(e.target.value as "buy" | "sell")}><option value="buy">Buy</option><option value="sell">Sell</option></select>
              </div>
              <div className="field"><label>Shares</label><input inputMode="decimal" value={shares} onChange={(e) => setShares(e.target.value)} /></div>
            </div>
            <div className="row">
              <div className="field"><label>Price per share</label><input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></div>
              <div className="field"><label>Fee</label><input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} placeholder="0" /></div>
            </div>
            <p className="hint small muted">Adds to your trade history (average-cost method). Switching a holding to Shares/Money mode replaces its trades.</p>
          </>
        )}
        <div className="field"><label>Date (optional, default today)</label><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="modal-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function CashModal({ snap, onClose, onSaved }: { snap: Snapshot; onClose: () => void; onSaved: () => void }) {
  const [rows, setRows] = useState(snap.cash.length ? snap.cash.map((c) => ({ currency: c.currency, amount: String(c.amount) }))
                                                     : [{ currency: snap.base_currency, amount: "" }]);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try {
      const amounts = rows.map((r) => (r.amount.trim() ? parseNumber(r.amount) : 0));
      const bad = rows.find((r, i) => r.currency.trim() && !isFinite(amounts[i]));
      if (bad) return setErr(`"${bad.amount.trim()}" is not a number.`);
      const keep = new Set(rows.map((r) => r.currency.toUpperCase()));
      for (const c of snap.cash) if (!keep.has(c.currency)) await api.setCash(c.currency, 0);
      for (const [i, r] of rows.entries()) if (r.currency.trim()) await api.setCash(r.currency.trim(), amounts[i]);
      onSaved();
      onClose();
    } catch (e) { setErr((e as Error).message); }
  }
  return (
    <Modal title="Cash" onClose={onClose}>
      {err && <div className="err">{err}</div>}
      {rows.map((r, i) => (
        <div className="row" key={i}>
          <div className="field" style={{ flex: "0 0 110px" }}><label>Currency</label>
            <input value={r.currency} maxLength={3} onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, currency: e.target.value.toUpperCase() } : x))} /></div>
          <div className="field"><label>Amount</label>
            <input inputMode="decimal" value={r.amount} onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} /></div>
          <button className="btn ghost danger" style={{ flex: "none", alignSelf: "center", marginTop: 8 }} onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className="btn sm" onClick={() => setRows([...rows, { currency: "", amount: "" }])}>+ Currency</button>
      <div className="modal-foot">
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" onClick={save}>Save</button>
      </div>
    </Modal>
  );
}

export function TradesModal({ holding, onClose, onChanged }: { holding: Holding; onClose: () => void; onChanged: () => void }) {
  const [trades, setTrades] = useState<Trade[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.trades(holding.ticker).then(setTrades).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function del(id: number) {
    try { await api.deleteTrade(id); await load(); onChanged(); } catch (e) { setErr((e as Error).message); }
  }
  return (
    <Modal title={`${holding.ticker} · trades`} onClose={onClose}>
      {err && <div className="err">{err}</div>}
      {!trades ? <p className="muted">Loading…</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Side</th><th>Shares</th><th>Price</th><th>Source</th><th /></tr></thead>
            <tbody>
              {trades.map((t) => (
                <tr key={t.id}>
                  <td>{t.date}</td><td>{t.side}</td>
                  <td>{shares(t.shares)}{t.split_factor && t.split_factor !== 1
                    ? <div className="muted small" title="A stock split happened after this entry. Prices today are in post-split shares, so totals count it this way. The money paid is unchanged.">= {shares(t.shares * t.split_factor)} after the split</div> : null}</td>
                  <td>{t.cost_known ? money(t.price, holding.currency) : "—"}</td>
                  <td className="muted small">{t.source}</td>
                  <td><button className="btn sm ghost danger" onClick={() => del(t.id)}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
