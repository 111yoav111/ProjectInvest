import { useEffect, useRef, useState } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type History } from "../api";
import { axisDate, money, pct, shortDay, signedShort, spanDays, tipDate, tone } from "../format";
import { periodMoves } from "../moves";
import { RangePicker } from "./RangePicker";

const RANGES = ["1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y", "MAX"];

/** `noPast`: no holding has a buy date before today (e.g. just imported), so "what you actually held"
 *  would be empty: the chart shows today's holdings over time instead, and says so. */
export function HistoryChart({ range, mode: chosen, onChange, refreshKey, noPast = false }: {
  range: string; mode: "actual" | "current"; refreshKey: number; noPast?: boolean;
  onChange: (range: string, mode: "actual" | "current") => void;
}) {
  void chosen; void noPast;
  const mode = "current" as "actual" | "current";      // one view: today's holdings, valued back in time
  const [h, setH] = useState<History | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // What moved the line: hover (or scrub) a point for the stretch since the chart's start; drag (or hold, then
  // slide) for any stretch. `from` is where the drag began.
  const [from, setFrom] = useState<number | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const hold = useRef<{ timer: number; x: number; armed: boolean } | null>(null);
  const atNow = useRef<number | null>(null);
  atNow.current = at;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.history(range, mode)
      .then((r) => { if (alive) { setH(r); setErr(null); } })
      .catch((e) => alive && setErr(String(e.message || e)))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [range, mode, refreshKey]);

  const pts = h?.points ?? [];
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
  const joined = (h?.joined ?? []).filter((j) => pts.length && j.from > pts[0].date);
  const idxOf = (st: { activeTooltipIndex?: unknown } | null | undefined) => {
    const i = Number(st?.activeTooltipIndex);
    return Number.isInteger(i) && i >= 0 && i < pts.length ? i : null;
  };
  const span = from != null && at != null && from !== at ? [Math.min(from, at), Math.max(from, at)] as const : null;
  const endDrag = () => { if (hold.current) window.clearTimeout(hold.current.timer); hold.current = null; setFrom(null); };

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>Value over time</h2>
          <p className="sub" style={{ margin: 0 }}>
            Today's holdings, valued back in time · excludes cash
            {chg != null && <> · <span className={tone(chg)} title={mode === "actual" ? "Change in the value held, so it includes what you bought and sold in this period" : undefined}>{pct(chg)}</span> {mode === "actual" ? "value change (incl. buys and sells)" : "this period"}</>}
            {cut && <> · starts {day(pts[0].date).toLocaleDateString("en-US", { month: "short", year: "numeric" })}{by.length
              ? `: ${by.slice(0, 3).join(", ")}${by.length > 3 ? ` and ${by.length - 3} more` : ""} ${by.length === 1 ? "has" : "have"} no prices before that`
              : mode === "actual" ? ", at your first buy" : ", the oldest prices your holdings have"}</>}
            {joined.length > 0 && <> · {joined.slice(0, 3).map((j) => `${j.ticker} from ${day(j.from).toLocaleDateString("en-US", { month: "short", year: "numeric" })}`).join(", ")}
              {joined.length > 3 ? ` and ${joined.length - 3} more` : ""}: before that the line follows your other holdings</>}
          </p>
        </div>
        <div className="row" style={{ flex: "0 1 auto", gap: 8, minWidth: 0 }}>
          <RangePicker ranges={RANGES} value={range} onChange={(r) => onChange(r, mode)} />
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
            <AreaChart data={pts} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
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
                     domain={["auto", "auto"]} tickFormatter={(v: number) => money(v, cur, true).replace(/\.00$/, "")} />
              {span && <ReferenceArea x1={pts[span[0]].date} x2={pts[span[1]].date} fill="var(--accent)" fillOpacity={0.1} stroke="none" ifOverflow="hidden" />}
              <Tooltip cursor={{ stroke: "var(--axis)" }} isAnimationActive={false} content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const i = pts.findIndex((p) => p.date === payload[0].payload.date);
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
              <Area type={sparse ? "linear" : "monotone"} dataKey="value" stroke="#3987e5" strokeWidth={2} fill="url(#hv)"
                    dot={sparse ? { r: 3, fill: "#3987e5", strokeWidth: 0 } : false} activeDot={{ r: 4, stroke: "var(--surface)", strokeWidth: 2 }} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <div className="empty small">{loading ? "Loading history…" : mode === "actual" ? (
            <>Not enough history yet: your holdings have no earlier buy dates.<br />
              <button className="btn sm" style={{ marginTop: 10 }} onClick={() => onChange(range, "current")}>Show today's holdings over time</button></>
          ) : "No price history for these holdings yet."}</div>
        )}
      </div>
    </div>
  );
}
