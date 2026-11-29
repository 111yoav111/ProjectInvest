import { useEffect, useState } from "react";
import { api, type Macro, type MacroEvent } from "../api";
import { localDay, shortDay } from "../format";

/** When an upcoming event is, in a word or two: "today", "Wed" (within a week), else "Dec 9". */
export function dueLabel(day: string, today = localDay()): string {
  if (day === today) return "today";
  const d = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
  const t = Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10));
  const n = Math.round((d - t) / 86400000);
  if (n > 0 && n < 7) return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" }).format(new Date(d));
  return shortDay(day);
}

const nextText = (e: MacroEvent) => `${e.kind === "fed" ? "Fed" : e.label} ${dueLabel(e.date)}`;

/** The Dashboard's one-line rates summary: the Fed's range, the 10-year yield, the curve in one word and the next
 *  event. The whole strip opens the calendar. A part the sources could not confirm is not shown. */
export function RatesStrip({ refreshKey, onOpen }: { refreshKey?: number; onOpen?: () => void }) {
  const [m, setM] = useState<Macro | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api.macro!().then((r) => { if (live) { setM(r); setFailed(false); } }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [refreshKey]);

  const y = m?.yields, f = m?.fed;
  const cells: [string, string, string?, string?][] = [];
  if (f) cells.push(["Fed", `${f.low.toFixed(2)}–${f.high.toFixed(2)}%`, undefined, `Target range, as of ${shortDay(f.date, true)} (New York Fed)`]);
  if (y) cells.push(["10Y", `${y.y10.toFixed(2)}%`, undefined, `10-year Treasury yield, ${shortDay(y.date, true)}`]);
  if (y) cells.push(["Curve", y.curve === "inverted" ? "Inverted" : "Normal", y.curve === "inverted" ? "warn" : undefined,
                     `10-year minus 2-year: ${y.spread > 0 ? "+" : ""}${y.spread.toFixed(2)} pts (${shortDay(y.date, true)})`]);
  if (m?.next) cells.push(["Next", nextText(m.next), undefined, `${m.next.detail} · ${shortDay(m.next.date, true)}`]);

  if (!m && !failed) return <div className="skeleton rates-strip-slot" aria-hidden />;
  return (
    <a className="card rates-strip" href="#/calendar" onClick={onOpen} aria-label="Rates and calendar">
      {cells.length ? cells.map(([label, value, cls, title]) => (
        <span className="rs-cell" key={label} title={title}>
          <span className="rs-label">{label}</span>
          <span className={`rs-value ${cls ?? ""}`}>{value}</span>
        </span>
      )) : <span className="rs-cell"><span className="rs-label">Rates</span><span className="rs-value muted">Not available right now</span></span>}
      <span className="rs-go" aria-hidden>
        <svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </span>
    </a>
  );
}
