import { useMemo } from "react";
import type { Holding } from "../api";
import { localDay, money } from "../format";
import { useHoldingCalendars, weekAhead, type WeekEvent } from "../holdingEvents";

const KIND: Record<WeekEvent["kind"], string> = { earnings: "earnings", exdiv: "ex-dividend", pay: "dividend paid" };
const DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

/** The Portfolio's "This week": your holdings' earnings and dividend days in the next 7 days (Yahoo's dates). */
export function WeekCard({ holdings, onOpenStock, onOpenCalendar }: {
  holdings: Holding[]; onOpenStock?: (t: string) => void; onOpenCalendar?: () => void;
}) {
  const { cals, done, failed } = useHoldingCalendars(holdings);
  const today = localDay();
  const events = useMemo(() => weekAhead(cals, holdings, today), [cals, holdings, today]);
  if (!events.length && !done) return null;           // nothing to show yet: no empty card while the dates load
  const day = (d: string) => (d === today ? "Today" : DAY.format(new Date(`${d}T00:00:00Z`)));
  return (
    <div className="card week-card">
      <div className="card-head">
        <div><h2>This week</h2><p className="sub" style={{ margin: 0 }}>Your holdings' earnings and dividend days, the next 7 days · dates from Yahoo Finance</p></div>
        <a className="btn sm ghost" href="#/calendar" onClick={onOpenCalendar}>Calendar</a>
      </div>
      {events.length ? (
        <ul className="week-list">
          {events.map((e) => (
            <li key={`${e.date}|${e.ticker}|${e.kind}`}>
              <span className="week-day">{day(e.date)}</span>
              {onOpenStock ? <button type="button" className="link" onClick={() => onOpenStock(e.ticker)}><b>{e.ticker}</b></button> : <b>{e.ticker}</b>}
              <span className={`week-kind ${e.kind}`}>{KIND[e.kind]}</span>
              {e.amount != null && e.amount > 0 && (
                <span className="muted small" title="The last dividend per share: the next one may differ">
                  {money(e.amount, e.currency)}/share{e.kind === "pay" ? <> · about {money(e.amount * e.shares, e.currency)} for your {+e.shares.toFixed(4)} {e.shares === 1 ? "share" : "shares"}</> : null}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : !Object.keys(cals).length && failed > 0
        ? <p className="muted small" style={{ margin: 0 }}>Your holdings' dates could not be loaded right now (Yahoo did not answer). They are tried again when you come back to this page.</p>
        : <p className="muted small" style={{ margin: 0 }}>No earnings or dividend days for your holdings in the next 7 days{failed > 0 ? ` (dates for ${failed} of your holdings could not be loaded)` : ""}.</p>}
    </div>
  );
}
