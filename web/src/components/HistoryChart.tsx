import { useEffect, useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type History } from "../api";
import { money, pct, tone } from "../format";

const RANGES = ["1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y", "MAX"];

/** `noPast`: no holding has a buy date before today (e.g. just imported), so "what you actually held"
 *  would be empty: the chart shows today's holdings over time instead, and says so. */
export function HistoryChart({ range, mode: chosen, onChange, refreshKey, noPast = false }: {
  range: string; mode: "actual" | "current"; refreshKey: number; noPast?: boolean;
  onChange: (range: string, mode: "actual" | "current") => void;
}) {
  const mode = noPast ? "current" : chosen;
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
  const spanDays = pts.length > 1 ? (Date.parse(pts[pts.length - 1].date) - Date.parse(pts[0].date)) / 864e5 : 0;
  const short = spanDays <= 120, sparse = pts.length <= 12;
  const tick = (d: string) => new Date(d).toLocaleDateString("en-US", short ? { month: "short", day: "numeric" } : { month: "short", year: "2-digit" });
  const wanted: Record<string, number> = { "1M": 30, "3M": 91, "6M": 182, "1Y": 365, "3Y": 1095, "5Y": 1826, MAX: 3650 };
  const cut = mode === "actual" && pts.length > 1 && (wanted[range] ?? 0) > spanDays * 1.5 + 10;

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>Value over time</h2>
          <p className="sub" style={{ margin: 0 }}>
            {noPast ? "Today's holdings, valued back in time (no earlier buy dates yet)" : mode === "actual" ? "What you actually held each day" : "Today's holdings, valued back in time"} · excludes cash
            {chg != null && <> · <span className={tone(chg)} title={mode === "actual" ? "Change in the value held, so it includes what you bought and sold in this period" : undefined}>{pct(chg)}</span> {mode === "actual" ? "value change (incl. buys and sells)" : "this period"}</>}
            {cut && <> · starts at your first buy, {new Date(pts[0].date).toLocaleDateString("en-US", { dateStyle: "medium" })}</>}
          </p>
        </div>
        <div className="row" style={{ flex: "0 1 auto", gap: 8, minWidth: 0 }}>
          <div className="seg">
            {(["actual", "current"] as const).map((m) => (
              <button key={m} className={mode === m ? "on" : ""} disabled={noPast && m === "actual"}
                      title={noPast && m === "actual" ? "Add buy dates to your holdings to see this" : undefined} onClick={() => onChange(range, m)}>
                {m === "actual" ? "Actual" : "Current holdings"}
              </button>
            ))}
          </div>
          <div className="seg">
            {RANGES.map((r) => (
              <button key={r} className={range === r ? "on" : ""} onClick={() => onChange(r, mode)}>{r}</button>
            ))}
          </div>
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
                    <div className="t">{new Date(payload[0].payload.date).toLocaleDateString("en-US", { dateStyle: "medium" })}</div>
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
