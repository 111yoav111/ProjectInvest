import { useEffect, useMemo, useRef, useState } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type History } from "../api";
import { axisDate, money, pct, SERIES, shortDay, signedShort, spanDays, tipDate, tone } from "../format";
import { periodMoves } from "../moves";
import { RangePicker } from "./RangePicker";
import { benchLine, returnLine, spanSince } from "../returnLine";

const RANGES = ["1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y", "MAX"];
type View = "value" | "return";
const VIEW_KEY = "pi.history.view";
const readView = (): View => { try { return localStorage.getItem(VIEW_KEY) === "return" ? "return" : "value"; } catch { return "value"; } };
// Return view: an index (or any ticker) drawn on the same chart, its own price change. Off until the user adds it.
const BENCH_KEY = "pi.history.bench";
const BENCHES: [string, string][] = [["^GSPC", "S&P 500"], ["^NDX", "Nasdaq 100"], ["^DJI", "Dow Jones"], ["^RUT", "Russell 2000"]];
const BENCH_COLOR = SERIES[6];
const benchName = (t: string) => BENCHES.find(([k]) => k === t)?.[1] ?? t;
const readBench = (): string | null => { try { return localStorage.getItem(BENCH_KEY) || null; } catch { return null; } };

/** `noPast`: no holding has a buy date before today (e.g. just imported), so "what you actually held"
 *  would be empty: the chart shows today's holdings over time instead, and says so. */
export function HistoryChart({ range, mode: chosen, onChange, refreshKey, noPast = false }: {
  range: string; mode: "actual" | "current"; refreshKey: number; noPast?: boolean;
  onChange: (range: string, mode: "actual" | "current") => void;
}) {
  void chosen; void noPast;
  // Two views: the value of today's holdings back in time, or your return (what you actually held, your own buys and
  // sells left out). Which one is a choice of this device.
  const [view, setView] = useState<View>(readView);
  const pickView = (v: View) => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };
  const mode = (view === "return" ? "actual" : "current") as "actual" | "current";
  const [h, setH] = useState<History | null>(null);
  const [back, setBack] = useState<History | null>(null);     // Return view: today's holdings valued back, for days before your records
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // What moved the line: hover (or scrub) a point for the stretch since the chart's start; drag (or hold, then
  // slide) for any stretch. `from` is where the drag began.
  const [from, setFrom] = useState<number | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const hold = useRef<{ timer: number; x: number; armed: boolean } | null>(null);
  const atNow = useRef<number | null>(null);
  atNow.current = at;
  const [bench, setBenchState] = useState<string | null>(readBench);
  const [other, setOther] = useState<string | null>(null);      // the "Other ticker" box, while typing
  const [benchBars, setBenchBars] = useState<{ key: string; bars: { t: number; p: number }[] | null; off?: number; err?: string } | null>(null);
  const setBench = (t: string | null) => {
    setBenchState(t); setOther(null);
    try { if (t) localStorage.setItem(BENCH_KEY, t); else localStorage.removeItem(BENCH_KEY); } catch { /* private mode */ }
  };

  useEffect(() => {
    let alive = true;
    setLoading(true);
    // The Return view also asks for today's holdings valued back: it fills the days before your first record.
    Promise.all([api.history(range, mode), mode === "actual" ? api.history(range, "current").catch(() => null) : null])
      .then(([r, b]) => { if (alive) { setH(r); setBack(b); setErr(null); } })
      .catch((e) => { if (alive) { setErr(String(e.message || e)); setH(null); setBack(null); } })   // never the old range's line under the new one
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [range, mode, refreshKey]);

  const ret = view === "return";
  const joinedRet = useMemo(() => (ret && h?.mode === "actual" ? returnLine(h, back) : null), [ret, h, back]);
  const recordsFrom = joinedRet?.recordsFrom ?? null;
  // Return view: `pct` is the line from your records, `pctEst` the estimate before them (the two meet on the first record day).
  const pts = useMemo(() => {
    if (!joinedRet) return (h?.points ?? []).map((p) => ({ ...p, est: false, pct: undefined as number | undefined, pctEst: undefined as number | undefined }));
    const all = joinedRet.points;
    return all.map((p, i) => ({ ...p, est: !!p.est, pct: p.est ? undefined : p.ret * 100,
                                 pctEst: p.est || (i > 0 && all[i - 1].est) ? p.ret * 100 : undefined }));
  }, [h, joinedRet]);
  const allEst = pts.length > 0 && pts.every((p) => p.est);
  const start = pts[0]?.date;
  const benchKey = ret && bench && start ? `${bench}|${start}|${refreshKey}` : null;
  useEffect(() => {
    if (!benchKey || !bench || !start || benchBars?.key === benchKey) return;
    let alive = true;
    api.stockSeries(bench, spanSince(start))
      .then((s) => { if (alive) setBenchBars({ key: benchKey, bars: s.points.filter((x) => !x.ext), off: s.utc_offset ?? 0 }); })
      .catch((e) => { if (alive) setBenchBars({ key: benchKey, bars: null, err: String((e as Error).message || e) }); });
    return () => { alive = false; };
  }, [benchKey, bench, start, benchBars?.key]);
  const benchPts = useMemo(() => (benchKey && benchBars?.key === benchKey && benchBars.bars ? benchLine(pts.map((p) => p.date), benchBars.bars, benchBars.off) : null),
                               [benchKey, benchBars, pts]);
  const data = useMemo(() => (benchPts ? pts.map((p, i) => ({ ...p, bench: benchPts[i] == null ? undefined : benchPts[i]! * 100 })) : pts), [pts, benchPts]);
  const benchEnd = benchPts?.[benchPts.length - 1] ?? null;
  const benchErr = benchKey && benchBars?.key === benchKey ? benchBars.err : undefined;
  const cur = h?.base_currency ?? "USD";
  const first = pts[0]?.value;
  const last = pts[pts.length - 1]?.value;
  const chg = first ? last / first - 1 : null;
  // Labels follow the dates actually shown: a chart that starts at a recent first buy covers days, not years.
  const shown = pts.length > 1 ? (Date.parse(pts[pts.length - 1].date) - Date.parse(pts[0].date)) / 864e5 : 0;
  const sparse = pts.length <= 12;
  // "Oct 2025", not "Oct 25" (which reads as a day). Dates are read as calendar days, not shifted by time zone.
  const day = (d: string) => new Date(`${d}T12:00:00`);
  const tick = (d: string) => axisDate(d, Math.max(shown, 9));
  const wanted: Record<string, number> = { "1M": 30, "3M": 91, "6M": 182, "1Y": 365, "3Y": 1095, "5Y": 1826, MAX: 3650 };
  const cut = pts.length > 1 && (wanted[range] ?? spanDays(range) ?? 0) > shown + 21;        // three weeks short or more: say why
  const by = h?.started_by ?? [];
  const gone = h?.missing ?? [];
  const joined = (h?.joined ?? []).filter((j) => pts.length && j.from > pts[0].date);
  const idxOf = (st: { activeTooltipIndex?: unknown } | null | undefined) => {
    const i = Number(st?.activeTooltipIndex);
    return Number.isInteger(i) && i >= 0 && i < pts.length ? i : null;
  };
  const span = !ret && from != null && at != null && from !== at ? [Math.min(from, at), Math.max(from, at)] as const : null;
  const endDrag = () => { if (hold.current) window.clearTimeout(hold.current.timer); hold.current = null; setFrom(null); };

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>{ret ? "Your return" : "Value over time"}</h2>
          {ret ? (
          <p className="sub" style={{ margin: 0 }}>
            What you held each day · your own buys and sells left out (time-weighted) · prices and currencies only, no fees or dividends
            {pts.length > 1 && pts[pts.length - 1].ret != null && <> · <span className={tone(pts[pts.length - 1].ret!)}>{pct(pts[pts.length - 1].ret!)}</span> since {shortDay(pts[0].date, true)}</>}
            {recordsFrom && <> · <span className="hv-est-key" aria-hidden /> before {shortDay(recordsFrom, true)} (your first record) the app doesn't know what you held, so the dashed part is today's holdings valued back: an estimate</>}
            {allEst && <> · <span className="hv-est-key" aria-hidden /> your records give no line for this range, so this is today's holdings valued back: an estimate</>}
            {bench && benchEnd != null && <> · <span className="hv-bench-key" style={{ background: BENCH_COLOR }} aria-hidden /> {benchName(bench)} <span className={tone(benchEnd)}>{pct(benchEnd)}</span> (its own price, in its own currency, no dividends)</>}
            {bench && benchErr && <> · {benchName(bench)} could not be loaded: {benchErr}</>}
          </p>) : (
          <p className="sub" style={{ margin: 0 }}>
            Today's holdings, valued back in time · excludes cash
            {chg != null && <> · <span className={tone(chg)} title={mode === "actual" ? "Change in the value held, so it includes what you bought and sold in this period" : undefined}>{pct(chg)}</span> {mode === "actual" ? "value change (incl. buys and sells)" : "this period"}</>}
            {cut && <> · starts {day(pts[0].date).toLocaleDateString("en-US", { month: "short", year: "numeric" })}{by.length
              ? `: ${by.slice(0, 3).join(", ")}${by.length > 3 ? ` and ${by.length - 3} more` : ""} ${by.length === 1 ? "has" : "have"} no prices before that`
              : mode === "actual" ? ", at your first buy" : ", the oldest prices your holdings have"}</>}
            {joined.length > 0 && <> · {joined.slice(0, 3).map((j) => `${j.ticker} from ${day(j.from).toLocaleDateString("en-US", { month: "short", year: "numeric" })}`).join(", ")}
              {joined.length > 3 ? ` and ${joined.length - 3} more` : ""}: before that the line follows your other holdings</>}
          </p>)}
          {gone.length > 0 && <p className="small warn-text" style={{ margin: "4px 0 0" }}>No past prices loaded for {gone.slice(0, 3).join(", ")}{gone.length > 3 ? ` and ${gone.length - 3} more` : ""}: the line is drawn without {gone.length === 1 ? "it" : "them"}.</p>}
        </div>
        <div className="row" style={{ flex: "0 1 auto", gap: 8, minWidth: 0 }}>
          <div className="seg" role="group" aria-label="Chart">
            <button type="button" className={ret ? "" : "on"} aria-pressed={!ret} onClick={() => pickView("value")} title="Today's holdings, valued back in time">Value</button>
            <button type="button" className={ret ? "on" : ""} aria-pressed={ret} onClick={() => pickView("return")} title="What you held each day, your own buys and sells left out">Return</button>
          </div>
          {ret && (bench == null && other == null
            ? <button type="button" className="btn sm" onClick={() => setBench(BENCHES[0][0])} title="Draw an index or any ticker on the same chart">+ Compare</button>
            : other != null
              ? <form className="bench-pick" onSubmit={(e) => { e.preventDefault(); const t = other.trim().toUpperCase(); if (/^[A-Z0-9.\-=^]{1,24}$/.test(t)) setBench(t); }}>
                  <input aria-label="Ticker to compare with" value={other} onChange={(e) => setOther(e.target.value)} placeholder="e.g. QQQ" autoFocus
                         onKeyDown={(e) => { if (e.key === "Escape") setOther(null); }} />
                  <button type="submit" className="btn sm">Add</button>
                  <button type="button" className="btn sm ghost" onClick={() => setOther(null)} aria-label="Back to the list" title="Back to the list">←</button>
                </form>
              : <span className="bench-pick">
                  <select aria-label="Compare with" value={bench ?? ""} onChange={(e) => (e.target.value === "?" ? setOther("") : setBench(e.target.value))}>
                    {BENCHES.map(([t, n]) => <option key={t} value={t}>vs {n}</option>)}
                    {bench && !BENCHES.some(([t]) => t === bench) && <option value={bench}>vs {bench}</option>}
                    <option value="?">Other ticker…</option>
                  </select>
                  <button type="button" className="btn sm ghost" onClick={() => setBench(null)} aria-label="Stop comparing" title="Stop comparing">✕</button>
                </span>)}
          <RangePicker ranges={RANGES} value={range} onChange={(r) => onChange(r, chosen)} />
        </div>
      </div>
      {err && <div className="err">{err}</div>}
      <div className="hv-chart" style={{ height: 260, opacity: loading ? 0.5 : 1 }}
           onTouchStart={(e) => {           // hold still a moment, then slide: a stretch (a quick slide is a point, as on the PC)
             const x = e.touches[0]?.clientX ?? 0;
             if (hold.current) window.clearTimeout(hold.current.timer);
             hold.current = { x, armed: false, timer: window.setTimeout(() => { if (hold.current) { hold.current.armed = true; setFrom(atNow.current); } }, 380) };
           }}
           onTouchMove={(e) => { const hc = hold.current; if (hc && !hc.armed && Math.abs((e.touches[0]?.clientX ?? hc.x) - hc.x) > 8) { window.clearTimeout(hc.timer); hold.current = null; } }}
           onTouchEnd={endDrag} onTouchCancel={endDrag}
           onMouseDown={(e) => e.preventDefault()}>{/* a drag must not focus the chart (focus jumps its tooltip to the first point) */}
        {pts.length > 1 ? (
          <ResponsiveContainer>
            <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
                       onMouseDown={(st) => setFrom(idxOf(st))} onMouseUp={() => setFrom(null)}
                       onMouseMove={(st) => setAt(idxOf(st))} onTouchMove={(st) => { const i = idxOf(st); setAt(i); if (hold.current?.armed && from == null) setFrom(i); }}
                       onMouseLeave={() => { setFrom(null); setAt(null); }}>
              <defs>
                <linearGradient id="hv" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#3987e5" stopOpacity={0.18} />
                  <stop offset="100%" stopColor="#3987e5" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="date" tick={{ fill: "var(--muted)", fontSize: 11 }} tickLine={false}
                     axisLine={{ stroke: "var(--axis)" }} minTickGap={48}
                     tickFormatter={tick} />
              <YAxis tick={{ fill: "var(--muted)", fontSize: 11 }} tickLine={false} axisLine={false} width={64}
                     domain={["auto", "auto"]} tickFormatter={(v: number) => (ret ? `${Math.round(v * 10) / 10}%` : money(v, cur, true).replace(/\.00$/, ""))} />
              {ret && <ReferenceLine y={0} stroke="var(--axis)" />}
              {span && <ReferenceArea x1={pts[span[0]].date} x2={pts[span[1]].date} fill="var(--accent)" fillOpacity={0.1} stroke="none" ifOverflow="hidden" />}
              <Tooltip cursor={{ stroke: "var(--axis)" }} isAnimationActive={false} content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const i = pts.findIndex((p) => p.date === payload[0].payload.date);
                if (ret) {
                  const r = pts[i]?.ret ?? null;
                  return (
                    <div className="chart-tip">
                      <div className="t">{tipDate(payload[0].payload.date)}</div>
                      <div className="v"><span className={tone(r)}>{pct(r)}</span> <span className="muted small">since {shortDay(pts[0].date, true)}</span></div>
                      {bench && benchPts?.[i] != null && <div className="small"><span style={{ color: BENCH_COLOR }}>{benchName(bench)}</span> <span className={tone(benchPts[i]!)}>{pct(benchPts[i]!)}</span></div>}
                      <div className="muted small">{pts[i]?.est ? "Estimate: before your records, today's holdings valued back" : `Value then: ${money(pts[i]?.value ?? 0, cur)}`}</div>
                    </div>
                  );
                }
                const [a, b] = span ?? [0, i];
                const moves = i > 0 || span ? periodMoves(h, a, b) : null;
                const d = b > a ? pts[b].value - pts[a].value : null;
                return (
                  <div className="chart-tip">
                    <div className="t">{span ? `${shortDay(pts[a].date, true)} → ${shortDay(pts[b].date, true)}` : tipDate(payload[0].payload.date)}</div>
                    <div className="v">{span ? money(pts[b].value, cur) : money(payload[0].value as number, cur)}
                      {d != null && <span className={`hv-d ${tone(d)}`}>{signedShort(d, cur)}</span>}</div>
                    {moves && moves.length > 0 && (
                      <div className="hv-moves">{moves.slice(0, 3).map((m) => (
                        <span key={m.ticker} className="hv-chip"><b>{m.ticker}</b> <span className={tone(m.gain)}>{signedShort(m.gain, cur)}</span></span>
                      ))}</div>
                    )}
                  </div>
                );
              }} />
              <Area type={sparse ? "linear" : "monotone"} dataKey={ret ? "pct" : "value"} stroke="#3987e5" strokeWidth={2} fill="url(#hv)"
                    dot={sparse ? { r: 3, fill: "#3987e5", strokeWidth: 0 } : false} activeDot={{ r: 4, stroke: "var(--surface)", strokeWidth: 2 }} isAnimationActive={false} />
              {ret && pts.some((p) => p.est) && (
                <Area type={sparse ? "linear" : "monotone"} dataKey="pctEst" stroke="#3987e5" strokeOpacity={0.7} strokeWidth={2} strokeDasharray="5 4"
                      fill="url(#hv)" fillOpacity={0.5} dot={false} activeDot={{ r: 4, stroke: "var(--surface)", strokeWidth: 2 }} isAnimationActive={false} />
              )}
              {ret && benchPts && (
                <Area type={sparse ? "linear" : "monotone"} dataKey="bench" stroke={BENCH_COLOR} strokeWidth={1.5} fill="none" dot={false}
                      activeDot={{ r: 3, stroke: "var(--surface)", strokeWidth: 2 }} isAnimationActive={false} connectNulls />
              )}
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <div className="empty small">{loading ? "Loading history…" : mode === "actual" ? (
            <>Not enough history yet: your holdings have no earlier buy dates.<br />
              <button className="btn sm" style={{ marginTop: 10 }} onClick={() => pickView("value")}>Show today's holdings over time</button></>
          ) : "No price history for these holdings yet."}</div>
        )}
      </div>
    </div>
  );
}
