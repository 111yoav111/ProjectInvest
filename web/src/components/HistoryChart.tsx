import { useEffect, useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type History } from "../api";
import { axisDate, money, pct, spanDays, tipDate, tone } from "../format";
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
      <div style={{ height: 260, opacity: loading ? 0.5 : 1 }}>
        {pts.length > 1 ? (
          <ResponsiveContainer>
            <AreaChart data={pts} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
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
              <Tooltip cursor={{ stroke: "var(--axis)" }} content={({ active, payload }) =>
                active && payload?.length ? (
                  <div className="chart-tip">
                    <div className="t">{tipDate(payload[0].payload.date)}</div>
                    <div className="v">{money(payload[0].value as number, cur)}</div>
                  </div>
                ) : null} />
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
