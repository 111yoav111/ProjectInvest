import React, { lazy, memo, Suspense, useCallback, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type Holding, type Settings, type Snapshot } from "../api";
import type { Slice } from "../components/Donut";

// The chart library is the biggest part of the app: load it beside the numbers, not before them.
const Donut = lazy(() => import("../components/Donut").then((m) => ({ default: m.Donut })));
// memo: the app's price poll re-renders this page; the history chart redraws only when its own inputs change
const HistoryChart = lazy(() => import("../components/HistoryChart").then((m) => ({ default: memo(m.HistoryChart) })));
// import and export (with their file parsers) load when first opened
const ExportModal = lazy(() => import("../components/ExportModal").then((m) => ({ default: m.ExportModal })));
const ImportModal = lazy(() => import("../components/ImportModal").then((m) => ({ default: m.ImportModal })));
const TransferQrModal = lazy(() => import("../components/TransferQr").then((m) => ({ default: m.TransferQrModal })));
const ChartSlot = ({ h }: { h: number }) => <div className="skeleton" style={{ height: h }} />;
import { HoldingsTable } from "../components/HoldingsTable";
import { CashModal, confirmDeleteHolding, HoldingModal, TradesModal } from "../components/Modals";
import { Hint } from "../components/Hint";
import { RatesStrip } from "../components/RatesStrip";
import { phoneUi } from "../device";
import { localDay, money, pct, price, SESSION_NAME, shortDay, signedMoney, tone } from "../format";

export function Dashboard({ snap, settings, onReload, onSettings, tick, onOpenStock, onOpenSector, onOpenCalendar, onOpenPortfolio }: {
  snap: Snapshot; settings: Settings; tick: number;
  onReload: () => void; onSettings: (p: Record<string, unknown>) => void; onOpenStock?: (t: string) => void;
  onOpenSector?: (name: string) => void; onOpenCalendar?: () => void; onOpenPortfolio?: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Holding | null>(null);
  const [trades, setTrades] = useState<Holding | null>(null);
  const [cash, setCash] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [qr, setQr] = useState<"export" | "import" | null>(null);     // Move by QR code (from Export or Import)
  const [received, setReceived] = useState("");                     // a code the phone sent: opens the Import preview
  const fromPhone = useCallback((code: string) => { setQr(null); setReceived(code); setImporting(true); }, []);
  const cur = snap.base_currency;
  const L = settings.layout;
  // Phone: a shorter header. Cash, Import and Export sit in a "⋯" menu (a native popover; where a WebView has none,
  // the buttons stay as they were) and the cash shows inside the Invested tile.
  const compactHead = phoneUi() && typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;
  const moreId = `more-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const order = new Map(snap.holdings.map((h) => [h.ticker, h.first_date ?? ""]));
  const sortedOrder = [...order.entries()].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
  const rank = new Map(sortedOrder.map(([t], i) => [t, i]));

  const bySlices: Record<string, Slice[]> = useMemo(() => ({
    holdings: [
      ...snap.holdings.map((h) => ({ key: h.ticker, label: h.ticker, sub: h.name, value: h.value, order: rank.get(h.ticker) })),
      ...(snap.cash_value > 0 ? [{ key: "Cash", label: "Cash", value: snap.cash_value }] : []),
    ],
    sector: snap.by_sector.map((g, i) => ({ key: g.name, label: g.name, value: g.value, order: i })),
    kind: snap.by_kind.map((g, i) => ({ key: g.name, label: kindLabel(g.name), value: g.value, order: i })),
  }), [snap]);   // (a new array each render would undo the donuts' own memo)
  const historyPicked = useCallback((r: string, m: string) => onSettings({ layout: { history_range: r, history_mode: m } }), [onSettings]);
  const titles: Record<string, string> = { holdings: "By holding", sector: "By sector", kind: "By asset type" };
  const second = L.main_chart === "sector" ? "holdings" : "sector";

  async function del(h: Holding) {
    if (!(await confirmDeleteHolding(h.ticker))) return;
    await api.deleteHolding(h.ticker);
    onReload();
  }

  // Empty = nothing saved. Holdings whose prices did not load are not "empty" (they are listed in the note below).
  const empty = snap.holdings.length === 0 && snap.cash_value === 0 && snap.missing_quotes.length === 0;

  return (
    <>
      {!empty && <section className="hero">
        <div className={`hero-total ${onOpenPortfolio ? "tap" : ""}`} {...(onOpenPortfolio ? {
          role: "button", tabIndex: 0, "aria-label": `Total value ${money(snap.total_value, cur)}: open your portfolio`, onClick: onOpenPortfolio,
          onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpenPortfolio(); } },
        } : {})}>
          <div className="label">Total value{onOpenPortfolio && <span className="tap-hint" aria-hidden> ›</span>}</div>
          <div className="value" style={{ viewTransitionName: "pf-total" } as React.CSSProperties}>{money(snap.total_value, cur)}</div>
          {snap.market && <MarketLine m={snap.market} />}
        </div>
        <DayTile snap={snap} cur={cur} onOpen={onOpenStock} />
        {snap.ext_change != null && <ExtTile snap={snap} cur={cur} onOpen={onOpenStock} />}
        <PlTile snap={snap} cur={cur} />
        {compactHead ? (
          <Tile label="Invested" value={money(snap.invested_value, cur)} extra={<span className="tile-cash"><span className="sep"> · </span>cash {money(snap.cash_value, cur)}</span>} />
        ) : (
          <>
            <Tile label="Invested" value={money(snap.invested_value, cur)} />
            <Tile label="Cash" value={money(snap.cash_value, cur)} />
          </>
        )}
        {compactHead ? (
          <div className="hero-actions compact">
            <button className="btn primary" onClick={() => setAdding(true)}>+ Add holding</button>
            <button type="button" className="btn more-btn" popoverTarget={moreId} aria-label="More: cash, import, export">⋯</button>
            <div id={moreId} popover="auto" className="menu-pop">
              {([["Cash", "", () => setCash(true)], ["Import", "a list, a broker file or a transfer code", () => setImporting(true)],
                 ["Export", "to another device (PC ↔ phone)", () => setExporting(true)]] as const).map(([l, sub, go]) => (
                <button key={l} type="button" className="menu-item" onClick={() => { document.getElementById(moreId)?.hidePopover(); go(); }}>
                  {l}{sub && <span className="muted small">{sub}</span>}</button>
              ))}
            </div>
          </div>
        ) : <div className="hero-actions">
          <button className="btn" onClick={() => setCash(true)}>Cash</button>
          <button className="btn" onClick={() => setImporting(true)}>Import</button>
          <button className="btn" onClick={() => setExporting(true)}>Export</button>
          <span className="hint-slot"><Hint label="About Import and Export">Import: paste a list, a broker file or a transfer code to add many holdings at once.
            Export: move this portfolio to another device (PC ↔ phone).</Hint></span>
          <button className="btn primary" onClick={() => setAdding(true)}>+ Add holding</button>
        </div>}
      </section>}

      <RatesStrip refreshKey={tick} onOpen={onOpenCalendar} />

      {!!snap.splits_unread?.length && (
        <div className="note" style={{ marginBottom: 16 }}>
          Yahoo has not answered about stock splits for {snap.splits_unread.join(", ")} yet: if one split after you bought, its share
          count is off until Yahoo answers (asked again within 10 minutes).
        </div>
      )}
      {snap.missing_quotes.length > 0 && (
        <div className="note" style={{ marginBottom: 16 }}>
          No price right now for: {snap.missing_quotes.join(", ")}. Your holdings are kept; they are left out of the totals until the data source answers.
          {snap.price_errors && <PriceErrors errs={snap.price_errors} />}
        </div>
      )}
      {snap.missing_quotes.length === 0 && snap.price_errors && (
        <div className="note" style={{ marginBottom: 16 }}>
          Showing the price from earlier in this session for {Object.keys(snap.price_errors).join(", ")}{(() => {
            const ts = snap.holdings.filter((h) => snap.price_errors![h.ticker] && h.quote_time).map((h) => h.quote_time!);
            return ts.length ? ` (from ${new Date(Math.min(...ts) * 1000).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })})` : "";
          })()}: the newest price could not be fetched. It refreshes by itself when the data source answers again.
          <PriceErrors errs={snap.price_errors} />
        </div>
      )}

      {empty ? (
        <div className="card empty">
          <h2>Your portfolio is empty</h2>
          <p>The fastest way in: paste your holdings (or drop your broker's CSV export) and import them all at once.</p>
          <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
            <button className="btn primary" onClick={() => setImporting(true)}>Import my holdings</button>
            <button className="btn" onClick={() => setAdding(true)}>+ Add one by one</button>
          </div>
          <p className="muted small" style={{ marginTop: 12 }}>London: <code>VOD.L</code> · Tel Aviv: <code>.TA</code> · Crypto: <code>BTC-USD</code>.</p>
          <button type="button" className="btn sm ghost" onClick={() => setCash(true)}>Cash only? Set cash</button>
        </div>
      ) : (
        <div className="stack">
          <div className="grid grid-main">
            <div className="card sec-alloc">
              <div className="card-head">
                <div><h2>Allocation</h2><p className="sub" style={{ margin: 0 }}>{titles[L.main_chart]}</p></div>
                <div className="seg">
                  {(["holdings", "sector", "kind"] as const).map((k) => (
                    <button key={k} type="button" className={L.main_chart === k ? "on" : ""} aria-pressed={L.main_chart === k}
                            onClick={() => onSettings({ layout: { main_chart: k } })}>{{ holdings: "Holdings", sector: "Sector", kind: "Type" }[k]}</button>
                  ))}
                </div>
              </div>
              <Suspense fallback={<ChartSlot h={300} />}><Donut slices={bySlices[L.main_chart]} currency={cur} centerLabel="Total"
                     onCenter={onOpenPortfolio} vtName="pf-donut"
                     onSelect={L.main_chart === "holdings" ? onOpenStock : L.main_chart === "sector" ? onOpenSector : undefined} /></Suspense>
              {L.main_chart !== "kind" && <p className="muted small" style={{ margin: "8px 0 0" }}>
                {L.main_chart === "holdings" ? "Tap a stock for details." : "Tap a sector for its index, news and big companies."}</p>}
            </div>
            {L.show_sector_chart && (
              <div className="card sec-second">
                <h2>{titles[second]}</h2>
                <p className="sub">{second === "sector" ? "Tap a sector: its index vs the market, news, big companies" : "Share of total value"}</p>
                <Suspense fallback={<ChartSlot h={300} />}><Donut slices={bySlices[second]} currency={cur} centerLabel="Total"
                       onSelect={second === "holdings" ? onOpenStock : second === "sector" ? onOpenSector : undefined} /></Suspense>
              </div>
            )}
          </div>

          {snap.ext_session && <ExtMovers snap={snap} onOpen={onOpenStock} />}

          {L.show_history && (
            <div className="sec-history"><Suspense fallback={<ChartSlot h={330} />}><HistoryChart range={L.history_range} mode={L.history_mode} refreshKey={tick}
                          noPast={snap.holdings.length > 0 && snap.holdings.every((h) => !h.first_date || h.first_date >= localDay())}
                          onChange={historyPicked} /></Suspense></div>
          )}

          {L.show_table && snap.holdings.length > 0 && (
            <div className="card sec-table">
              <div className="card-head"><h2>Holdings</h2><span className="muted small">{snap.holdings.length} positions · prices via {snap.provider}</span></div>
              <HoldingsTable holdings={snap.holdings} currency={cur} onEdit={setEditing} onTrades={setTrades} onDelete={del} compact={phoneUi()} notRefreshed={snap.price_errors}
                             extShown={!!snap.ext_session}
                             onOpen={onOpenStock ? (h) => onOpenStock(h.ticker) : undefined} />
            </div>
          )}
        </div>
      )}

      {adding && <HoldingModal base={cur} onClose={() => setAdding(false)} onSaved={onReload} />}
      {editing && <HoldingModal base={cur} edit={editing} onClose={() => setEditing(null)} onSaved={onReload} />}
      {trades && <TradesModal holding={trades} onClose={() => setTrades(null)} onChanged={onReload} />}
      {exporting && <Suspense fallback={null}><ExportModal onClose={() => setExporting(false)} onQr={() => { setExporting(false); setQr("export"); }} /></Suspense>}
      {importing && <Suspense fallback={null}><ImportModal key={received} snap={snap} initialText={received} onSaved={onReload}
                                                                       onClose={() => { setImporting(false); setReceived(""); }}
                                                                       onQr={() => { setImporting(false); setReceived(""); setQr("import"); }} /></Suspense>}
      {qr && <Suspense fallback={null}><TransferQrModal start={qr} onCode={fromPhone} onClose={() => setQr(null)} /></Suspense>}
      {cash && <CashModal snap={snap} onClose={() => setCash(false)} onSaved={onReload} />}
    </>
  );
}

/** Pre-market / after-hours, per stock: what moved, by how much, and what it means for you. */
/** Pre-market / after-hours for EVERY exchange-traded holding: the move and its $ effect,
 *  or "no trades yet" (thinly traded stocks often have none early in the session). */
function ExtMovers({ snap, onOpen }: { snap: Snapshot; onOpen?: (t: string) => void }) {
  const session = snap.ext_session ?? "pre";
  const label = SESSION_NAME[session];
  const cur = snap.base_currency;
  const eligible = snap.holdings.filter((h) => h.market_state && h.market_state !== "24h" && h.kind !== "crypto");
  const traded = eligible.filter((h) => h.ext_price != null).sort((a, b) => Math.abs(b.ext_change ?? 0) - Math.abs(a.ext_change ?? 0));
  const quiet = eligible.filter((h) => h.ext_price == null);
  const when = (t?: number | null) => (t ? new Date(t * 1000).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" }) : "");
  return (
    <div className="card sec-ext">
      <div className="card-head">
        <div><h2>{label}</h2>
          <p className="sub" style={{ margin: 0 }}>Each stock vs its last close.{snap.ext_change != null ? <> Total <b className={tone(snap.ext_change)}>{signedMoney(snap.ext_change, cur)}</b>.</> : ""}</p></div>
      </div>
      <div className="movers">
        {traded.map((h) => (
          <button key={h.ticker} className="mover" onClick={() => onOpen?.(h.ticker)}>
            <span className="tk">{h.ticker}</span>
            <span className="muted small">{price(h.ext_price, h.currency)}
              {h.ext_session !== session || !snap.market || snap.market.state === "closed" ? <><br />{SESSION_NAME[h.ext_session ?? "post"].toLowerCase()} {when(h.ext_time)}</> : null}</span>
            <span className={`r ${tone(h.ext_change_pct)}`}><b>{pct(h.ext_change_pct)}</b></span>
            <span className={`r small ${tone(h.ext_change)}`}>{signedMoney(h.ext_change, cur)}</span>
          </button>
        ))}
        {phoneUi() && quiet.length > 0 && <p className="muted small ext-quiet">No {label.toLowerCase()} trades yet: {quiet.map((h, i) => (
          <span key={h.ticker} style={{ whiteSpace: "nowrap" }}><button type="button" className="link" onClick={() => onOpen?.(h.ticker)}>{h.ticker}</button>{i < quiet.length - 1 ? ", " : ""} </span>))}</p>}
        {!phoneUi() && quiet.map((h) => (
          <button key={h.ticker} className="mover quiet" onClick={() => onOpen?.(h.ticker)}>
            <span className="tk">{h.ticker}</span>
            <span className="muted small">no {label.toLowerCase()} trades yet</span>
            <span className="r muted">—</span>
            <span className="r small muted">{price(h.price, h.currency)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function PriceErrors({ errs }: { errs: Record<string, string> }) {
  const shown = Object.entries(errs).slice(0, 3);
  return <div className="small" style={{ marginTop: 6 }}>{shown.map(([t, e]) => <div key={t}><b>{t}</b>: {e}</div>)}</div>;
}

function MarketLine({ m }: { m: NonNullable<Snapshot["market"]> }) {
  const when = m.last_trade ? new Date(m.last_trade * 1000).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" }) : null;
  const text = { open: "Market open", pre: "Pre-market", post: "After hours", night: "Night session (thin trading)", closed: "Market closed" }[m.state];
  return (
    <div className="market-line">
      <span className={`dot-live ${m.state === "open" ? "" : "stale"}`} />
      {text}{m.state !== "open" && when ? ` · prices from the last close (${when})` : ""}
    </div>
  );
}

/** A hero tile that opens a small list under it: hover (mouse) or tap. The list is moved sideways to stay on screen. */
function PopTile({ label, value, t, delta, dt, note, title, foot, children }: {
  label: string; value: string; t?: string; delta?: string; dt?: string; note?: string; title: string; foot?: ReactNode; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState({ left: 0, maxHeight: 400 });
  const id = useId();
  const tile = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  // Placed before it opens (from the tile and the screen), so it never pushes the page wider (12px from each edge)
  // and never runs under the phone's bottom bar (its rows scroll instead).
  const show = (on: boolean) => {
    const el = tile.current;
    if (on && el) {
      const r = el.getBoundingClientRect(), vw = document.documentElement.clientWidth, gap = 12;
      const w = Math.min(340, vw - 2 * gap);
      const below = window.innerHeight - r.bottom - 8 - (phoneUi() ? 96 : 16);
      setPlace({ left: Math.max(gap - r.left, Math.min(0, vw - gap - w - r.left)), maxHeight: Math.max(200, below) });
    }
    setOpen(on);
  };
  return (
    <div className="tile pl-tile" ref={tile} onPointerEnter={(e) => { if (e.pointerType === "mouse") show(true); }} onPointerLeave={(e) => { if (e.pointerType === "mouse") show(false); }}
         onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) show(false); }}
         onKeyDown={(e) => { if (e.key === "Escape" && open) { btn.current?.focus(); show(false); } }}>
      <button type="button" ref={btn} className="pl-open" aria-expanded={open} aria-controls={id} onClick={() => show(!open)}>
        <div className="label">{label} <span aria-hidden="true">▾</span></div>
        <div className={`value ${t ?? ""}`}>{value}</div>
        {delta && <div className={`delta ${dt ?? t ?? ""}`}>{delta}</div>}
      </button>
      {note && <div className="muted small">{note}</div>}
      {open && (
        <div className="pl-pop" id={id} style={{ left: place.left, maxHeight: place.maxHeight, width: "min(340px, calc(100vw - 24px))" }} role="region" aria-label={title}>
          <div className="pl-h">{title}</div>
          {children}
          {foot && <div className="muted small pl-foot">{foot}</div>}
        </div>
      )}
    </div>
  );
}

/** One stock's line in a tile's list; a tap opens the stock. */
function PopRow({ h, amount, sub, cur, onOpen }: { h: Holding; amount: number | null | undefined; sub: ReactNode; cur: string; onOpen?: (t: string) => void }) {
  const body = <>
    <span className="pl-tk">{h.ticker}</span>
    <span className="pl-num"><span className={tone(amount)}>{amount == null ? "—" : signedMoney(amount, cur)}</span> <span className="muted small">{sub}</span></span>
  </>;
  return onOpen ? <button type="button" className="pl-row sub pl-link" onClick={() => onOpen(h.ticker)}>{body}</button>
                : <div className="pl-row sub">{body}</div>;
}

const byMove = (f: (h: Holding) => number | null | undefined) => (a: Holding, b: Holding) => Math.abs(f(b) ?? 0) - Math.abs(f(a) ?? 0);

/** Today (or the last session): what each stock added or took away. */
function DayTile({ snap, cur, onOpen }: { snap: Snapshot; cur: string; onOpen?: (t: string) => void }) {
  const label = !snap.market || snap.market.state === "open" ? "Today" : "Last session";
  const rows = snap.holdings.filter((h) => h.day_change != null).sort(byMove((h) => h.day_change));
  if (!rows.length) return <Tile label={label} value={signedMoney(snap.day_change, cur)} delta={pct(snap.day_change_pct)} t={tone(snap.day_change)} />;
  const rest = snap.day_change - rows.reduce((a, h) => a + (h.day_change ?? 0), 0);  // shares sold today
  return (
    <PopTile label={label} value={signedMoney(snap.day_change, cur)} t={tone(snap.day_change)} delta={pct(snap.day_change_pct)}
             title={`${label}, stock by stock`} foot="Each stock since the close before (or from the price you paid, for shares bought since then).">
      <div className="pl-sales">
        {rows.map((h) => <PopRow key={h.ticker} h={h} amount={h.day_change} sub={pct(h.day_change_pct ?? h.change_pct)} cur={cur} onOpen={onOpen} />)}
        {Math.abs(rest) >= 0.005 && <div className="pl-row sub"><span>Shares sold today</span><span className={tone(rest)}>{signedMoney(rest, cur)}</span></div>}
      </div>
      <div className="pl-row total"><b>Total</b><b className={tone(snap.day_change)}>{signedMoney(snap.day_change, cur)}</b></div>
    </PopTile>
  );
}

/** Pre-market / after hours / night: each stock's move since the regular close. */
function ExtTile({ snap, cur, onOpen }: { snap: Snapshot; cur: string; onOpen?: (t: string) => void }) {
  const label = SESSION_NAME[snap.ext_session ?? "post"];
  const ext = snap.ext_change ?? 0;
  const eligible = snap.holdings.filter((h) => h.market_state ? h.market_state !== "24h" && h.kind !== "crypto" : h.ext_change != null);
  const traded = eligible.filter((h) => h.ext_change != null).sort(byMove((h) => h.ext_change));
  const quiet = eligible.filter((h) => h.ext_change == null);
  return (
    <PopTile label={label} value={signedMoney(ext, cur)} t={tone(ext)} delta={pct(snap.invested_value ? ext / snap.invested_value : null)}
             title={`${label}, stock by stock`} foot="Each stock since the last regular close.">
      <div className="pl-sales">
        {traded.map((h) => <PopRow key={h.ticker} h={h} amount={h.ext_change} sub={pct(h.ext_change_pct)} cur={cur} onOpen={onOpen} />)}
        {quiet.map((h) => <PopRow key={h.ticker} h={h} amount={null} sub="no trades yet" cur={cur} onOpen={onOpen} />)}
      </div>
      <div className="pl-row total"><b>Total</b><b className={tone(ext)}>{signedMoney(ext, cur)}</b></div>
    </PopTile>
  );
}

/** Total P/L: the stocks you hold now plus what your sales made. */
function PlTile({ snap, cur }: { snap: Snapshot; cur: string }) {
  const sales = snap.sales ?? [];
  const sold = snap.sales_pl ?? null;
  const total = snap.total_pl == null && sold == null ? null : (snap.total_pl ?? 0) + (sold ?? 0);
  const note = snap.cost_coverage != null && snap.cost_coverage < 1 ? `${Math.round(snap.cost_coverage * 100)}% of holdings have a buy price` : undefined;
  if (!sales.length) {
    return <Tile label="Total P/L" value={signedMoney(snap.total_pl, cur)} delta={pct(snap.total_pl_pct)} t={tone(snap.total_pl)} note={note}
                 hint="Value now minus what you paid for the shares you hold (holdings with a buy price)." />;
  }
  return (
    <PopTile label="Total P/L" value={signedMoney(total, cur)} t={tone(total)} delta={snap.total_pl_pct != null ? `${pct(snap.total_pl_pct)} on what you hold` : undefined}
             dt={tone(snap.total_pl)} note={note} title="Total profit / loss" foot="A sale's profit: the sale price minus what you paid on average, minus fees.">
      <div className="pl-row"><span>Stocks you hold now</span><span><span className={tone(snap.total_pl)}>{signedMoney(snap.total_pl, cur)}</span>{snap.total_pl_pct != null && <span className="muted small"> {pct(snap.total_pl_pct)}</span>}</span></div>
      <div className="pl-row"><span>From sales</span><span className={tone(sold)}>{signedMoney(sold, cur)}</span></div>
      <div className="pl-sales">
        {sales.map((x, i) => (
          <div className="pl-row sub" key={`${x.ticker}-${x.date}-${i}`}>
            <span className="pl-lbl">{x.ticker} · sold {shortDay(x.date, true)}</span>
            <span className={`pl-num ${tone(x.profit)}`}>{x.profit == null ? "no buy price" : signedMoney(x.profit, cur)}</span>
          </div>
        ))}
      </div>
      <div className="pl-row total"><b>Total</b><b className={tone(total)}>{signedMoney(total, cur)}</b></div>
    </PopTile>
  );
}

function Tile({ label, value, delta, t, note, hint, extra }: { label: string; value: string; delta?: string; t?: string; note?: string; hint?: string; extra?: ReactNode }) {
  return (
    <div className="tile">
      <div className="label">{label}{hint && <Hint label={`About ${label}`}>{hint}</Hint>}</div>
      <div className={`value ${t ?? ""}`}>{value}{extra}</div>
      {delta && <div className={`delta ${t ?? ""}`}>{delta}</div>}
      {note && <div className="muted small">{note}</div>}
    </div>
  );
}

export function kindLabel(k: string): string {
  return ({ stock: "Stocks", etf: "ETFs", crypto: "Crypto", fund: "Funds", other: "Other", Cash: "Cash", Unknown: "Unknown" } as Record<string, string>)[k] ?? k;
}

