import { useEffect, useMemo, useState } from "react";
import { api, type Holding, type Macro, type StockCalendar } from "../api";
import { phoneUi } from "../device";
import { localDay, SERIES, shortDay } from "../format";

type Ev = { date: string; kind: "fed" | "earnings" | "exdiv"; label: string; detail: string; ticker?: string; past: boolean };
const COLOR: Record<Ev["kind"], string> = { fed: SERIES[0], earnings: SERIES[1], exdiv: SERIES[2] };
const KIND: Record<Ev["kind"], string> = { fed: "Fed", earnings: "Earnings", exdiv: "Ex-dividend" };
const MONTH = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ym = (iso: string) => iso.slice(0, 7);
function shift(month: string, n: number): string {
  const k = +month.slice(0, 4) * 12 + (+month.slice(5, 7) - 1) + n;
  return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
}
const monthName = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short" }).format(new Date(`${iso}-01T00:00:00Z`));

/** The holdings' earnings and ex-dividend days, from each stock's own calendar (read a few at a time). */
function useHoldingEvents(holdings: Holding[]) {
  const [cals, setCals] = useState<Record<string, StockCalendar>>({});
  const tickers = useMemo(() => holdings.filter((h) => h.kind !== "crypto").map((h) => h.ticker).sort().join(","), [holdings]);
  useEffect(() => {
    let live = true;
    const list = tickers ? tickers.split(",") : [];
    let i = 0;
    const worker = async () => {
      while (live && i < list.length) {
        const t = list[i++];
        try { const c = await api.stockCalendar(t); if (live) setCals((p) => ({ ...p, [t]: c })); } catch { /* left out: not confirmed */ }
      }
    };
    void Promise.all([worker(), worker(), worker()]);
    return () => { live = false; };
  }, [tickers]);
  return cals;
}

export function CalendarPage({ holdings, onBack, onOpenStock }: { holdings: Holding[]; onBack: () => void; onOpenStock: (t: string) => void }) {
  const today = localDay();
  const [m, setM] = useState<Macro | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [month, setMonth] = useState(ym(today));
  const [picked, setPicked] = useState<string | null>(null);
  const cals = useHoldingEvents(holdings);
  const phone = phoneUi();
  useEffect(() => { api.macro!().then(setM).catch((e) => setErr((e as Error).message)); }, []);

  const events = useMemo(() => {
    const out: Ev[] = (m?.events ?? []).map((e) => ({ date: e.date, kind: "fed" as const, label: e.label, detail: e.detail, past: e.past }));
    for (const [t, c] of Object.entries(cals)) {
      for (const d of [c.earnings.next, c.earnings.last]) {
        if (d) out.push({ date: d, kind: "earnings", ticker: t, label: t, detail: d < today ? "Earnings reported" : "Earnings due", past: d < today });
      }
      const ex = c.dividends?.ex_date;
      if (ex) out.push({ date: ex, kind: "exdiv", ticker: t, label: t, detail: "Ex-dividend day", past: ex < today });
    }
    const seen = new Set<string>();
    return out.filter((e) => { const k = `${e.date}|${e.kind}|${e.label}`; if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
  }, [m, cals, today]);
  const byDay = useMemo(() => {
    const g = new Map<string, Ev[]>();
    for (const e of events) if (ym(e.date) === month) g.set(e.date, [...(g.get(e.date) ?? []), e]);
    return g;
  }, [events, month]);

  const first = new Date(`${month}-01T00:00:00Z`);
  const lead = first.getUTCDay();
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`)];
  while (cells.length % 7) cells.push(null);
  const agenda = [...byDay.entries()];
  const d = m?.data;

  const pick = (day: string) => {
    setPicked(day);
    document.getElementById(`ag-${day}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  return (
    <div className="stock-page page-enter">
      <div className="stock-head">
        <button className="btn sm" onClick={onBack} aria-label="Back">← Back</button>
        <div style={{ minWidth: 0 }}><div className="stock-title"><b>Calendar</b></div>
          <div className="muted small">Rates, Fed decisions and your holdings' dates</div></div>
      </div>
      {err && <div className="err">{err}</div>}

      <div className="cal-stats">
        {!m && !err && <div className="skeleton" style={{ height: 56, width: "100%" }} />}
        {m?.fed && <Stat label="Fed range" value={`${m.fed.low.toFixed(2)}–${m.fed.high.toFixed(2)}%`} sub={`EFFR ${m.fed.effr?.toFixed(2) ?? "—"}% · ${shortDay(m.fed.date)}`} />}
        {m?.yields && <Stat label="10Y / 2Y" value={`${m.yields.y10.toFixed(2)}% / ${m.yields.y2.toFixed(2)}%`}
                            sub={`${m.yields.curve === "inverted" ? "Inverted" : "Normal"} curve · ${shortDay(m.yields.date)}`} />}
        {d?.cpi && <Stat label="CPI y/y" value={`${d.cpi.yoy.toFixed(1)}%`} sub={monthName(d.cpi.period)} />}
        {d?.jobs && <Stat label="Jobs" value={`${d.jobs.change_k >= 0 ? "+" : "−"}${Math.abs(d.jobs.change_k)}K`} sub={`${monthName(d.jobs.period)}${d.jobs.preliminary ? " · prelim." : ""}`} />}
        {d?.unemployment && <Stat label="Unemployment" value={`${d.unemployment.rate.toFixed(1)}%`} sub={monthName(d.unemployment.period)} />}
      </div>

      <div className="card cal-card">
        <div className="card-head">
          <h2>{MONTH.format(first)}</h2>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn sm" onClick={() => setMonth(shift(month, -1))} aria-label="Previous month">‹</button>
            {month !== ym(today) && <button className="btn sm" onClick={() => setMonth(ym(today))}>Today</button>}
            <button className="btn sm" onClick={() => setMonth(shift(month, 1))} aria-label="Next month">›</button>
          </div>
        </div>
        <div className="cal-grid" aria-hidden={false}>
          {WEEK.map((w) => <div key={w} className="cal-wd" aria-hidden>{w}</div>)}
          {cells.map((day, i) => {
            if (!day) return <div key={`x${i}`} className="cal-day empty" />;
            const evs = byDay.get(day) ?? [];
            const cls = `cal-day ${day === today ? "today" : ""} ${day < today ? "past" : ""} ${picked === day ? "on" : ""}`;
            const n = <span className="cal-n">{+day.slice(8)}</span>;
            if (!evs.length) return <div key={day} className={cls}>{n}</div>;
            return (
              <button key={day} className={cls} onClick={() => pick(day)}
                      aria-label={`${shortDay(day)}: ${evs.map((e) => e.kind === "fed" ? e.label : `${e.label} ${KIND[e.kind]}`).join(", ")}`}>
                {n}
                {phone ? (
                  <span className="cal-dots">{evs.slice(0, 4).map((e, k) => <i key={k} style={{ background: COLOR[e.kind] }} />)}</span>
                ) : (
                  <span className="cal-evs">
                    {evs.slice(0, 2).map((e, k) => <span key={k} className="cal-ev" style={{ borderColor: COLOR[e.kind] }}>
                      <i style={{ background: COLOR[e.kind] }} /><span className="cal-ev-t">{e.label}</span></span>)}
                    {evs.length > 2 && <span className="muted small">+{evs.length - 2}</span>}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="cal-legend muted small">
          {(Object.keys(KIND) as Ev["kind"][]).map((k) => <span key={k}><i style={{ background: COLOR[k] }} />{KIND[k]}</span>)}
        </div>
      </div>

      <div className="card">
        <h2 style={{ marginBottom: 8 }}>This month</h2>
        {agenda.length === 0 ? <p className="muted small" style={{ margin: 0 }}>{m || err ? "Nothing confirmed this month." : "Loading…"}</p> : (
          <ul className="cal-agenda">
            {agenda.map(([day, evs]) => (
              <li key={day} id={`ag-${day}`} className={picked === day ? "on" : ""}>
                <span className={`cal-ag-day ${day < today ? "muted" : ""}`}>{shortDay(day)}</span>
                <span className="cal-ag-evs">
                  {evs.map((e, k) => e.ticker ? (
                    <button key={k} className="chip" onClick={() => onOpenStock(e.ticker!)} title={e.detail}>
                      <span className="swatch" style={{ background: COLOR[e.kind] }} />{e.ticker} · {KIND[e.kind]}</button>
                  ) : (
                    <span key={k} className="cal-ag-fed"><span className="swatch" style={{ background: COLOR.fed }} />{e.detail}</span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {m && (
        <details className="card cal-src">
          <summary className="muted small">Sources</summary>
          <p className="muted small">US Treasury (par yield curve{m.yields ? `, ${shortDay(m.yields.date, true)}` : ""}) · New York Fed (EFFR and target range{m.fed ? `, ${shortDay(m.fed.date, true)}` : ""}) ·
            Federal Reserve Board (FOMC calendar) · BLS (CPI, payrolls, unemployment) · your holdings' dates from Yahoo Finance.
            {Object.entries(m.sources).filter(([, s]) => !s.ok).map(([k]) => ` Not available now: ${k}.`).join("")}</p>
          <p className="muted small">{m.note}</p>
          <p className="muted small">The EFFR is subject to the Terms of Use posted at newyorkfed.org. The New York Fed is not responsible for publication
            of the EFFR by ProjectInvest, does not sanction or endorse any particular republication, and has no liability for your use.
            BLS.gov cannot vouch for the data or analyses derived from these data after the data have been retrieved from BLS.gov
            (read {new Date(m.as_of * 1000).toLocaleDateString()}).</p>
        </details>
      )}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return <div className="tile"><div className="label">{label}</div><div className="value">{value}</div><div className="muted small">{sub}</div></div>;
}
