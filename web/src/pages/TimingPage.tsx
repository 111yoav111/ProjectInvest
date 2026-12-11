// "Timing": when during the trading day is a stock usually at its low?
// Numbers come from packages/intraday_timing (PC) or its on-phone port. This page
// only words them. Rule for the wording: a share of days is never shown without
// what chance alone would give, so a busy opening hour cannot pass for a cheap one.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Area, Bar, CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, getBackend, ServerBackend, type Holding, type Overnight, type PatternPage, type Timing, type TimingView } from "../api";
import { TickerInput } from "../components/Modals";
import { phoneUi } from "../device";

const LOW = "#3987e5", HIGH = "#d95926", TODAY = "#c98500";      // palette slots 1, 2, 4 (see format.ts)
const VIEWS: [TimingView, string, string][] = [["30m", "30 min", "60 days"], ["15m", "15 min", "60 days"], ["1h", "1 hour", "2 years"]];
const LAST_KEY = "pi.timing.last", VIEW_KEY = "pi.timing.view";
const pc0 = (x: number | null | undefined) => (x == null ? "—" : `${Math.round(x * 100)}%`);
const sgn = (x: number | null | undefined, d = 2) => (x == null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(d)}%`);
const pEq = (p: number | null | undefined) => (p == null ? "p unknown" : p < 0.001 ? "p < 0.001" : `p = ${p.toFixed(p < 0.01 ? 3 : 2)}`);
const axis = { tick: { fill: "var(--muted)", fontSize: 11 }, tickLine: false } as const;

export function TimingPage({ ticker, holdings, onPick, onOpenStock }: {
  ticker: string | null; holdings: Holding[]; onPick: (t: string) => void; onOpenStock: (t: string) => void;
}) {
  const [typed, setTyped] = useState("");
  const [view, setViewState] = useState<TimingView>(() => {
    try { const v = localStorage.getItem(VIEW_KEY); if (v === "15m" || v === "30m" || v === "1h") return v; } catch { /* private mode */ }
    return "30m";
  });
  const setView = (v: TimingView) => { setViewState(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };
  const [res, setRes] = useState<Timing | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const phone = phoneUi();

  // No ticker in the address: reopen the last one, else the biggest holding.
  useEffect(() => {
    if (ticker) { try { localStorage.setItem(LAST_KEY, ticker); } catch { /* private mode */ } return; }
    let last: string | null = null;
    try { last = localStorage.getItem(LAST_KEY); } catch { /* private mode */ }
    const first = last || [...holdings].sort((a, b) => b.value - a.value).find((h) => h.kind !== "crypto")?.ticker;
    if (!first) return;
    // Replace the address instead of adding to history (else Back lands here again and bounces forward),
    // and tell the app's hash router: replaceState fires no hashchange by itself.
    window.history.replaceState(window.history.state, "", `#/timing/${encodeURIComponent(first)}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }, [ticker]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ticker) return;
    let alive = true;
    setLoading(true); setErr(null);
    api.timing(ticker, view)
      .then((r) => { if (alive) { setRes(r); setLoading(false); } })
      .catch((e) => { if (alive) { setRes(null); setErr((e as Error).message); setLoading(false); } });
    return () => { alive = false; };
  }, [ticker, view]);

  const shown = res && res.ticker === ticker && res.view === view ? res : null;
  const patterns = ticker && !phone && getBackend() instanceof ServerBackend ? <Patterns ticker={ticker} /> : null;
  return (
    <div className="stack timing">
      <div className="card">
        <div className="card-head">
          <div>
            <h2>Timing</h2>
            <p className="sub" style={{ margin: 0 }}>At what time of day is a stock usually at its lowest? Compared day by day, and checked against chance.</p>
          </div>
          <div className="seg" role="tablist" aria-label="Bar size and history">
            {VIEWS.map(([v, bar, span]) => (
              <button key={v} className={view === v ? "on" : ""} aria-pressed={view === v} onClick={() => setView(v)} title={`${bar} steps over the last ${span}`}>{bar} · {span}</button>
            ))}
          </div>
        </div>
        <form className="row" style={{ alignItems: "flex-start" }} onSubmit={(e) => e.preventDefault()}>
          <TickerInput value={typed} onChange={setTyped} onPick={(t) => { setTyped(""); onPick(t); }} />
        </form>
        <p className="hint small muted" style={{ margin: "6px 0 0" }}>Type a company or symbol and press Enter, or tap a result.{ticker ? <> Showing: <b style={{ color: "var(--text)" }}>{ticker}</b>.</> : null}</p>
        {holdings.length > 0 && (
          <div className="chips" style={{ marginTop: 10 }}>
            {holdings.map((h) => <button key={h.ticker} className={`chip ${h.ticker === ticker ? "on" : ""}`} onClick={() => onPick(h.ticker)}>{h.ticker}</button>)}
          </div>
        )}
      </div>

      {err && <div className="err">{err}</div>}
      {!ticker && !holdings.length && <div className="card empty"><h2>Pick a stock</h2><p>Type a company name or symbol above.</p></div>}
      {ticker && loading && !shown && <div className="skeleton" style={{ height: 260 }} />}
      {ticker && shown && (shown.verdict.level === "insufficient"
        ? <><div className="card empty"><h2>Not enough history for {ticker}</h2><p>{shown.verdict.reason}. Try another bar size.</p></div>{patterns}</>
        : <Results r={shown} ticker={ticker} phone={phone} dim={loading} onOpenStock={onOpenStock} after={patterns} />)}
      {ticker && !shown && !loading && patterns}
    </div>
  );
}

function Results({ r, ticker, phone, dim, onOpenStock, after }: { r: Timing; ticker: string; phone: boolean; dim: boolean; onOpenStock: (t: string) => void;
                   after?: ReactNode }) {
  const mc = r.most_common, h = r.headline, v = r.verdict, ho = r.holdout;
  const tend = v.level === "tendency", weak = v.level === "weak";
  // The window the page talks about: the one that beat chance when there is a tendency, else the most common one.
  const w = tend || weak ? h : mc;
  const chip = tend ? ["Real tendency", "up"] : weak ? ["Weak hint", "warn"] : ["No reliable pattern", "flat"];
  const data = useMemo(() => r.slots.map((s, i) => ({
    i, label: s.label, low: +(s.low_share * 100).toFixed(1), high: +(s.high_share * 100).toFixed(1),
    lowChance: +(s.low_chance * 100).toFixed(1), rel: s.vs_day_avg_pct, band: [s.p25_pct, s.p75_pct] as [number, number],
    wide: [s.from_open_pct[0], s.from_open_pct[4]] as [number, number], mid: [s.from_open_pct[1], s.from_open_pct[3]] as [number, number],
    median: s.from_open_pct[2], today: r.today && i < r.today.bars ? r.today.from_open_pct[i] : null, cheaper: s.cheaper_share, t: s.t,
  })), [r]);
  const tick = phone ? Math.max(1, Math.ceil(r.n_slots / 5)) - 1 : Math.max(0, Math.ceil(r.n_slots / 9) - 1);
  const band = { x1: r.labels[w.slot_from], x2: r.labels[w.slot_to - 1] };

  return (
    <div className="stack" style={{ opacity: dim ? 0.55 : 1 }}>
      {/* ---------- the answer ---------- */}
      <div className="card glow">
        <div className="card-head">
          <div>
            <button className="link" onClick={() => onOpenStock(ticker)} title="Open the stock page"><b style={{ fontSize: 15 }}>{ticker}</b> ↗</button>
            <div className="muted small">{r.days} trading days · {r.from} → {r.to} · {r.slot_minutes}-minute steps · exchange time{r.timezone ? ` (${r.timezone})` : ""}</div>
          </div>
          <span className={`verdict-chip ${chip[1]}`}>{chip[0]}</span>
        </div>
        <p className="timing-answer">
          On <b>{pc0(w.share)}</b> of days, the lowest price came between <b>{w.start}</b> and <b>{w.end}</b>.
        </p>
        <div className="timing-facts">
          <Fact label="Low in this window" value={pc0(w.share)} note={`${w.count} of ${w.days} days`} color={LOW} />
          <Fact label="By chance alone" value={pc0(w.chance)} note="same swings, no habit" />
          <Fact label="High in this window" value={pc0(w.high_share)} note="how often the day's top was here" color={HIGH} />
        </div>
        <p className="timing-why">
          {tend && <>The low lands here far more often than chance: <b>{pc0(h.share)}</b> against <b>{pc0(h.chance)}</b> for a market with the same swings and no habit
            ({pEq(h.p)}, already corrected for having tried every window). It also held on the newest {ho.test_days} days, which were not used to find it:
            {" "}{pc0(ho.window?.share)} against {pc0(ho.window?.chance)} by chance. History can still change, so treat it as a tendency, not a promise.</>}
          {weak && <>There is a hint, not a pattern: <b>{pc0(h.share)}</b> against <b>{pc0(h.chance)}</b> by chance ({pEq(h.p)}, corrected for trying every window)
            {v.holdout_confirms ? ", and the newest days lean the same way." : `, but the newest ${ho.test_days} days do not confirm it.`} Not enough to plan a purchase around.</>}
          {!tend && !weak && <>{pc0(mc.share)} sounds like a pattern, but a market with the same swings and no habit would put the low here on {pc0(mc.chance)} of days.
            {mc.high_share != null && mc.high_share >= mc.share - 0.12 ? <> The day's <b>high</b> also falls here on {pc0(mc.high_share)} of days: this is when {ticker} moves the most, not when it is cheap.</> : null}
            {" "}No window beat chance (best: {h.start}–{h.end}, {pEq(h.p)}).</>}
        </p>
      </div>

      {/* pattern history (PC): what followed periods shaped like this one, right after the answer */}
      {after}
      {r.overnight && r.overnight.level !== "insufficient" && <OvernightCard o={r.overnight} ticker={ticker} phone={phone} />}

      {/* ---------- when lows and highs happened ---------- */}
      <div className="card">
        <h2>When the day's low and high happened</h2>
        <p className="sub">Share of days, by time. Grey line: where the low would fall by chance. Bars above the line are the interesting ones.</p>
        <div style={{ height: phone ? 220 : 260 }}>
          <ResponsiveContainer>
            <ComposedChart data={data} margin={{ top: 8, right: 18, bottom: 0, left: 0 }} barGap={1}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="label" {...axis} axisLine={{ stroke: "var(--axis)" }} interval={tick} />
              <YAxis {...axis} axisLine={false} width={40} tickFormatter={(x: number) => `${x}%`} />
              <ReferenceArea x1={band.x1} x2={band.x2} fill={LOW} fillOpacity={0.07} stroke="none" />
              <Tooltip cursor={{ fill: "rgba(255,255,255,0.04)" }} content={({ active, payload }) => active && payload?.length ? (
                <div className="chart-tip">
                  <div className="t">{payload[0].payload.label}</div>
                  <div><span className="dot" style={{ background: LOW }} />Low here on <b>{payload[0].payload.low}%</b> of days</div>
                  <div><span className="dot" style={{ background: HIGH }} />High here on <b>{payload[0].payload.high}%</b></div>
                  <div className="t">By chance: {payload[0].payload.lowChance}%</div>
                </div>) : null} />
              <Bar dataKey="low" fill={LOW} radius={[3, 3, 0, 0]} isAnimationActive={false} />
              <Bar dataKey="high" fill={HIGH} radius={[3, 3, 0, 0]} isAnimationActive={false} />
              <Line dataKey="lowChance" stroke="var(--text-2)" strokeWidth={1.5} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <Legend items={[[LOW, "Day's low"], [HIGH, "Day's high"], ["var(--text-2)", "Low by chance", true]]} />
      </div>

      <div className={phone ? "stack" : "grid grid-2"}>
        {/* ---------- typical price by time ---------- */}
        <div className="card">
          <h2>Price by time of day</h2>
          <p className="sub">Average price at each time, against that day's average price. Below zero = cheaper than the day's average. Band: the middle half of days.</p>
          <div style={{ height: 220 }}>
            <ResponsiveContainer>
              <ComposedChart data={data} margin={{ top: 8, right: 18, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="label" {...axis} axisLine={{ stroke: "var(--axis)" }} interval={tick} />
                <YAxis {...axis} axisLine={false} width={48} tickFormatter={(x: number) => `${x}%`} domain={["auto", "auto"]} />
                <ReferenceLine y={0} stroke="var(--axis)" />
                <Tooltip cursor={{ stroke: "var(--axis)" }} content={({ active, payload }) => active && payload?.length ? (
                  <div className="chart-tip">
                    <div className="t">Buying at {payload[0].payload.label}</div>
                    <div className="v">{sgn(payload[0].payload.rel)} vs the day's average</div>
                    <div className="t">cheaper than average on {pc0(payload[0].payload.cheaper)} of days</div>
                  </div>) : null} />
                <Area dataKey="band" stroke="none" fill={LOW} fillOpacity={0.14} isAnimationActive={false} />
                <Line dataKey="rel" stroke={LOW} strokeWidth={2} dot={{ r: 2, fill: LOW }} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <p className="small muted" style={{ margin: "8px 0 0" }}>
            Cheapest on average: <b style={{ color: "var(--text)" }}>{r.entry.slot}</b>, {sgn(r.entry.vs_day_avg_pct)} against the day's average, cheaper on {pc0(r.entry.cheaper_share)} of days.{" "}
            {v.entry_level === "tendency" ? `That is unlikely to be luck (${pEq(r.entry.p)}) and it held on the newest days.`
              : v.entry_level === "weak" ? `A hint at most (${pEq(r.entry.p)}).`
              : `That small a gap is what chance produces (${pEq(r.entry.p)}).`}
          </p>
        </div>

        {/* ---------- today vs typical ---------- */}
        <div className="card">
          <h2>{r.today ? "Today against a typical day" : "A typical day, from the open"}</h2>
          <p className="sub">Move since the open. Dark band: the middle half of past days. Light band: 8 days out of 10.{r.today ? " Line: today so far." : ""}</p>
          <div style={{ height: 220 }}>
            <ResponsiveContainer>
              <ComposedChart data={data} margin={{ top: 8, right: 18, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="label" {...axis} axisLine={{ stroke: "var(--axis)" }} interval={tick} />
                <YAxis {...axis} axisLine={false} width={48} tickFormatter={(x: number) => `${x}%`} domain={["auto", "auto"]} />
                <ReferenceLine y={0} stroke="var(--axis)" />
                <Tooltip cursor={{ stroke: "var(--axis)" }} content={({ active, payload }) => active && payload?.length ? (
                  <div className="chart-tip">
                    <div className="t">{payload[0].payload.label}</div>
                    {payload[0].payload.today != null && <div className="v">Today {sgn(payload[0].payload.today)}</div>}
                    <div className="t">Typical: {sgn(payload[0].payload.mid[0])} to {sgn(payload[0].payload.mid[1])}</div>
                  </div>) : null} />
                <Area dataKey="wide" stroke="none" fill="var(--text-2)" fillOpacity={0.08} isAnimationActive={false} />
                <Area dataKey="mid" stroke="none" fill="var(--text-2)" fillOpacity={0.14} isAnimationActive={false} />
                <Line dataKey="median" stroke="var(--muted)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                {r.today && <Line dataKey="today" stroke={TODAY} strokeWidth={2.5} dot={{ r: 2, fill: TODAY }} connectNulls={false} isAnimationActive={false} />}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          {r.today && <p className="small muted" style={{ margin: "8px 0 0" }}>Today ({r.today.date}): {sgn(r.today.last_pct)} since the open · low so far at {r.today.low_so_far} · high so far at {r.today.high_so_far}.</p>}
        </div>
      </div>

      <DayGrid r={r} rows={phone ? 20 : 30} compact={phone} />

      {/* ---------- every entry time ---------- */}
      <details className="card">
        <summary><b>Every entry time, side by side</b> <span className="muted small">if you bought at the same time each day</span></summary>
        <div className="table-wrap" style={{ marginTop: 10 }}>
          <table className="compact-table">
            <thead><tr><th>Time</th><th>Low was here</th><th>By chance</th><th>High was here</th><th>Price vs day's average</th><th>Cheaper than average</th></tr></thead>
            <tbody>
              {r.slots.map((s) => (
                <tr key={s.label}>
                  <td>{s.label}–{s.end}</td><td>{pc0(s.low_share)}</td><td className="muted">{pc0(s.low_chance)}</td><td>{pc0(s.high_share)}</td>
                  <td>{sgn(s.vs_day_avg_pct)} <span className="muted small">±{s.se_pct.toFixed(2)}</span></td><td>{pc0(s.cheaper_share)} of days</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <details className="card">
        <summary><b>How this is checked</b> <span className="muted small">why you can trust the label</span></summary>
        <ol className="small" style={{ color: "var(--text-2)", margin: "10px 0 0", paddingLeft: 18, lineHeight: 1.6 }}>
          <li><b>Chance that keeps the clock.</b> Stocks swing most right after the open, so the day's low <i>and</i> high land there in every stock. The baseline replays each real day
            with the same bar sizes at the same times but a random direction, {r.n_sims.toLocaleString()} times. Only a real habit of dipping at a certain time beats it.</li>
          <li><b>No cherry-picking.</b> Every window of 1 to 3 hours is tried; the p-value compares the best one with the best window of each random replay, so the search itself is paid for.</li>
          <li><b>Unseen days.</b> The window is chosen on the older {ho.train_days} days and must hold on the newest {ho.test_days}.
            {ho.window ? ` Here: ${ho.window.start}–${ho.window.end}, low there on ${pc0(ho.window.share)} of the unseen days against ${pc0(ho.window.chance)} by chance (${pEq(ho.window.p)}).` : ""}</li>
          <li>"Real tendency" needs all of it: p under 0.05, at least 5 points above chance, and confirmed on the unseen days. About 1 pattern-free stock in 40 still gets the label by luck.</li>
          <li><b>Close or next morning</b> is one question asked once, on about five years of daily prices: "real tendency" there needs p under 0.01, at least 0.03% a night, and the newest 40% of nights agreeing.</li>
          <li>Older half vs newer half, same window ({h.start}–{h.end}): {pc0(r.halves[0].share)} then {pc0(r.halves[1].share)}.</li>
        </ol>
        <p className="small muted" style={{ marginBottom: 0 }}>Data: {r.source}{r.dropped_days ? ` · ${r.dropped_days} half or incomplete days left out` : ""}. A description of the past, not a forecast and not financial advice.</p>
      </details>
    </div>
  );
}

const NIGHT = "#9085e9", DAY = "#c98500";       // palette slots 7 and 4

/** Buy near the close, or wait for the morning? Close -> next open against open -> close, over years of daily prices. */
function OvernightCard({ o, ticker, phone }: { o: Overnight; ticker: string; phone: boolean }) {
  const tend = o.level === "tendency", weak = o.level === "weak", up = o.direction === "up";
  const chip = tend ? ["Real tendency", "up"] : weak ? ["Weak hint", "warn"] : ["No reliable difference", "flat"];
  const years = (o.years ?? []).map((y) => ({ year: y.year, night: y.night_total_pct, day: y.day_total_pct }));
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>Close, or the next morning?</h2>
          <p className="sub" style={{ margin: 0 }}>Overnight (close → next open) against daytime (open → close) · {o.nights.toLocaleString()} nights, {o.from} → {o.to}</p>
        </div>
        <span className={`verdict-chip ${chip[1]}`}>{chip[0]}</span>
      </div>
      <p className="timing-answer" style={{ fontSize: phone ? 17 : 19 }}>
        On <b>{pc0(o.night_up_share)}</b> of nights, {ticker} opened <b>{up ? "higher" : "lower"}</b> than it had closed: <b>{sgn(o.night_pct, 3)}</b> a night on average.
      </p>
      <div className="timing-facts">
        <Fact label="Overnight, average" value={sgn(o.night_pct, 3)} note={`all nights together: ${sgn(o.night_total_pct, 0)}`} color={NIGHT} />
        <Fact label="Daytime, average" value={sgn(o.day_pct, 3)} note={`all days together: ${sgn(o.day_total_pct, 0)}`} color={DAY} />
        <Fact label="Newest nights only" value={sgn(o.newer?.night_pct, 3)} note={`the last ${o.newer?.nights ?? 0} nights, checked separately`} />
      </div>
      <p className="timing-why">
        {tend && (up
          ? <>Over these years, buying near the close has been cheaper than waiting for the next morning's open, and the gap is unlikely to be luck ({pEq(o.p)}). The newest {o.newer?.nights} nights show it too. It is an average: on {pc0(1 - (o.night_up_share ?? 0))} of nights the open was lower.</>
          : <>Over these years the stock has tended to open lower than it closed, so the morning open has been the cheaper moment ({pEq(o.p)}), and the newest {o.newer?.nights} nights show it too. It is an average, not a rule for any single night.</>)}
        {weak && <>The overnight move leans {up ? "up" : "down"} ({pEq(o.p)}), but {o.confirmed ? "it is too small or too recent to rely on" : "the newest nights do not clearly confirm it"}. Treat it as a hint.</>}
        {!tend && !weak && <>The average overnight move ({sgn(o.night_pct, 3)}) is within what chance produces ({pEq(o.p)}): no reliable difference between buying at the close and at the next open.</>}
        {" "}One overnight gap of {sgn(o.night_pct, 3)} is small next to a normal day's swing; it matters most if you buy regularly.
      </p>
      {years.length > 1 && (
        <>
          <div style={{ height: 180, marginTop: 12 }}>
            <ResponsiveContainer>
              <ComposedChart data={years} margin={{ top: 8, right: 18, bottom: 0, left: 0 }} barGap={2}>
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="year" {...axis} axisLine={{ stroke: "var(--axis)" }} />
                <YAxis {...axis} axisLine={false} width={48} tickFormatter={(x: number) => `${x}%`} />
                <ReferenceLine y={0} stroke="var(--axis)" />
                <Tooltip cursor={{ fill: "rgba(255,255,255,0.04)" }} content={({ active, payload }) => active && payload?.length ? (
                  <div className="chart-tip">
                    <div className="t">{payload[0].payload.year}</div>
                    <div><span className="dot" style={{ background: NIGHT }} />All nights: <b>{sgn(payload[0].payload.night, 1)}</b></div>
                    <div><span className="dot" style={{ background: DAY }} />All days: <b>{sgn(payload[0].payload.day, 1)}</b></div>
                  </div>) : null} />
                <Bar dataKey="night" fill={NIGHT} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                <Bar dataKey="day" fill={DAY} radius={[3, 3, 0, 0]} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <Legend items={[[NIGHT, "Return earned overnight, per year"], [DAY, "Return earned during the day"]]} />
        </>
      )}
    </div>
  );
}

function Fact({ label, value, note, color }: { label: string; value: string; note: string; color?: string }) {
  return (
    <div className="tile">
      <div className="label">{color && <span className="dot" style={{ background: color }} />}{label}</div>
      <div className="value">{value}</div>
      <div className="muted small">{note}</div>
    </div>
  );
}
function Legend({ items }: { items: [string, string, boolean?][] }) {
  return <div className="chart-legend">{items.map(([c, l, dash]) => <span key={l}><i style={dash ? { borderTop: `2px dashed ${c}`, height: 0, width: 16 } : { background: c }} />{l}</span>)}</div>;
}

/** One row per day: blue where the price was below that day's average, orange where above. L / H mark the day's low and high. */
function DayGrid({ r, rows, compact }: { r: Timing; rows: number; compact: boolean }) {
  const days = r.recent.slice(-rows).reverse();
  const scale = Math.max(0.3, ...days.flatMap((d) => d.rel_pct.map((x) => Math.abs(x)))) * 0.7;
  const every = Math.max(1, Math.ceil(r.n_slots / 7));
  return (
    <div className="card">
      <h2>Day by day</h2>
      <p className="sub">Each row is one day, newest first. <span style={{ color: LOW }}>Blue</span> = cheaper than that day's average, <span style={{ color: HIGH }}>orange</span> = pricier; stronger colour = further away.
        {" "}<b>L</b> marks the day's low, <b>H</b> its high. A real pattern shows as a column of L's.</p>
      <div className="daygrid" style={{ gridTemplateColumns: compact ? `36px repeat(${r.n_slots}, minmax(0, 1fr))` : `52px repeat(${r.n_slots}, minmax(0, 1fr)) 44px` }} role="img"
           aria-label={`Price against the daily average for the last ${days.length} days`}>
        <span />{r.labels.map((l, i) => <span key={l} className="dg-head">{i % every === 0 ? l : ""}</span>)}{!compact && <span className="dg-head">range</span>}
        {days.map((d) => (
          <DayRow key={d.date} d={d} scale={scale} compact={compact} />
        ))}
      </div>
    </div>
  );
}
function DayRow({ d, scale, compact }: { d: Timing["recent"][number]; scale: number; compact: boolean }) {
  return (
    <>
      <span className="dg-date">{d.date.slice(5)}</span>
      {d.rel_pct.map((x, i) => {
        const a = Math.min(1, Math.abs(x) / scale);
        return (
          <span key={i} className="dg-cell" title={`${d.date}: ${sgn(x)} vs the day's average`}
                style={{ background: `rgba(${x < 0 ? "57,135,229" : "217,89,38"},${(0.08 + a * 0.72).toFixed(2)})` }}>
            {i === d.low_slot ? "L" : i === d.high_slot ? "H" : ""}
          </span>
        );
      })}
      {!compact && <span className="dg-date" style={{ textAlign: "right" }}>{d.day_range_pct.toFixed(1)}%</span>}
    </>
  );
}

// ---------------------------------------------------------------- pattern history (PC)
const WINDOWS = ["1m", "3m", "6m", "1y"] as const;
const HZ: Record<number, string> = { 21: "1 month", 63: "3 months", 126: "6 months", 252: "1 year" };
const VERDICT: Record<string, [string, string]> = {
  above_baseline: ["Better than usual", "up"], below_baseline: ["Worse than usual", "down"],
  no_clear_edge: ["No clear edge", "flat"], insufficient_data: ["Too few cases", "flat"],
};

function Patterns({ ticker }: { ticker: string }) {
  const [win, setWin] = useState<(typeof WINDOWS)[number]>("3m");
  const [p, setP] = useState<PatternPage | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const key = `${ticker}|${win}`;
  const current = useRef(key);
  useEffect(() => { current.current = key; setP(null); setErr(null); setLoading(false); }, [key]);
  function load() {
    const mine = key;
    setLoading(true); setErr(null); setAsked(key);
    // An answer for a window (or stock) no longer chosen is dropped: it must not show under the new one.
    (getBackend() as ServerBackend).patterns(ticker, win)
      .then((x) => { if (current.current === mine) { setP(x); setLoading(false); } })
      .catch((e) => { if (current.current === mine) { setErr((e as Error).message); setLoading(false); } });
  }
  const chart = useMemo(() => {
    if (!p) return [];
    const q = p.query_path ?? [], n = q.length, fwd = p.cone?.p50.length ?? 0;
    const rows: Record<string, number | null | [number, number]>[] = [];
    // The window (x < 0) is drawn on its own length for every match; after it (x >= 0) is in trading days.
    for (let i = 0; i < n; i++) {
      const row: Record<string, number | null> = { x: i - n + 1, q: q[i] };
      const base = q[n - 1] ?? 0;
      row.q = q[i] == null ? null : +(q[i]! - base).toFixed(2);
      p.matches.slice(0, 5).forEach((m, k) => {
        const j = Math.round((i / Math.max(1, n - 1)) * (m.window_path.length - 1));
        const end = m.window_path[m.window_path.length - 1] ?? 0, v = m.window_path[j];
        row[`m${k}`] = v == null ? null : +(v - end).toFixed(2);
      });
      rows.push(row);
    }
    for (let i = 0; i < fwd; i++) {
      const row: Record<string, number | null | [number, number]> = { x: i + 1 };
      if (p.cone) {
        row.wide = [p.cone.p10[i] ?? 0, p.cone.p90[i] ?? 0]; row.mid = [p.cone.p25[i] ?? 0, p.cone.p75[i] ?? 0]; row.med = p.cone.p50[i];
      }
      p.matches.slice(0, 5).forEach((m, k) => { row[`m${k}`] = m.forward_path[i] ?? null; });
      rows.push(row);
    }
    return rows;
  }, [p]);

  return (
    <div className="card accent-outline">
      <div className="card-head">
        <div>
          <h2>Pattern history</h2>
          <p className="sub" style={{ margin: 0 }}>Past periods, in {ticker} and other large companies, whose price moved like {ticker}'s last stretch, and what came next.</p>
        </div>
        <div className="seg">{WINDOWS.map((x) => <button key={x} className={win === x ? "on" : ""} aria-pressed={win === x} onClick={() => setWin(x)}>last {x}</button>)}</div>
      </div>
      {err && <div className="err">{err}</div>}
      {!p && (
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn primary" onClick={load} disabled={loading}>{loading ? "Searching 25 years of prices…" : "Find similar periods"}</button>
          <span className="muted small">{loading && asked === key ? "The first search of the day downloads 25 years of prices for about 75 companies: usually under a minute, longer if Yahoo is slow. Later searches are instant." : "Looks through about 75 companies since 2000."}</span>
        </div>
      )}
      {p && (
        <>
          <p className="timing-why" style={{ marginTop: 0 }}>{p.interpretation}</p>
          {p.stale && <div className="note" style={{ marginBottom: 10 }}>{p.stale}</div>}
          <div style={{ height: 280 }}>
            <ResponsiveContainer>
              <ComposedChart data={chart} margin={{ top: 8, right: 18, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="x" type="number" domain={["dataMin", "dataMax"]} {...axis} axisLine={{ stroke: "var(--axis)" }}
                       tickFormatter={(x: number) => (x === 0 ? "now" : x > 0 ? `+${x}d` : "")} ticks={[0, 21, 63, 126, 189, 252].filter((x) => x <= (p.cone_days ?? 252))} />
                <YAxis {...axis} axisLine={false} width={48} tickFormatter={(x: number) => `${x}%`} domain={["auto", "auto"]} />
                <ReferenceLine x={0} stroke="var(--axis)" strokeDasharray="4 3" />
                <ReferenceLine y={0} stroke="var(--axis)" />
                <Tooltip cursor={{ stroke: "var(--axis)" }} content={({ active, payload }) => active && payload?.length && (payload[0].payload.x as number) > 0 ? (
                  <div className="chart-tip">
                    <div className="t">{payload[0].payload.x} trading days later</div>
                    {payload[0].payload.med != null && <div className="v">Middle case {sgn(payload[0].payload.med as number, 1)}</div>}
                    {payload[0].payload.mid && <div className="t">Half of cases: {sgn((payload[0].payload.mid as number[])[0], 1)} to {sgn((payload[0].payload.mid as number[])[1], 1)}</div>}
                  </div>) : null} />
                <Area dataKey="wide" stroke="none" fill="var(--text-2)" fillOpacity={0.08} isAnimationActive={false} connectNulls={false} />
                <Area dataKey="mid" stroke="none" fill="var(--text-2)" fillOpacity={0.14} isAnimationActive={false} connectNulls={false} />
                {p.matches.slice(0, 5).map((_, k) => (
                  <Line key={k} dataKey={`m${k}`} stroke="var(--muted)" strokeOpacity={0.55} strokeWidth={1} dot={false} isAnimationActive={false} connectNulls />
                ))}
                <Line dataKey="med" stroke="var(--text-2)" strokeWidth={2} dot={false} isAnimationActive={false} />
                <Line dataKey="q" stroke={LOW} strokeWidth={2.5} dot={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <Legend items={[[LOW, `${ticker}, last ${win}`], ["var(--muted)", "5 closest past periods"], ["var(--text-2)", "Middle case after all matches"]]} />
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="compact-table">
              <thead><tr><th>After</th><th>Verdict</th><th>Middle case</th><th>8 of 10 cases</th><th>Went up</th><th>Any period (baseline)</th><th>Edge vs market</th><th>Separate periods</th></tr></thead>
              <tbody>
                {p.outcomes_by_horizon.map((o) => (
                  <tr key={o.horizon_days}>
                    <td>{HZ[o.horizon_days] ?? `${o.horizon_days}d`}</td>
                    <td><span className={`verdict-chip sm ${VERDICT[o.verdict]?.[1] ?? "flat"}`}>{VERDICT[o.verdict]?.[0] ?? o.verdict}</span></td>
                    <td>{o.median_return ?? "—"}</td><td>{o.range_p10_p90?.[0] ?? "—"} to {o.range_p10_p90?.[1] ?? "—"}</td>
                    <td>{pc0(o.share_up)}</td><td className="muted">{o.baseline_median ?? "—"} · up {pc0(o.baseline_share_up)}</td>
                    <td>{o.edge_vs_market ?? o.edge_vs_baseline ?? "—"}{o.edge_vs_market_95ci ? <span className="muted small"> ({o.edge_vs_market_95ci[0]} to {o.edge_vs_market_95ci[1]})</span> : null}</td>
                    <td>{o.independent_periods}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details style={{ marginTop: 10 }}>
            <summary className="small"><b>The closest past periods</b></summary>
            <div className="table-wrap">
              <table className="compact-table">
                <thead><tr><th>Stock</th><th>Period</th><th>Similarity</th><th>1 month later</th><th>3 months</th><th>6 months</th><th>1 year</th></tr></thead>
                <tbody>
                  {p.matches.map((m, i) => (
                    <tr key={i}><td className="tk">{m.ticker}</td><td>{m.start} → {m.end}</td><td>{Math.round(m.similarity * 100)}%</td>
                      {[21, 63, 126, 252].map((hz) => <td key={hz} className={m.after[hz] == null ? "muted" : m.after[hz]! >= 0 ? "up" : "down"}>{m.after[hz] == null ? "—" : sgn(m.after[hz], 1)}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <p className="small muted" style={{ margin: "10px 0 0" }}>
            "No clear edge" means the matches did no better or worse than any random period of the same length and volatility, after removing the market's own move: historical context, not a forecast.
            Searched: {p.searched}. Prices through {p.data_through ?? "—"}. Not financial advice.
          </p>
        </>
      )}
    </div>
  );
}
