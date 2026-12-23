import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api, type Holding, type LookupHit, type Snapshot, type Trade } from "../api";
import { localDay, paidPrice, shares } from "../format";
import { parseNumber } from "../importer";
import { priceCheck } from "../priceCheck";

/** A native modal <dialog> opened with showModal(): the browser makes the page inert, keeps focus inside, closes it
 *  on Esc / the back gesture and puts focus back on the button that opened it. Its full-screen box is the dimmed
 *  overlay, so a press on it (outside the card) closes, as before. `onClose` decides: a no-op keeps it open. */
export function ModalShell({ label, labelledBy, className = "", onClose, children }: {
  label?: string; labelledBy?: string; className?: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // The content mounts once the dialog is open: a field's autoFocus cannot focus inside a closed <dialog>, and
  // showModal() would otherwise move focus to the first button. Both renders happen before the first paint.
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    const d = ref.current;
    if (!d) return;
    // Esc / back: let the owner decide (it unmounts us, or keeps the dialog open while busy).
    const cancel = (e: Event) => { e.preventDefault(); closeRef.current(); };
    // A repeated Esc can close it without a cancel the page may stop: hand that to the owner too, and
    // open it again if the owner keeps it (e.g. an import still running).
    const closed = () => { if (d.open) return; closeRef.current(); window.setTimeout(() => { if (d.isConnected && !d.open) show(); }, 0); };
    const show = () => {
      const had = document.activeElement;      // a field React focused (autoFocus) before the dialog opened
      if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", "");
      if (had instanceof HTMLElement && had !== d && d.contains(had)) had.focus();
    };
    d.addEventListener("cancel", cancel);
    d.addEventListener("close", closed);
    show();
    setShown(true);
    return () => {
      d.removeEventListener("cancel", cancel);
      d.removeEventListener("close", closed);
      if (d.open && typeof d.close === "function") d.close();   // still in the page here: focus goes back to the opener
    };
  }, []);
  // Rendered at the end of <body> (as before); showModal() also puts it in the top layer, above everything.
  return createPortal(
    <dialog ref={ref} className="overlay" aria-label={labelledBy ? undefined : label} aria-labelledby={labelledBy}
            onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {shown && <div className={`modal ${className}`}>{children}</div>}
    </dialog>,
    document.body,
  );
}

export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const id = useId();
  return (
    <ModalShell labelledBy={id} className={wide ? "wide" : ""} onClose={onClose}>
      <h1 id={id} className="modal-title">{title}</h1>
      {children}
    </ModalShell>
  );
}

const looksLikeSymbol = (v: string) => /^[A-Za-z0-9.\-=^]{1,15}$/.test(v.trim());

/** Symbol box with live search. Arrow keys move, Enter (or a click) picks; `onPick`
 *  fires with the chosen symbol so callers can act at once (e.g. add to the watchlist). */
export function TickerInput({ value, onChange, autoFocus, onPick, id }: {
  value: string; onChange: (v: string) => void; autoFocus?: boolean; onPick?: (ticker: string) => void;
  id?: string;      // the id a visible <label htmlFor> points at; without one the box names itself
}) {
  const listId = useId();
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
    // Esc closes the list only: preventDefault keeps it from also closing a dialog around the box.
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    else if (e.key === "Enter" && state === "searching" && onPick) { e.preventDefault(); enterPending.current = true; }
    else if (e.key === "Enter" && state !== "searching") {
      const o = options[Math.min(active, options.length - 1)];
      // Enter on a company name picks the top match instead of submitting the name.
      if (o.ticker !== typed || onPick) { e.preventDefault(); choose(o.ticker); }
    }
  }

  return (
    <div className="ticker-input">
      <input id={id} value={value} autoFocus={autoFocus} autoCapitalize="characters" autoCorrect="off" spellCheck={false} role="combobox"
             autoComplete="off" enterKeyHint={onPick ? "go" : "next"} aria-label={id ? undefined : "Company name or symbol"}
             aria-expanded={open && options.length > 0} aria-autocomplete="list" aria-controls={listId}
             aria-activedescendant={open && typed && options.length ? `${listId}-${Math.min(active, options.length - 1)}` : undefined}
             placeholder="Company name or symbol: apple, AAPL, VOD.L, BTC-USD"
             onChange={(e) => { onChange(e.target.value); setOpen(true); }} onFocus={() => value && setOpen(true)} onKeyDown={onKey}
             onBlur={() => setTimeout(() => setOpen(false), 200)} />
      {open && typed && (
        <div className="suggest" role="listbox" id={listId} aria-label="Matches">
          {options.map((o, i) => (
            // Act on pointer down, before the input loses focus and the list closes (mouse and touch).
            <button key={o.ticker} id={`${listId}-${i}`} type="button" role="option" tabIndex={-1} aria-selected={i === active} className={i === active ? "on" : ""}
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
  // Editing keeps the day it was bought: an empty date means today, and would drop the holding's history. A trade is new: today.
  const [heldSince, setHeldSince] = useState(edit?.first_date ?? "");
  const [tradeDate, setTradeDate] = useState("");
  const [date, setDate] = mode === "trade" ? [tradeDate, setTradeDate] : [heldSince, setHeldSince];
  const was = useRef({ shares, cost, since: heldSince });      // as the window opened
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [totalPaid, setTotalPaid] = useState(false);       // Log a trade: the price box holds what all the shares cost
  const [live, setLive] = useState<{ t: string; price: number; currency: string } | null>(null);
  const f = useId();      // ids that tie each visible label to its box

  // The stock's price now, to check a typed buy price against (a total typed as the price of one share, agorot/pence).
  const tk = ticker.trim().toUpperCase();
  useEffect(() => {
    if (!tk || mode === "amount") return;
    let alive = true;
    const h = window.setTimeout(() => {
      (api.livePrices?.([tk]) ?? Promise.resolve({} as Record<string, { price: number; currency: string }>))
        .then((r) => { if (alive && r[tk]) setLive({ t: tk, ...r[tk] }); }).catch(() => { /* no check, no harm */ });
    }, 500);
    return () => { alive = false; window.clearTimeout(h); };
  }, [tk, mode]);
  const liveNow = live && live.t === tk ? live : null;

  // Typed numbers: "150,25" (decimal comma) and "1,500.5" both work; anything else is a readable error, not NaN.
  const n = (s: string) => {
    if (s.trim() === "") return undefined;
    const v = parseNumber(s);
    if (!isFinite(v)) throw new Error(`"${s.trim()}" is not a number.`);
    return v;
  };
  const maybe = (s: string) => { try { return n(s); } catch { return undefined; } };
  const tradeShares = maybe(shares);
  const tradeEach = (() => { const p = maybe(price); return p == null ? undefined : totalPaid ? (tradeShares ? p / tradeShares : undefined) : p; })();
  const typed = mode === "trade" ? tradeEach : mode === "shares" ? maybe(cost) : undefined;
  const hint = mode === "amount" ? null : priceCheck(typed, mode === "trade" ? tradeShares : maybe(shares), liveNow?.price, date, tk);
  const useFix = (v: number) => { const s4 = String(+v.toFixed(4)); if (mode === "trade") { setTotalPaid(false); setPrice(s4); } else setCost(s4); };
  const unit = liveNow?.currency ? ` (${liveNow.currency})` : "";

  async function save() {
    setErr(null);
    if (!ticker.trim()) return setErr("Enter a ticker.");
    // Edit opens filled in: saving it unchanged changes nothing (it would replace every trade with one line).
    if (edit && mode === "shares" && shares === was.current.shares && cost === was.current.cost && heldSince === was.current.since) return onClose();
    setBusy(true);
    try {
      if (edit && mode !== "trade") {
        const old = (await api.trades(edit.ticker)).filter((t) => t.ticker === edit.ticker);
        if ((old.length > 1 || old.some((t) => t.source === "trade"))
            && !confirm(`This replaces your ${old.length} ${old.length === 1 ? "trade" : "trades"} in ${edit.ticker} with one line, and the profit from past sales of it is no longer counted.\n\n`
              + "Bought or sold some? Press Cancel and use “Log a trade” instead.")) return;
      }
      if (mode === "shares") {
        await api.setHolding({ mode, ticker, shares: n(shares), avg_cost: n(cost), date: date || undefined });
      } else if (mode === "amount") {
        await api.setHolding({ mode, ticker, amount: n(amount), currency: base, cost_basis: n(basis), date: date || undefined });
      } else {
        if (totalPaid && !(n(shares)! > 0)) throw new Error("Enter the shares first: the price per share is the total divided by them.");
        const px = totalPaid ? n(price)! / n(shares)! : n(price);
        await api.addTrade({ ticker, side, shares: n(shares), price: px, fee: n(fee) ?? 0, date: date || undefined, note: note.trim() || undefined });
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
        <button type="button" className={mode === "shares" ? "on" : ""} aria-pressed={mode === "shares"} onClick={() => setMode("shares")}>Shares</button>
        <button type="button" className={mode === "amount" ? "on" : ""} aria-pressed={mode === "amount"} onClick={() => setMode("amount")}>Money amount</button>
        <button type="button" className={mode === "trade" ? "on" : ""} aria-pressed={mode === "trade"} onClick={() => setMode("trade")}>Log a trade</button>
      </div>
      {err && <div className="err" role="alert">{err}</div>}
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="field">
          <label htmlFor={`${f}-tk`}>Ticker</label>
          {edit ? <input id={`${f}-tk`} value={ticker} disabled /> : <TickerInput id={`${f}-tk`} value={ticker} onChange={setTicker} autoFocus />}
        </div>

        {mode === "shares" && (
          <>
            <div className="row">
              <div className="field"><label htmlFor={`${f}-sh`}>Shares</label><input id={`${f}-sh`} inputMode="decimal" autoComplete="off" value={shares} onChange={(e) => setShares(e.target.value)} /></div>
              <div className="field"><label htmlFor={`${f}-cost`}>Avg buy price per share{unit} (optional)</label><input id={`${f}-cost`} inputMode="decimal" autoComplete="off" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="in the stock's currency" /></div>
            </div>
            <p className="hint small muted">Sets your position to exactly this. Without a buy price, profit/loss shows “—”. Bought more of a stock you already hold? Use “Log a trade”, so Today counts the new shares from what you paid.</p>
          </>
        )}
        {mode === "amount" && (
          <>
            <div className="row">
              <div className="field"><label htmlFor={`${f}-amt`}>Current value ({base})</label><input id={`${f}-amt`} inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 5000" /></div>
              <div className="field"><label htmlFor={`${f}-basis`}>Total paid ({base}, optional)</label><input id={`${f}-basis`} inputMode="decimal" autoComplete="off" value={basis} onChange={(e) => setBasis(e.target.value)} /></div>
            </div>
            <p className="hint small muted">“I have {base} 5,000 in this stock.” Converted to shares at today’s price.</p>
          </>
        )}
        {mode === "trade" && (
          <>
            <div className="row">
              <div className="field"><label htmlFor={`${f}-side`}>Side</label>
                <select id={`${f}-side`} value={side} onChange={(e) => setSide(e.target.value as "buy" | "sell")}><option value="buy">Buy</option><option value="sell">Sell</option></select>
              </div>
              <div className="field"><label htmlFor={`${f}-tsh`}>Shares</label><input id={`${f}-tsh`} inputMode="decimal" autoComplete="off" value={shares} onChange={(e) => setShares(e.target.value)} /></div>
            </div>
            <div className="row">
              <div className="field"><label htmlFor={`${f}-px`}>{totalPaid ? `Total ${side === "buy" ? "paid" : "received"}, before fee${unit}` : `Price per share${unit}`}</label>
                <input id={`${f}-px`} inputMode="decimal" autoComplete="off" value={price} onChange={(e) => setPrice(e.target.value)} />
                <div className="seg" role="group" aria-label="The price is" style={{ marginTop: 6 }}>
                  <button type="button" className={totalPaid ? "" : "on"} aria-pressed={!totalPaid} onClick={() => setTotalPaid(false)}>Per share</button>
                  <button type="button" className={totalPaid ? "on" : ""} aria-pressed={totalPaid} onClick={() => setTotalPaid(true)}>Total</button>
                </div>
                {totalPaid && tradeEach != null && <span className="small muted">= {+tradeEach.toFixed(4)} per share</span>}</div>
              <div className="field"><label htmlFor={`${f}-fee`}>Fee</label><input id={`${f}-fee`} inputMode="decimal" autoComplete="off" value={fee} onChange={(e) => setFee(e.target.value)} placeholder="0" /></div>
            </div>
            <div className="field"><label htmlFor={`${f}-note`}>{side === "buy" ? "Why I bought (optional)" : "Why I sold (optional)"}</label>
              <input id={`${f}-note`} name="note" maxLength={500} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} /></div>
            <p className="hint small muted">Adds to your trade history (average-cost method). Switching a holding to Shares/Money mode replaces its trades.</p>
          </>
        )}
        {hint && (
          <div className="note small" role="status" style={{ marginBottom: 10 }}>
            {hint.text} Today's price is {+liveNow!.price.toFixed(4)}{unit}.
            {hint.fix != null && <> <button type="button" className="btn sm" onClick={() => useFix(hint.fix!)}>Use {+hint.fix.toFixed(4)} per share</button></>}
          </div>
        )}
        <div className="field"><label htmlFor={`${f}-date`}>{mode === "trade" ? "Date" : "Bought on"} (optional, default today)</label><input id={`${f}-date`} type="date" min="1900-01-01" max={localDay()} value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="modal-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function CashModal({ snap, onClose, onSaved }: { snap: Snapshot; onClose: () => void; onSaved: () => void }) {
  const [rows, setRows] = useState(snap.cash.length ? snap.cash.map((c) => ({ currency: c.currency, amount: String(c.amount) }))
                                                     : [{ currency: snap.base_currency, amount: "" }]);
  const [err, setErr] = useState<string | null>(null);
  const f = useId();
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
      {err && <div className="err" role="alert">{err}</div>}
      {rows.map((r, i) => (
        <div className="row" key={i}>
          <div className="field" style={{ flex: "0 0 110px" }}><label htmlFor={`${f}-c${i}`}>Currency</label>
            <input id={`${f}-c${i}`} value={r.currency} maxLength={3} autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, currency: e.target.value.toUpperCase() } : x))} /></div>
          <div className="field"><label htmlFor={`${f}-a${i}`}>Amount</label>
            <input id={`${f}-a${i}`} inputMode="decimal" autoComplete="off" value={r.amount} onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} /></div>
          <button type="button" className="btn ghost danger" style={{ flex: "none", alignSelf: "center", marginTop: 8 }} onClick={() => setRows(rows.filter((_, j) => j !== i))}
                  aria-label={`Remove ${r.currency || "this currency"}`}>✕</button>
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
  async function del(t: Trade) {
    try { if (!await deleteTrade(t, holding.ticker)) return; await load(); onChanged(); } catch (e) { setErr((e as Error).message); }
  }
  return (
    <Modal title={`${holding.ticker} · trades`} onClose={onClose}>
      {err && <div className="err" role="alert">{err}</div>}
      {!trades ? <p className="muted">Loading…</p> : (
        <div className="table-wrap">
          <table className="trades">
            <thead><tr><th scope="col">Date</th><th scope="col">Side</th><th scope="col">Shares</th><th scope="col">Price</th><th scope="col">Source</th><th scope="col"><span className="visually-hidden">Delete</span></th></tr></thead>
            <tbody>
              {trades.map((t) => (
                <tr key={t.id}>
                  <td>{t.date}{t.note && <div className="muted small trade-note">{t.note}</div>}</td><td>{t.side}</td>
                  <td>{shares(t.shares)}{t.split_factor && t.split_factor !== 1
                    ? <div className="muted small" title="A stock split happened after this entry. Prices today are in post-split shares, so totals count it this way. The money paid is unchanged.">= {shares(t.shares * t.split_factor)} after the split</div> : null}</td>
                  <td>{t.cost_known ? paidPrice(t.price, holding.currency) : "—"}</td>
                  <td className="muted small">{t.source}</td>
                  <td><button type="button" className="btn sm ghost danger" onClick={() => del(t)} aria-label={`Delete the ${t.side} of ${t.date}`}>✕</button></td>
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

/** Deleting a trade cannot be undone: asks first. False when the user kept it. */
export async function deleteTrade(t: Trade, ticker: string): Promise<boolean> {
  if (!confirm(`Delete the ${t.side} of ${shares(t.shares)} ${ticker} on ${t.date}? This cannot be undone.`)) return false;
  await api.deleteTrade(t.id);
  return true;
}

/** Deleting a holding cannot be undone: the question names what goes ("Delete NVDA and 3 trades?"). */
export async function confirmDeleteHolding(ticker: string): Promise<boolean> {
  const n = await api.trades(ticker).then((r) => r.length).catch(() => null);
  const what = n == null ? "all its trades" : `${n} trade${n === 1 ? "" : "s"}`;
  return confirm(`Delete ${ticker} and ${what}? This cannot be undone.`);
}
