import { useMemo, useState } from "react";
import type { Holding } from "../api";
import { Hint } from "./Hint";
import { Tick } from "./Tick";
import { money, pct, price, SESSION_NAME, SESSION_SHORT, shares, signedMoney, tone } from "../format";

type Key = "ticker" | "value" | "weight" | "change_pct" | "day_change" | "pl" | "pl_pct";
/** Today on what you hold (shares bought today count from their buy price); the stock's own move when that is unknown. */
const todayPct = (h: Holding) => h.day_change_pct ?? h.change_pct;
const todayTitle = (h: Holding) => h.day_change_pct != null && h.change_pct != null && Math.abs(h.day_change_pct - h.change_pct) > 5e-4
  ? `From your buy price for shares bought today · the stock: ${pct(h.change_pct)} since the last close` : undefined;

export function HoldingsTable({ holdings, currency, onEdit, onTrades, onDelete, onOpen, compact = false, extShown = false, notRefreshed }: {
  holdings: Holding[]; currency: string; compact?: boolean; onOpen?: (h: Holding) => void;
  notRefreshed?: Record<string, string>;   // tickers whose newest price could not be fetched: their old price is dimmed
  extShown?: boolean;          // a pre-market / after-hours card above already lists every stock's move
  onEdit: (h: Holding) => void; onTrades: (h: Holding) => void; onDelete: (h: Holding) => void;
}) {
  const [sort, setSort] = useState<{ k: Key; dir: 1 | -1 }>({ k: "value", dir: -1 });
  const rows = useMemo(() => [...holdings].sort((a, b) => {
    const av = sort.k === "change_pct" ? todayPct(a) : a[sort.k], bv = sort.k === "change_pct" ? todayPct(b) : b[sort.k];
    if (typeof av === "string" || typeof bv === "string") return String(av).localeCompare(String(bv)) * sort.dir;
    return (((av as number) ?? -Infinity) - ((bv as number) ?? -Infinity)) * sort.dir;
  }), [holdings, sort]);

  const th = (k: Key, label: string, hint?: string) => (
    <th scope="col" onClick={() => setSort((s) => ({ k, dir: s.k === k ? (s.dir === 1 ? -1 : 1) : -1 }))}
        aria-sort={sort.k === k ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
      {/* a real button, so the sort works from the keyboard too (the click reaches the header) */}
      <button type="button" className="th-sort">{label}<span aria-hidden>{sort.k === k ? (sort.dir === 1 ? " ↑" : " ↓") : ""}</span></button>
      {hint && <Hint label={`About ${label}`}>{hint}</Hint>}
    </th>
  );

  // Only a price that failed to refresh is dimmed (and says when it is from): everything else on screen is current.
  const old = (h: Holding) => notRefreshed?.[h.ticker] != null;
  const oldTitle = (h: Holding) => old(h) ? `Not refreshed: price from ${h.quote_time ? new Date(h.quote_time * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "earlier"}` : undefined;

  if (compact) {
    return (
      <div className="hold-list">
        {rows.map((h) => (
          <button className="hold-item" key={h.ticker} onClick={() => onOpen?.(h)} aria-label={`Open ${h.ticker}`}>
            <div><span className="tk">{h.ticker}</span> <span className="muted small">{pct(h.weight, false, 1)}</span></div>
            <div className={`r${old(h) ? " old-px" : ""}`} title={oldTitle(h)}><Tick value={h.price}>{money(h.value, currency)}</Tick></div>
            <div className="sub">{shares(h.shares)} × {price(h.price, h.currency)} · {h.name}</div>
            <div className="r small"><span className={tone(todayPct(h))} title={todayTitle(h)}>{pct(todayPct(h))}</span> <span className="hold-lbl">today</span>{" · "}
              <span className={tone(h.pl_pct)}>{pct(h.pl_pct)}</span> <span className="hold-lbl">total</span></div>
            {h.ext_price != null && !extShown && <ExtBadge h={h} />}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {th("ticker", "Holding")}
            <th scope="col">Shares</th>
            <th scope="col">Price</th>
            {th("change_pct", "Today")}
            {th("value", `Value (${currency})`)}
            {th("weight", "Weight")}
            {th("day_change", "Day P/L")}
            {th("pl", "Total P/L")}
            {th("pl_pct", "Return", "Value now vs what the shares you hold cost: the total since you bought, not per year.")}
            <th scope="col"><span className="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((h) => (
            <tr key={h.ticker} className={onOpen ? "click" : ""} onClick={() => onOpen?.(h)}>
              <td>
                <div className="tk">{onOpen ? <button type="button" className="cell-link" aria-label={`Open ${h.ticker}`}>{h.ticker}</button> : h.ticker}</div>
                <div className="tk-name">{h.name}{h.sector ? ` · ${h.sector}` : ""}</div>
              </td>
              <td>{shares(h.shares)}</td>
              <td className={old(h) ? "old-px" : undefined} title={oldTitle(h)}><Tick value={h.price}>{price(h.price, h.currency)}</Tick></td>
              <td className={`${tone(todayPct(h))}${old(h) ? " old-px" : ""}`} title={todayTitle(h)}>
                {pct(todayPct(h))}
                {h.ext_price != null && (
                  <div className={`small ${tone(h.ext_change_pct)}`} title={`${SESSION_NAME[h.ext_session ?? "post"]}: ${price(h.ext_price, h.currency)}${h.ext_via ? ` (via ${h.ext_via})` : ""}`}>
                    {SESSION_SHORT[h.ext_session ?? "post"]} {pct(h.ext_change_pct)}</div>
                )}
              </td>
              <td>{money(h.value, currency)}</td>
              <td>{pct(h.weight, false, 1)}</td>
              <td className={tone(h.day_change)}>{signedMoney(h.day_change, currency)}</td>
              <td className={tone(h.pl)} title={h.pl == null ? "No buy price given: edit the holding to add one" : undefined}>
                {signedMoney(h.pl, currency)}
              </td>
              <td className={tone(h.pl_pct)}>{pct(h.pl_pct)}</td>
              <td>
                <span className="row-actions">
                  <button type="button" className="btn sm ghost" onClick={(e) => { e.stopPropagation(); onEdit(h); }} aria-label={`Edit ${h.ticker}`}>Edit</button>
                  <button type="button" className="btn sm ghost" onClick={(e) => { e.stopPropagation(); onTrades(h); }} aria-label={`Trades ${h.ticker}`}>Trades</button>
                  <button className="btn sm ghost danger" onClick={(e) => { e.stopPropagation(); onDelete(h); }} aria-label={`Delete ${h.ticker}`}>✕</button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Clear per-stock pre-market / after-hours label: which session, price, change. */
export function ExtBadge({ h }: { h: Holding }) {
  return (
    <div className={`ext-badge ${tone(h.ext_change_pct)}`}>
      <span className="ext-tag">{SESSION_NAME[h.ext_session ?? "post"].toUpperCase()}</span>
      <span>{price(h.ext_price, h.currency)}</span>
      <b>{pct(h.ext_change_pct)}</b>
      {h.ext_via ? <span className="muted">via {h.ext_via}</span> : null}
      {h.ext_time ? <span className="muted">{new Date(h.ext_time * 1000).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}</span> : null}
    </div>
  );
}
