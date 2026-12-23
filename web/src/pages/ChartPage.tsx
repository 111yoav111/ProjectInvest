// Full chart page (PC): candles and other chart types, intervals, indicators in their own panes,
// comparison with other symbols, log / percent scales, drawings (lines, Fibonacci levels, measure),
// your own trades and insider / official trades as marks. Opened from the chart on a stock page.
// ProjectInvest's own layers (chart/layers.ts, chart/reading.ts): what followed past look-alikes of the recent
// shape (pattern_engine), the time of day that usually holds the low (intraday_timing), news on the bars,
// your position at any price, the chart in plain words, month-by-month history, and "Ask the advisor".
//
// Drawn with TradingView Lightweight Charts™ (Apache-2.0); its attribution logo stays on the chart and
// the notice is shown under it, as its license asks. The indicator math is this app's own (chart/indicators.ts).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AreaSeries, BarSeries, BaselineSeries, CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, LineStyle,
  PriceScaleMode, createChart, createSeriesMarkers,
  type IChartApi, type ISeriesApi, type MouseEventParams, type SeriesMarker, type SeriesType, type Time, type UTCTimestamp,
} from "lightweight-charts";
import { api, getBackend, ServerBackend, type ChartMark, type Holding, type Ohlc, type PatternPage, type ReportMeta, type Timing, type Trade } from "../api";
import { Modal } from "../components/Modals";
import { RangePicker } from "../components/RangePicker";
import { localDay, num, pct, price, signedMoney, spanDays, sqlDay } from "../format";
import { cleanBars, heikinAshi, type Bar } from "../chart/indicators";
import { averageColors, DEFS, clampParam, defOf, defaults, label, type Def, type Instance, type Out } from "../chart/registry";
import { type Drawing, type Pt, type Prefs, loadDrawings, loadPrefs, saveDrawings, savePrefs, FIB_LEVELS } from "../chart/layout";
import { VERDICT, nextWeekdays, offsetIn, coneLines, horizonText, inWindow, lookalikesEdge, lowWindow, mergeMarks, newsOnBars, positionAt, timingView, type Mark, type NewsItem } from "../chart/layers";
import { crossEvents, monthNote, readChart, seasonality } from "../chart/reading";
import { ChartSession } from "../chart/ChartSession";
import { applyAnswer, chartContext, dateOnly, emptyLayer, nextNumber, parseAnswer, visibleDraws, type AiCmd, type AiDraw, type AiPt, type Layer, type Sent, type Span } from "../chart/session";

const RANGES = ["1D", "5D", "1M", "3M", "6M", "YTD", "1Y", "2Y", "5Y", "10Y", "MAX"] as const;
const INTERVALS = [["auto", "Auto"], ["1m", "1m"], ["5m", "5m"], ["15m", "15m"], ["30m", "30m"], ["1h", "1h"], ["1d", "1D"], ["1wk", "1W"], ["1mo", "1M"]] as const;
const TYPES = [["candles", "Candles"], ["hollow", "Hollow candles"], ["heikin", "Heikin-Ashi"], ["bars", "OHLC bars"], ["line", "Line"], ["area", "Area"], ["baseline", "Baseline"]] as const;
const SCALES = [["normal", "Price"], ["log", "Log"], ["pct", "%"], ["index", "Index 100"]] as const;
const TOOLS = [["cursor", "Cursor", "Esc"], ["hline", "Horizontal line", "Alt+H"], ["trend", "Trend line", "Alt+T"], ["fib", "Fibonacci retracement", "Alt+F"], ["measure", "Measure", "Alt+M"]] as const;
type Tool = (typeof TOOLS)[number][0];
const UP = "#0ca30c", DOWN = "#e66767", ACCENT = "#3987e5";
const COMPARE_COLORS = ["#c98500", "#d55181", "#199e70", "#9085e9", "#d95926"];
const MAX_INDICATORS = 12;
const FACTS_SPACE = 570;       // the usual 7-8 facts in the side panel (px, measured), held while the first bars load
const ADVISOR = "#d55181";              // the advisor's drawings (chart sessions): one color for that entity
const CONE = { p10: "rgba(144,133,233,0.55)", p25: "rgba(144,133,233,0.8)", p50: "#9085e9", p75: "rgba(144,133,233,0.8)", p90: "rgba(144,133,233,0.55)" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The bar size a range gets when the interval is "Auto". */
export function autoInterval(range: string): string {
  const fixed: Record<string, string> = { "1D": "5m", "5D": "15m", "1M": "1h", "3M": "1d", "6M": "1d", YTD: "1d", "1Y": "1d", "2Y": "1d", "5Y": "1wk", "10Y": "1wk", MAX: "1mo" };
  if (fixed[range]) return fixed[range];
  const d = spanDays(range) ?? 365;
  return d <= 2 ? "5m" : d <= 7 ? "15m" : d <= 60 ? "1h" : d <= 1100 ? "1d" : d <= 4000 ? "1wk" : "1mo";
}
const intraday = (iv: string) => /m$|h$/.test(iv) && iv !== "1mo";
const BARS_PER_YEAR: Record<string, number> = { "1d": 252, "1wk": 52, "1mo": 12 };

type Shown = { bars: Bar[]; times: number[] };           // times: the chart's clock (exchange time, as UTC)
type Stats = { first: number; last: number; hi: number; hiT: number; lo: number; loT: number; avgV: number; vol: number | null; dd: number; n: number; a: number; b: number };

function rangeStats(bars: Bar[], times: number[], a: number, b: number, iv: string): Stats | null {
  a = Math.max(0, Math.floor(a)); b = Math.min(bars.length - 1, Math.ceil(b));
  if (b - a < 1) return null;
  let hi = -Infinity, lo = Infinity, hiT = 0, loT = 0, v = 0, peak = -Infinity, dd = 0;
  const rets: number[] = [];
  for (let i = a; i <= b; i++) {
    const x = bars[i];
    if (x.h > hi) { hi = x.h; hiT = times[i]; }
    if (x.l < lo) { lo = x.l; loT = times[i]; }
    v += x.v;
    peak = Math.max(peak, x.c);
    dd = Math.min(dd, x.c / peak - 1);
    if (i > a && bars[i - 1].c > 0) rets.push(Math.log(x.c / bars[i - 1].c));
  }
  const per = BARS_PER_YEAR[iv];
  let vol: number | null = null;
  if (per && rets.length > 5) {
    const m = rets.reduce((s, r) => s + r, 0) / rets.length;
    vol = Math.sqrt(rets.reduce((s, r) => s + (r - m) ** 2, 0) / (rets.length - 1) * per);
  }
  return { first: bars[a].o, last: bars[b].c, hi, hiT, lo, loT, avgV: v / (b - a + 1), vol, dd, n: b - a + 1, a, b };
}

const fmtTime = (t: number, withTime: boolean) => {
  const d = new Date(t * 1000);                       // chart times are exchange clock times stored as UTC
  const s = d.toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
  return withTime ? `${s} ${d.toLocaleTimeString("en-US", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" })}` : s;
};
const vol = (v: number) => (v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : String(Math.round(v)));
const uid = () => Math.random().toString(36).slice(2, 9);
/** The index of the bar at or nearest to time t (times sorted). */
function nearest(times: number[], t: number): number {
  let lo = 0, hi = times.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (times[m] < t) lo = m + 1; else hi = m; }
  return lo > 0 && Math.abs(times[lo - 1] - t) <= Math.abs(times[lo] - t) ? lo - 1 : lo;
}
/** The first bar on or after a calendar date (YYYY-MM-DD), or -1. */
function barOnOrAfter(times: number[], date: string): number {
  const t = Date.parse(`${date}T00:00:00Z`) / 1000;
  if (!Number.isFinite(t) || !times.length || t > times[times.length - 1] || t < times[0] - 86400) return -1;   // outside the bars on screen
  const i = nearest(times, t);
  return times[i] >= t ? i : Math.min(i + 1, times.length - 1);
}

/** The first bar starting on or after chart time t (times sorted); times.length when none. */
function barOnOrAfterT(times: number[], t: number): number {
  let lo = 0, hi = times.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (times[m] < t) lo = m + 1; else hi = m; }
  return lo;
}
/** A span's end: a date with no time means the whole of that day. */
const spanEnd = (t: number) => (dateOnly(t) ? t + 86399 : t);
/** Is an advisor drawing on the loaded bars? (Levels and bands always are.) */
function aiInside(d: AiDraw, times: number[], daily: boolean): boolean {
  if (!times.length) return false;
  const pad = daily ? 4 * 86400 : 0, a = Math.floor(times[0] / 86400) * 86400 - pad, z = times[times.length - 1] + 86400 + pad;
  const ok = (t: number) => t >= a && t <= z;
  switch (d.k) {
    case "hline": case "band": case "invalid": return true;
    case "line": return ok(d.a.t) && ok(d.b.t);
    case "zone": return spanEnd(d.to) >= a && d.from <= z;
    case "mark": case "note": return ok(d.t);
  }
}

export function ChartPage({ ticker, holding: given, holdings = [], onBack, onAsk }: {
  ticker: string; holding: Holding | null; holdings?: Holding[]; onBack: () => void; onAsk?: (question: string) => void;
}) {
  // The holding arrives as a new object with every price refresh: keep one while the parts the chart uses are the same,
  // or the chart would be rebuilt (and its trades asked again) on every refresh.
  const holding = useMemo(() => given, [given?.ticker, given?.shares, given?.avg_cost, given?.first_date, given?.currency]); // eslint-disable-line react-hooks/exhaustive-deps
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const set = useCallback((p: Partial<Prefs>) => setPrefs((v) => ({ ...v, ...p })), []);
  useEffect(() => { savePrefs(prefs); }, [prefs]);                    // saved once per change (an updater must stay pure)
  const iv = prefs.interval === "auto" ? autoInterval(prefs.range) : prefs.interval;
  const [data, setData] = useState<Ohlc | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [compares, setCompares] = useState<{ t: string; d: Ohlc | null; err?: string; for?: string }[]>([]);   // for: "iv|range" of d
  const [cmpText, setCmpText] = useState("");
  const [symText, setSymText] = useState(ticker);
  const [picker, setPicker] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("cursor");
  const [pending, setPending] = useState<Pt | null>(null);
  const [measure, setMeasure] = useState<{ a: Pt; b: Pt } | null>(null);
  const [draw, setDraw] = useState<{ list: Drawing[]; undo: Drawing[][]; redo: Drawing[][] }>(() => ({ list: loadDrawings(ticker), undo: [], redo: [] }));
  const [hover, setHover] = useState<number | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [marks, setMarks] = useState<ChartMark[]>([]);
  const [panel, setPanel] = useState(true);
  // chart session: the advisor's layer, its pending chart actions, the bar the user points at, the panel tab
  const [ai, setAi] = useState<Layer>(emptyLayer);
  const aiRef = useRef<Layer>(ai);
  aiRef.current = ai;
  const [aiQueue, setAiQueue] = useState<{ id: number; c: AiCmd; step: number }[]>([]);
  const aiDone = useRef(new Set<number>());
  const aiSeq = useRef(0);
  const [pointer, setPointer] = useState<AiPt | null>(null);
  const [pointing, setPointing] = useState<"" | "bar" | "span">("");
  const [span, setSpan] = useState<Span | null>(null);
  const spanStart = useRef<number | null>(null);
  const [hl, setHl] = useState<number | null>(null);                 // the advisor drawing the user is hovering in its text
  const [askNow, setAskNow] = useState<{ q: string; id: number } | null>(null);   // a question sent from elsewhere on the page
  const [back, setBack] = useState<{ range: string; interval: string } | null>(null);  // the view before an example
  const [tab, setTab] = useState<"info" | "advisor">("info");
  const focusRef = useRef<{ from: number; to: number } | null>(null);
  const [look, setLook] = useState<{ p: PatternPage | null; err: string | null; busy: boolean }>({ p: null, err: null, busy: false });
  const [timing, setTiming] = useState<{ t: Timing | null; err: string | null; busy: boolean }>({ t: null, err: null, busy: false });
  const [news, setNews] = useState<NewsItem[]>([]);
  const [monthly, setMonthly] = useState<Ohlc | null>(null);
  const [earn, setEarn] = useState<{ dates: string[]; next: string | null; in_days: number | null } | null>(null);
  const [reports, setReports] = useState<ReportMeta[]>([]);
  const server = getBackend() instanceof ServerBackend ? (getBackend() as ServerBackend) : null;

  const box = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const main = useRef<ISeriesApi<SeriesType> | null>(null);
  const series = useRef<ISeriesApi<SeriesType>[]>([]);
  const shownRef = useRef<Shown>({ bars: [], times: [] });
  const click = useRef<(x: number, y: number) => void>(() => undefined);
  const explain = useRef<(x: number, y: number) => void>(() => undefined);   // right-click / long-press on a candle
  const dataKey = useRef("");
  const fitting = useRef(0);              // a "fit all bars" not drawn yet: a rebuild in that frame fits again instead of keeping a stale view

  // ---------- data
  useEffect(() => {
    if (!server) return;
    let alive = true;
    setLoading(true); setErr(null);
    server.ohlc(ticker, iv, prefs.range).then((d) => { if (alive) { setData(d); setLoading(false); } })
      .catch((e) => { if (alive) { setErr((e as Error).message); setLoading(false); } });
    return () => { alive = false; };
  }, [ticker, iv, prefs.range, server]);
  const cmpKey = compares.map((c) => c.t).join(",");
  useEffect(() => {
    if (!server) return;
    let alive = true;
    const want = `${iv}|${prefs.range}`;
    // only what is not loaded for this interval and range yet: adding one compare never downloads the others again
    for (const c of compares.filter((x) => x.for !== want)) {
      server.ohlc(c.t, iv, prefs.range)
        .then((d) => alive && setCompares((v) => v.map((x) => (x.t === c.t ? { ...x, d, err: undefined, for: want } : x))))
        .catch((e) => alive && setCompares((v) => v.map((x) => (x.t === c.t ? { ...x, err: (e as Error).message, for: want } : x))));
    }
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmpKey, iv, prefs.range, server]);
  useEffect(() => {
    let alive = true;
    if (holding) api.trades(ticker).then((t) => alive && setTrades(t)).catch(() => undefined);
    return () => { alive = false; };
  }, [ticker, holding]);
  const wantMarks = !!server && (prefs.officials || prefs.insiders);
  useEffect(() => {
    if (!wantMarks || !server) { setMarks([]); return; }
    let alive = true, timer = 0;
    const tick = () => server.insidersMarks(ticker).then((r) => {
      if (!alive) return;
      setMarks(r.marks);
      if (r.partial) timer = window.setTimeout(tick, 4000);
    }).catch(() => undefined);
    tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [ticker, wantMarks, server]);
  useEffect(() => { saveDrawings(ticker, draw.list); }, [ticker, draw.list]);
  // ProjectInvest layers: each is read only when switched on (look-alikes take a while the first time)
  const wantLook = !!server && prefs.lookalikes && iv === "1d";
  useEffect(() => {
    if (!wantLook || !server) return;
    let alive = true;
    setLook({ p: null, err: null, busy: true });
    server.patterns(ticker, "3m").then((p) => alive && setLook({ p, err: null, busy: false }))
      .catch((e) => alive && setLook({ p: null, err: (e as Error).message, busy: false }));
    return () => { alive = false; };
  }, [ticker, wantLook, server]);
  const tView = timingView(iv);
  const wantTiming = !!server && prefs.usualLow && intraday(iv);
  useEffect(() => {
    if (!wantTiming || !server) return;
    let alive = true;
    setTiming({ t: null, err: null, busy: true });
    server.timing(ticker, tView).then((t) => alive && setTiming({ t, err: null, busy: false }))
      .catch((e) => alive && setTiming({ t: null, err: (e as Error).message, busy: false }));
    return () => { alive = false; };
  }, [ticker, wantTiming, tView, server]);
  useEffect(() => {
    let alive = true;
    setNews([]);
    api.stock(ticker).then((d) => alive && setNews(d.news ?? [])).catch(() => undefined);
    return () => { alive = false; };
  }, [ticker]);
  useEffect(() => {
    if (!server) return;
    let alive = true;
    setMonthly(null);
    server.ohlc(ticker, "1mo", "MAX").then((d) => alive && setMonthly(d)).catch(() => undefined);
    setEarn(null);
    server.earnings(ticker).then((e) => alive && setEarn(e)).catch(() => undefined);
    // the advisor's saved reports about this stock: what it said, and what the price did after
    api.reports().then((r) => alive && setReports(r.filter((x) => x.tickers.some((t) => t.toUpperCase() === ticker)))).catch(() => undefined);
    return () => { alive = false; };
  }, [ticker, server]);

  // Bars on the exchange's own clock (each with its own UTC offset, so daylight saving changes are right).
  // Indicators, facts and marks all read these times: VWAP's day, dates and months are the exchange's.
  const offOf = useMemo(() => offsetIn(data?.tz, data?.gmtoffset ?? 0), [data]);
  const shown: Shown = useMemo(() => {
    const bars = cleanBars((data?.bars ?? []) as Bar[]).map((b) => ({ ...b, t: b.t + offOf(b.t) }));   // a bar without a price is left out
    return { bars, times: bars.map((b) => b.t) };
  }, [data, offOf]);
  shownRef.current = shown;
  const inds = useMemo(() => prefs.indicators.map((x) => ({ x, def: defOf(x.id) })).filter((r): r is { x: Instance; def: Def } => !!r.def), [prefs.indicators]);
  // saved settings are clamped before use (a broken value in storage must not crash the page)
  // each indicator is worked out again only when its own settings or the bars change (not when another one is edited)
  const calcCache = useRef(new Map<string, { bars: Bar[]; key: string; outs: Out[] }>());
  const computed = useMemo(() => {
    const cache = calcCache.current, live = new Set<string>(), colors = averageColors(inds.map((r) => r.x));
    const out = inds.map(({ x, def }) => {
      const p = Object.fromEntries(def.params.map((q) => [q.key, clampParam(q, Number(x.params?.[q.key] ?? q.def))]));
      const key = `${def.id}|${JSON.stringify(p)}|${x.hidden ? 1 : 0}|${colors[x.uid] ?? ""}`, hit = cache.get(x.uid);
      live.add(x.uid);
      if (hit && hit.bars === shown.bars && hit.key === key) return { x, def, outs: hit.outs };
      const outs = x.hidden ? [] : def.calc(shown.bars, p).map((o) => (colors[x.uid] ? { ...o, color: colors[x.uid] } : o));
      cache.set(x.uid, { bars: shown.bars, key, outs });
      return { x, def, outs };
    });
    for (const k of [...cache.keys()]) if (!live.has(k)) cache.delete(k);
    return out;
  }, [inds, shown]);
  const daily = !intraday(iv);
  const newsAt = useMemo(() => newsOnBars(news, shown.times, offOf, daily), [news, shown, offOf, daily]);
  const facts = useMemo(() => readChart(shown.bars, { daily: iv === "1d" }), [shown, iv]);
  const crosses = useMemo(() => (iv === "1d" ? crossEvents(shown.bars).filter((e) => e.kind === "golden" || e.kind === "death") : []), [shown, iv]);
  const season = useMemo(() => {
    if (!monthly?.bars.length) return null;
    const off = offsetIn(monthly.tz, monthly.gmtoffset ?? 0);           // months by the exchange's calendar
    const now = Date.now() / 1000;
    return seasonality(monthly.bars.map((b) => ({ ...b, t: b.t + off(b.t) })) as Bar[], now + off(now));
  }, [monthly]);
  const lowWin = useMemo(() => (wantTiming ? lowWindow(timing.t) : null), [wantTiming, timing.t]);   // stable: it is a dependency of the chart rebuild
  const edge = lookalikesEdge(look.p);
  const dayOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
  const earnAt = useMemo(() => new Set((earn?.dates ?? []).map((d) => barOnOrAfter(shown.times, d)).filter((i) => i >= 0 && (!daily || true))), [earn, shown, daily]);
  const reportAt = useMemo(() => {
    const m = new Map<number, ReportMeta[]>();
    for (const r of reports) { const i = barOnOrAfter(shown.times, sqlDay(r.created_at)); if (i >= 0) m.set(i, [...(m.get(i) ?? []), r]); }
    return m;
  }, [reports, shown]);

  // ---------- drawings
  const commit = useCallback((list: Drawing[]) => setDraw((d) => ({ list, undo: [...d.undo.slice(-50), d.list], redo: [] })), []);
  const undo = useCallback(() => setDraw((d) => (d.undo.length ? { list: d.undo[d.undo.length - 1], undo: d.undo.slice(0, -1), redo: [...d.redo, d.list] } : d)), []);
  const redo = useCallback(() => setDraw((d) => (d.redo.length ? { list: d.redo[d.redo.length - 1], undo: [...d.undo, d.list], redo: d.redo.slice(0, -1) } : d)), []);
  click.current = (x, y) => {
    const c = chart.current, times = shownRef.current.times;
    if (pointing && c && main.current && times.length) {              // the user points at a bar, or picks a span, for the advisor
      const raw = main.current.coordinateToPrice(y), lg = c.timeScale().coordinateToLogical(x);
      if (raw == null || lg == null) return;
      const t = times[Math.max(0, Math.min(times.length - 1, Math.round(lg)))];
      if (pointing === "bar") { setPointer({ t, p: raw as number }); setPointing(""); }
      else if (spanStart.current == null) spanStart.current = t;
      else { setSpan({ from: Math.min(spanStart.current, t), to: Math.max(spanStart.current, t) }); spanStart.current = null; setPointing(""); }
      return;
    }
    if (tool === "cursor" || !c || !main.current || !times.length || y > c.panes()[0].getHeight()) return;   // drawings go on the price pane
    const raw = main.current.coordinateToPrice(y), lg = c.timeScale().coordinateToLogical(x);
    if (raw == null || lg == null) return;
    let v = raw as number;
    const t = times[Math.max(0, Math.min(times.length - 1, Math.round(lg)))];
    if (prefs.magnet) {                       // snap to the nearest of the bar's open, high, low, close
      const b = shownRef.current.bars[nearest(shownRef.current.times, t)];
      if (b) v = [b.o, b.h, b.l, b.c].reduce((a, x) => (Math.abs(x - v) < Math.abs(a - v) ? x : a), b.c);
    }
    const pt = { t, p: v };
    if (tool === "hline") { commit([...draw.list, { id: uid(), kind: "hline", a: pt }]); return; }
    if (tool === "measure") {
      if (!pending || measure) { setMeasure(null); setPending(pt); return; }
      setMeasure({ a: pending, b: pt }); setPending(null); return;
    }
    if (!pending) { setPending(pt); return; }
    commit([...draw.list, { id: uid(), kind: tool, a: pending, b: pt }]);
    setPending(null);
  };
  // "Explain this move": the bar under the pointer becomes the advisor's pointer, and the chart session is asked.
  explain.current = (x, y) => {
    const c = chart.current, times = shownRef.current.times;
    if (!c || !main.current || !times.length || y > c.panes()[0].getHeight()) return;
    const lg = c.timeScale().coordinateToLogical(x), raw = main.current.coordinateToPrice(y);
    if (lg == null || raw == null) return;
    const i = Math.max(0, Math.min(times.length - 1, Math.round(lg)));
    setPointer({ t: times[i], p: raw as number });
    setPointing("");
    askAbout(`Explain this move on ${dayOf(times[i])}.`);
  };
  const pickTool = useCallback((t: Tool) => { setTool(t); setPending(null); if (t !== "measure") setMeasure(null); }, []);

  // ---------- keyboard
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA")) return;
      if (document.querySelector(".overlay")) return;            // a dialog is open
      const key = e.key.toLowerCase();
      if (e.key === "Escape") pickTool("cursor");
      else if ((e.ctrlKey || e.metaKey) && key === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if ((e.ctrlKey || e.metaKey) && key === "y") { e.preventDefault(); redo(); }
      else if (e.altKey && e.code === "KeyH") { e.preventDefault(); pickTool("hline"); }
      else if (e.altKey && e.code === "KeyT") { e.preventDefault(); pickTool("trend"); }
      else if (e.altKey && e.code === "KeyF") { e.preventDefault(); pickTool("fib"); }
      else if (e.altKey && e.code === "KeyM") { e.preventDefault(); pickTool("measure"); }
      else if (e.altKey && e.code === "KeyR") { e.preventDefault(); chart.current?.timeScale().fitContent(); }
      else if (e.altKey && e.code === "KeyI") { e.preventDefault(); setPicker(true); }
      else if (e.altKey && e.key === "Enter") { e.preventDefault(); fullRef.current(); }
      else if (e.key === "Delete" && draw.list.length) commit(draw.list.slice(0, -1));
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [pickTool, undo, redo, commit, draw.list]);

  // ---------- the chart object (once)
  useEffect(() => {
    if (!box.current) return;
    const c = createChart(box.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#121211" }, textColor: "#c3c2b7", fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif",
                attributionLogo: true, panes: { separatorColor: "#383835", separatorHoverColor: "#4a4a46", enableResize: true } },
      grid: { vertLines: { color: "#1f1f1d" }, horzLines: { color: "#232321" } },
      rightPriceScale: { borderColor: "#383835" },
      timeScale: { borderColor: "#383835", rightOffset: 6 },
      crosshair: { mode: CrosshairMode.Normal },
    });
    chart.current = c;
    const move = (p: MouseEventParams<Time>) => setHover(p.time == null ? null : nearest(shownRef.current.times, p.time as number));
    // Clicks for the drawing tools are read from the page (a quick second click would otherwise count as a double
    // click); a press that moved is a pan, not a click.
    const el = box.current;
    let down: { x: number; y: number } | null = null;
    let press = 0, fired = false;               // a long press (touch, pen) explains the move under the finger
    const at = (e: { clientX: number; clientY: number }) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
    const pd = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
      fired = false;
      window.clearTimeout(press);
      if (e.pointerType !== "mouse") press = window.setTimeout(() => { fired = true; down = null; explain.current(...at(e)); }, 550);
    };
    const pm = (e: PointerEvent) => { if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) window.clearTimeout(press); };
    const pu = (e: PointerEvent) => {
      window.clearTimeout(press);
      if (!down || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      click.current(...at(e));
    };
    const cm = (e: MouseEvent) => {             // right-click; a touch long press fires it too: ask once
      e.preventDefault();
      window.clearTimeout(press);
      if (fired) { fired = false; return; }
      down = null;
      explain.current(...at(e));
    };
    el.addEventListener("pointerdown", pd);
    el.addEventListener("pointermove", pm);
    el.addEventListener("pointerup", pu);
    el.addEventListener("pointercancel", pu);
    el.addEventListener("contextmenu", cm);
    c.subscribeCrosshairMove(move);
    let raf = 0;
    const visible = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = c.timeScale().getVisibleLogicalRange();
        const s = shownRef.current;
        setStats(r ? rangeStats(s.bars, s.times, r.from, r.to, ivRef.current) : null);
      });
    };
    c.timeScale().subscribeVisibleLogicalRangeChange(visible);
    return () => { el.removeEventListener("pointerdown", pd); el.removeEventListener("pointermove", pm); el.removeEventListener("pointerup", pu);
                   el.removeEventListener("pointercancel", pu); el.removeEventListener("contextmenu", cm); window.clearTimeout(press); cancelAnimationFrame(raf); c.remove(); chart.current = null; main.current = null; series.current = []; };
  }, []);
  const ivRef = useRef(iv);
  ivRef.current = iv;
  useEffect(() => { chart.current?.applyOptions({ crosshair: { mode: prefs.magnet ? CrosshairMode.Magnet : CrosshairMode.Normal } }); }, [prefs.magnet]);
  useEffect(() => { chart.current?.applyOptions({ timeScale: { timeVisible: intraday(iv), secondsVisible: false } }); }, [iv]);

  // ---------- series: rebuilt whenever what is shown changes (the visible span is kept when the bars are the same)
  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    const key = `${ticker}|${iv}|${prefs.range}|${data?.fetched_at ?? 0}`;
    const keep = key === dataKey.current && !fitting.current ? c.timeScale().getVisibleLogicalRange() : null;
    for (const s of series.current) c.removeSeries(s);
    series.current = [];
    main.current = null;
    for (let i = c.panes().length - 1; i > 0; i--) c.removePane(i);
    const { bars, times } = shown;
    if (!bars.length) return;
    const T = (i: number) => times[i] as UTCTimestamp;
    const small = Math.abs(bars[bars.length - 1].c) < 1;
    const priceFormat = { type: "price" as const, precision: small ? 4 : 2, minMove: small ? 0.0001 : 0.01 };
    const add = <S extends SeriesType>(s: ISeriesApi<S>) => { series.current.push(s as unknown as ISeriesApi<SeriesType>); return s; };

    // shading behind the bars: the usual time of the day's low (intraday), or the recent shape being matched (daily)
    const qd = wantLook ? look.p?.query_dates : undefined;
    if (lowWin || qd) {
      const color = lowWin ? (lowWin.weak ? "rgba(201,133,0,0.07)" : "rgba(201,133,0,0.14)") : "rgba(144,133,233,0.08)";
      const from = qd ? Date.parse(`${qd[0]}T00:00:00Z`) / 1000 : 0, to = qd ? Date.parse(`${qd[1]}T23:59:59Z`) / 1000 : 0;
      const sh = add(c.addSeries(HistogramSeries, { priceScaleId: "shade", lastValueVisible: false, priceLineVisible: false, base: 0 }));
      sh.priceScale().applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
      sh.setData(times.map((t, i) => ((lowWin ? inWindow(t, lowWin.start, lowWin.end) : t >= from && t <= to)
        ? { time: T(i), value: 1, color } : { time: T(i), value: 0, color: "rgba(0,0,0,0)" })));
    }

    // the advisor's zones, behind the bars: a span without a price band is a strip along the time axis (the bars
    // stay readable); an example from the past is lightly shaded full height
    const aiShown = visibleDraws(ai).filter(({ d }) => aiInside(d, times, daily));
    const zones = aiShown.filter((x) => x.d.k === "zone") as { d: Extract<AiDraw, { k: "zone" }>; n: number }[];
    for (const kind of ["strip", "example"] as const) {
      const zs = zones.filter((z) => (kind === "example" ? !!z.d.example : !z.d.example && z.d.lo == null));
      if (!zs.length) continue;
      const sh = add(c.addSeries(HistogramSeries, { priceScaleId: `ai${kind}`, lastValueVisible: false, priceLineVisible: false, base: 0 }));
      sh.priceScale().applyOptions({ scaleMargins: { top: kind === "strip" ? 0.955 : 0, bottom: 0 }, visible: false });
      const color = (n: number) => kind === "strip" ? (hl && hl !== n ? "rgba(213,81,129,0.25)" : "rgba(213,81,129,0.65)") : "rgba(213,81,129,0.07)";
      sh.setData(times.map((t, i) => {
        const end = i + 1 < times.length ? times[i + 1] : t + (times[i] - (times[i - 1] ?? t - 86400));
        const z = zs.find((x) => t <= spanEnd(x.d.to) && end > x.d.from);         // the bar overlaps the span
        return z ? { time: T(i), value: 1, color: color(z.n) } : { time: T(i), value: 0, color: "rgba(0,0,0,0)" };
      }));
    }

    // main series
    let m: ISeriesApi<SeriesType>;
    const ohlcData = (src: Bar[]) => src.map((b, i) => ({ time: T(i), open: b.o, high: b.h, low: b.l, close: b.c }));
    const candle = { upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, priceFormat };
    if (prefs.type === "candles" || prefs.type === "hollow" || prefs.type === "heikin") {
      const s = add(c.addSeries(CandlestickSeries, prefs.type === "hollow" ? { ...candle, upColor: "rgba(0,0,0,0)" } : candle));
      s.setData(ohlcData(prefs.type === "heikin" ? heikinAshi(bars) : bars));
      m = s as unknown as ISeriesApi<SeriesType>;
    } else if (prefs.type === "bars") {
      const s = add(c.addSeries(BarSeries, { upColor: UP, downColor: DOWN, priceFormat }));
      s.setData(ohlcData(bars));
      m = s as unknown as ISeriesApi<SeriesType>;
    } else {
      const line = bars.map((b, i) => ({ time: T(i), value: b.c }));
      const s = prefs.type === "area"
        ? add(c.addSeries(AreaSeries, { lineColor: ACCENT, topColor: "rgba(57,135,229,0.35)", bottomColor: "rgba(57,135,229,0.02)", lineWidth: 2, priceFormat }))
        : prefs.type === "baseline"
          ? add(c.addSeries(BaselineSeries, { baseValue: { type: "price", price: bars[0].c }, topLineColor: UP, bottomLineColor: DOWN,
                                              topFillColor1: "rgba(12,163,12,0.25)", topFillColor2: "rgba(12,163,12,0.02)",
                                              bottomFillColor1: "rgba(230,103,103,0.02)", bottomFillColor2: "rgba(230,103,103,0.25)", priceFormat }))
          : add(c.addSeries(LineSeries, { color: ACCENT, lineWidth: 2, priceFormat }));
      s.setData(line);
      m = s as unknown as ISeriesApi<SeriesType>;
    }
    main.current = m;
    const mode = compares.length && prefs.scale === "normal" ? "pct" : prefs.scale;
    c.priceScale("right", 0).applyOptions({ mode: { normal: PriceScaleMode.Normal, log: PriceScaleMode.Logarithmic, pct: PriceScaleMode.Percentage, index: PriceScaleMode.IndexedTo100 }[mode],
                                  scaleMargins: { top: 0.08, bottom: prefs.volume ? 0.24 : 0.08 } });

    // volume, at the bottom of the main pane
    if (prefs.volume && bars.some((b) => b.v > 0)) {
      const v = add(c.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false }));
      v.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
      v.setData(bars.map((b, i) => ({ time: T(i), value: b.v, color: b.c >= b.o ? "rgba(12,163,12,0.45)" : "rgba(230,103,103,0.45)" })));
    }

    // compared symbols: % change from the first visible bar (the price scale switches to percent)
    compares.forEach((cmp, k) => {
      if (!cmp.d?.bars.length) return;
      // Each point goes on the main symbol's bar for the same day / time (other markets' extra days are left out),
      // so the chart's bars stay the main symbol's own and drawings and stats keep pointing at the right bar.
      const off = offsetIn(cmp.d.tz, cmp.d.gmtoffset ?? 0);
      const s = add(c.addSeries(LineSeries, { color: COMPARE_COLORS[k % COMPARE_COLORS.length], lineWidth: 2, title: cmp.t, priceLineVisible: false }));
      const key = (t: number) => (daily ? Math.floor(t / 86400) : t);
      const at = new Map(times.map((t, i) => [key(t), i]));
      const pts = new Map<number, number>();
      for (const b of cmp.d.bars) { const i = at.get(key(b.t + off(b.t))); if (i !== undefined) pts.set(i, b.c); }
      s.setData([...pts].sort((a, b) => a[0] - b[0]).map(([i, v]) => ({ time: T(i), value: v })));
    });

    // indicators: overlays on the price pane, the others one pane each
    const step = times.length > 1 ? times[times.length - 1] - times[times.length - 2] : 86400;
    const ahead = iv === "1d" ? nextWeekdays(times[times.length - 1], 120) : [];            // daily: the same weekday calendar as the cone
    const timeAt = (i: number) => (i < times.length ? times[i] : ahead[i - times.length] ?? times[times.length - 1] + (i - times.length + 1) * step) as UTCTimestamp;
    let pane = 0;
    for (const { def, outs } of computed) {
      if (!outs.length) continue;
      const at = def.overlay ? 0 : ++pane;
      let first: ISeriesApi<SeriesType> | null = null;
      for (const o of outs as Out[]) {
        const pts = o.data.map((v, i) => (v == null ? null : { time: timeAt(i), value: v, ...(o.colors?.[i] ? { color: o.colors[i] as string } : {}) }))
          .filter((x): x is { time: UTCTimestamp; value: number; color?: string } => !!x);
        if (!pts.length) continue;
        // a zone: a band shaded from its bottom (`base`) to its top, ending at the last bar; it never stretches the scale
        const s = o.kind === "zone" && o.base != null
          ? add(c.addSeries(BaselineSeries, { baseValue: { type: "price", price: o.base }, topFillColor1: o.color, topFillColor2: o.color,
              topLineColor: o.color.replace(/,[\d.]+\)$/, ",0.9)"), lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
              autoscaleInfoProvider: () => null }, at))
          : o.kind === "hist"
          ? add(c.addSeries(HistogramSeries, { color: o.color, priceLineVisible: false, lastValueVisible: false }, at))
          : add(c.addSeries(LineSeries, { color: o.color, lineWidth: o.kind === "dots" ? 1 : 1, priceLineVisible: false, lastValueVisible: !def.overlay,
                                          crosshairMarkerVisible: false, lineStyle: o.dashed ? LineStyle.Dashed : LineStyle.Solid,
                                          lineVisible: o.kind !== "dots", pointMarkersVisible: o.kind === "dots", pointMarkersRadius: def.id === "waves" ? 3.5 : 1.5 }, at));   // the waves' cross dots stand out
        s.setData(pts);
        first ??= s as unknown as ISeriesApi<SeriesType>;
      }
      if (first && def.levels) for (const lv of def.levels)
        first.createPriceLine({ price: lv, color: "#5f5e5a", lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: "" });
    }
    // Price pane 3 parts, each indicator pane 1; indicator panes always use a plain price scale.
    c.panes().forEach((p, i) => {
      p.setStretchFactor(i ? 1 : Math.max(3, c.panes().length));
      if (i) c.priceScale("right", i).applyOptions({ mode: PriceScaleMode.Normal, scaleMargins: { top: 0.1, bottom: 0.1 } });
    });

    // what followed past look-alikes, drawn ahead of the last bar (median, middle half, 8 in 10)
    if (wantLook && look.p && iv === "1d" && !compares.length) {
      for (const l of coneLines(look.p, times[times.length - 1], bars[bars.length - 1].c)) {
        if (l.points.length < 2) continue;
        // Colored only when the look-alikes did differ from random periods; otherwise faint grey. Never a price tag.
        const s = add(c.addSeries(LineSeries, { color: edge ? CONE[l.key] : "rgba(168,167,159,0.45)", lineWidth: l.key === "p50" && edge ? 2 : 1,
                                                priceLineVisible: false, crosshairMarkerVisible: false, lastValueVisible: false, title: "",
                                                lineStyle: l.key === "p50" ? LineStyle.Solid : l.key === "p25" || l.key === "p75" ? LineStyle.Dashed : LineStyle.Dotted }));
        s.setData(l.points.map((x) => ({ time: x.time as UTCTimestamp, value: x.value })));
      }
    }

    // your average cost, drawings
    if (prefs.mine && holding?.avg_cost && prefs.scale === "normal" && !compares.length)
      m.createPriceLine({ price: holding.avg_cost, color: "#c98500", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "Your avg cost" });
    const snap = (t: number) => T(nearest(times, t));
    for (const d of draw.list) {
      if (d.kind === "hline") m.createPriceLine({ price: d.a.p, color: ACCENT, lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: "" });
      else if (d.kind === "fib" && d.b) {
        for (const lv of FIB_LEVELS) m.createPriceLine({ price: d.b.p - (d.b.p - d.a.p) * lv, color: lv === 0.5 ? "#c98500" : "#9085e9", lineWidth: 1,
                                                         lineStyle: lv === 0 || lv === 1 ? LineStyle.Solid : LineStyle.Dashed, axisLabelVisible: true, title: `${(lv * 100).toFixed(1)}%` });
      } else if (d.kind === "trend" && d.b) {
        const [p, q] = [{ time: snap(d.a.t), value: d.a.p }, { time: snap(d.b.t), value: d.b.p }].sort((x, y) => x.time - y.time);
        if (p.time === q.time) continue;
        const s = add(c.addSeries(LineSeries, { color: "#d95926", lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }));
        s.setData([p, q]);
      }
    }
    if (measure) {
      const [p, q] = [{ time: snap(measure.a.t), value: measure.a.p }, { time: snap(measure.b.t), value: measure.b.p }].sort((x, y) => x.time - y.time);
      if (p.time !== q.time) {
        const s = add(c.addSeries(LineSeries, { color: measure.b.p >= measure.a.p ? UP : DOWN, lineWidth: 1, lineStyle: LineStyle.Dashed,
                                                priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }));
        s.setData([p, q]);
      }
    }

    // the advisor's drawings (numbered, in its color; a label ending in "?" is its own guess: dotted) and the
    // bar the user points at. Drawings outside the loaded bars are left out rather than squeezed onto the edge.
    const aiMarks: Mark[] = [];
    const at = (t: number) => (!daily && dateOnly(t) ? Math.min(times.length - 1, barOnOrAfterT(times, t)) : nearest(times, t));
    const seg = (a: AiPt, b2: AiPt, color: string, width: 1 | 2 | 3, style: LineStyle) => {
      const [p1, p2] = [{ time: T(at(a.t)), value: a.p }, { time: T(at(b2.t)), value: b2.p }].sort((x, y) => x.time - y.time);
      if (p1.time === p2.time) return;
      add(c.addSeries(LineSeries, { color, lineWidth: width, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false })).setData([p1, p2]);
    };
    for (const { d, n } of aiShown) {
      const faded = hl != null && hl !== n, color = faded ? "rgba(213,81,129,0.4)" : ADVISOR, width = (hl === n ? 3 : 2) as 2 | 3;
      const style = d.label.trim().endsWith("?") ? LineStyle.Dotted : LineStyle.Solid;
      const num1 = (t: number, pos: "aboveBar" | "belowBar", shape: Mark["shape"] = "circle") => aiMarks.push({ time: times[at(t)], position: pos, shape, color, text: `${n}` });
      if (d.k === "hline") m.createPriceLine({ price: d.p, color, lineWidth: width, lineStyle: style === LineStyle.Dotted ? style : LineStyle.Dashed, axisLabelVisible: true, title: `${n}` });
      else if (d.k === "invalid") m.createPriceLine({ price: d.p, color: faded ? "rgba(168,167,159,0.4)" : "#a8a79f", lineWidth: width, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: `${n} ✗` });
      else if (d.k === "band") for (const p of [d.lo, d.hi]) m.createPriceLine({ price: p, color, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: p === d.hi, title: p === d.hi ? `${n}` : "" });
      else if (d.k === "line") {
        seg(d.a, d.b, color, width, style);
        num1(d.b.t, d.b.p >= d.a.p ? "aboveBar" : "belowBar", d.arrow ? (d.b.p >= d.a.p ? "arrowUp" : "arrowDown") : "circle");
      } else if (d.k === "zone") {
        if (d.lo != null && d.hi != null) {
          seg({ t: d.from, p: d.lo }, { t: d.to, p: d.lo }, color, 1, LineStyle.Dashed);
          seg({ t: d.from, p: d.hi }, { t: d.to, p: d.hi }, color, 1, LineStyle.Dashed);
        }
        num1(d.from, "aboveBar", "square");
      } else if (d.k === "mark") num1(d.t, d.pos === "above" ? "aboveBar" : "belowBar", d.pos === "above" ? "arrowDown" : "arrowUp");
      else if (d.k === "note") {
        const i = at(d.t);
        seg({ t: times[Math.max(0, i - 2)], p: d.p }, { t: times[Math.min(times.length - 1, i + 2)], p: d.p }, color, width, style);
        num1(d.t, "aboveBar");
      }
    }
    if (pointer) aiMarks.push({ time: times[nearest(times, pointer.t)], position: "belowBar", shape: "arrowUp", color: "#f0efec", text: "◎" });
    if (span) aiMarks.push({ time: times[nearest(times, span.from)], position: "belowBar", shape: "square", color: "#f0efec", text: "[" },
                           { time: times[nearest(times, span.to)], position: "belowBar", shape: "square", color: "#f0efec", text: "]" });

    // marks: your trades, dividends and splits, insider / official trades (one marker set, sorted by time)
    const mk: Mark[] = [...aiMarks];
    if (prefs.mine) for (const t of trades) {
      const i = barOnOrAfter(times, t.date);
      if (i < 0 || (daily && times[i] - Date.parse(`${t.date}T00:00:00Z`) / 1000 > 40 * 86400)) continue;
      const f = t.split_factor ?? 1;
      mk.push({ time: times[i], position: t.side === "buy" ? "belowBar" : "aboveBar", shape: t.side === "buy" ? "arrowUp" : "arrowDown",
                color: t.side === "buy" ? "#3987e5" : "#d95926", text: `${t.side === "buy" ? "B" : "S"} ${num(t.shares * f)}` });
    }
    if (prefs.events && data) {
      for (const d of data.events.dividends) mk.push({ time: times[nearest(times, d.t + offOf(d.t))], position: "belowBar", shape: "circle", color: "#199e70", text: "D" });
      for (const s of data.events.splits) mk.push({ time: times[nearest(times, s.t + offOf(s.t))], position: "aboveBar", shape: "square", color: "#c98500", text: `Split ${s.ratio}` });
    }
    if (daily) for (const x of marks) {
      if ((x.group === "officials" && !prefs.officials) || (x.group === "insiders" && !prefs.insiders)) continue;
      const i = barOnOrAfter(times, x.date);
      if (i < 0 || times[i] - Date.parse(`${x.date}T00:00:00Z`) / 1000 > 40 * 86400) continue;
      mk.push({ time: times[i], position: x.side === "buy" ? "belowBar" : "aboveBar", shape: "circle", color: x.side === "buy" ? UP : DOWN,
                text: x.group === "officials" ? "O" : "I" });
    }
    if (prefs.news) for (const [i, items] of newsAt) mk.push({ time: times[i], position: "aboveBar", shape: "square", color: "#a8a79f", text: items.length > 1 ? `N${items.length}` : "N" });
    if (prefs.crosses) for (const e of crosses) mk.push({ time: times[e.i], position: e.kind === "golden" ? "belowBar" : "aboveBar", shape: "circle",
                                                          color: e.kind === "golden" ? "#199e70" : "#d95926", text: e.kind === "golden" ? "50↑200" : "50↓200" });
    if (prefs.events) for (const i of earnAt) mk.push({ time: times[i], position: "belowBar", shape: "square", color: "#c98500", text: "E" });
    if (prefs.reports) for (const [i, rs] of reportAt) mk.push({ time: times[i], position: "aboveBar", shape: "circle", color: "#3987e5", text: rs.length > 1 ? `R${rs.length}` : "R" });
    if (mk.length) createSeriesMarkers(m, mergeMarks(mk).map((x) => ({ ...x, time: x.time as UTCTimestamp })) as SeriesMarker<Time>[]);

    if (keep) c.timeScale().setVisibleLogicalRange(keep);
    else {
      c.timeScale().fitContent();
      cancelAnimationFrame(fitting.current);
      fitting.current = requestAnimationFrame(() => requestAnimationFrame(() => { fitting.current = 0; }));
    }
    dataKey.current = key;
    // a span the advisor asked to show (once the bars cover it)
    const f = focusRef.current;
    if (f && times[0] <= f.to) {
      focusRef.current = null;
      c.timeScale().setVisibleRange({ from: Math.max(f.from, times[0]) as UTCTimestamp, to: Math.min(f.to, times[times.length - 1]) as UTCTimestamp });
      cancelAnimationFrame(fitting.current);
      fitting.current = 0;
    }
    const r = c.timeScale().getVisibleLogicalRange();
    setStats(r ? rangeStats(bars, times, r.from, r.to, iv) : rangeStats(bars, times, 0, bars.length - 1, iv));
  }, [shown, computed, prefs.type, prefs.scale, prefs.volume, prefs.mine, prefs.events, prefs.officials, prefs.insiders, prefs.news, prefs.crosses, compares, draw.list,
      measure, trades, marks, holding, ticker, iv, prefs.range, data, daily, newsAt, crosses, lowWin, wantLook, look.p, edge, earnAt, reportAt, prefs.reports, offOf, ai, pointer, span, hl]);

  // ---------- chart session: answers draw on the advisor's layer; chart actions run when their step is shown
  const onAnswer = useCallback((answer: string, replay: boolean) => {
    const r = applyAnswer(aiRef.current, parseAnswer(answer).cmds, replay);
    aiRef.current = r.layer;
    setAi(r.layer);
    // a replayed (saved) session redraws its drawings but does not change your chart's view or indicators again
    // after a `clear`, actions of the old steps that were never shown are dropped
    const fresh = r.actions.map((a) => ({ id: ++aiSeq.current, ...a }));
    if (!replay && (fresh.length || r.cleared)) setAiQueue((q) => [...(r.cleared ? [] : q), ...fresh]);
  }, []);
  useEffect(() => {
    const due = aiQueue.filter((a) => a.step <= ai.step && !aiDone.current.has(a.id));
    if (!due.length) return;
    let next = prefs;
    for (const { id, c } of due) {
      aiDone.current.add(id);
      if (c.k === "ind") {
        const def = defOf(c.id);
        if (!def || next.indicators.length >= MAX_INDICATORS) continue;
        const params = Object.fromEntries(def.params.map((q, i) => [q.key, clampParam(q, c.params[i] ?? q.def)]));
        if (next.indicators.some((x) => x.id === c.id && def.params.every((q) => x.params[q.key] === params[q.key]))) continue;
        next = { ...next, indicators: [...next.indicators, { uid: uid(), id: c.id, params }] };
      } else if (c.k === "noind") next = { ...next, indicators: next.indicators.filter((x) => x.id !== c.id) };
      else if (c.k === "view") next = { ...next, range: c.range, interval: c.interval ?? "auto" };
      else if (c.k === "compare") {
        if (c.ticker !== ticker) setCompares((v) => (v.some((x) => x.t === c.ticker) || v.length >= COMPARE_COLORS.length ? v : [...v, { t: c.ticker, d: null }]));
      } else if (c.k === "focus") {
        if (c.example) setBack((b) => b ?? { range: prefs.range, interval: prefs.interval });   // "back to now" returns here
        focusRef.current = { from: c.from, to: c.to };
        const t0 = shownRef.current.times[0];
        if (t0 != null && c.from < t0) {                       // further back than the bars loaded: load enough
          const months = Math.ceil((Date.now() / 1000 - c.from) / (30.4 * 86400)) + 1;
          next = { ...next, range: months > 600 ? "MAX" : `${months}M`, interval: intraday(iv) && months > 2 ? "auto" : next.interval };
        } else if (chart.current && t0 != null) {
          const tl = shownRef.current.times;
          focusRef.current = null;
          chart.current.timeScale().setVisibleRange({ from: Math.max(c.from, t0) as UTCTimestamp, to: Math.min(c.to, tl[tl.length - 1]) as UTCTimestamp });
        }
      }
    }
    if (next !== prefs) setPrefs(next);
  }, [aiQueue, ai.step, prefs, ticker, iv]);
  const setAiStep = useCallback((step: number) => setAi((l) => ({ ...l, step: Math.max(1, Math.min(l.steps.length, step)) })), []);
  const keepAi = (n: number) => {
    const x = ai.draws.find((d) => d.n === n);
    if (!x) return;
    if (x.d.k === "hline") commit([...draw.list, { id: uid(), kind: "hline", a: { t: shown.times[shown.times.length - 1] ?? 0, p: x.d.p } }]);
    else if (x.d.k === "line") commit([...draw.list, { id: uid(), kind: "trend", a: x.d.a, b: x.d.b }]);
  };

  // ---------- helpers for the UI
  const addIndicator = (d: Def) => {
    if (prefs.indicators.length >= MAX_INDICATORS) return;
    set({ indicators: [...prefs.indicators, { uid: uid(), id: d.id, params: defaults(d) }] });
    setPicker(false);
  };
  /** A ready-made set of indicators (replaces the current ones), with volume on. */
  const applySetup = (ids: [string, Record<string, number>?][]) => {
    set({ volume: true, indicators: ids.flatMap(([id, p]) => { const d = defOf(id); return d ? [{ uid: uid(), id, params: { ...defaults(d), ...(p ?? {}) } }] : []; }) });
    setPicker(false);
  };
  const patchInd = (u: string, p: Partial<Instance>) => set({ indicators: prefs.indicators.map((x) => (x.uid === u ? { ...x, ...p } : x)) });
  const addCompare = (e: React.FormEvent) => {
    e.preventDefault();
    const t = cmpText.trim().toUpperCase();
    if (!t || t === ticker || compares.some((c) => c.t === t) || compares.length >= COMPARE_COLORS.length || !/^[A-Z0-9.^=\-]{1,15}$/.test(t)) return;
    setCompares([...compares, { t, d: null }]);
    setCmpText("");
  };
  const shot = () => {
    const cv = chart.current?.takeScreenshot();
    if (!cv) return;
    // The app's own stamp (the library's logo stays as drawn): what it is, and that it is data, not advice.
    const g = cv.getContext("2d");
    if (g) {
      const k = cv.width / Math.max(1, box.current?.clientWidth ?? cv.width);
      const text = `ProjectInvest · ${ticker} · ${INTERVALS.find((x) => x[0] === iv)?.[1] ?? iv} · ${localDay()} · data, not advice`;
      g.font = `${Math.round(12 * k)}px system-ui, sans-serif`;
      const w = g.measureText(text).width;
      g.fillStyle = "rgba(18,18,17,0.8)";
      g.fillRect(cv.width - w - 22 * k, 6 * k, w + 16 * k, 20 * k);
      g.fillStyle = "#c3c2b7";
      g.fillText(text, cv.width - w - 14 * k, 20 * k);
    }
    cv.toBlob((b) => {
      if (!b) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(b);
      a.download = `${ticker}-${iv}-${prefs.range}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });
  };
  const full = () => (document.fullscreenElement ? document.exitFullscreen() : page.current?.requestFullscreen())?.catch(() => undefined);
  const fullRef = useRef(full);
  fullRef.current = full;
  const [isFull, setIsFull] = useState(false);
  useEffect(() => {
    const on = () => setIsFull(!!page.current && document.fullscreenElement === page.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  const { bars, times } = shown;
  const hi = Math.min(hover ?? bars.length - 1, bars.length - 1);          // a hover from the previous bars must not point past these
  const b = bars[hi];
  const prev = hi > 0 ? bars[hi - 1].c : data?.prev_close ?? null;
  const cur = data?.currency ?? holding?.currency ?? "USD";
  const marksHere = b && !intraday(iv) ? marks.filter((x) => ((x.group === "officials" && prefs.officials) || (x.group === "insiders" && prefs.insiders)) && barOnOrAfter(times, x.date) === hi) : [];
  const fmtV = (v: number | null | undefined) => (v == null ? "–" : Math.abs(v) >= 1e6 ? vol(v) : num(v, Math.abs(v) < 10 ? 3 : 2));
  const valAt = (o: Out, i: number) => o.data[i] ?? null;
  const newsHere = b ? newsAt.get(hi) ?? [] : [];
  // your position at the price under the cursor (the holding's split-adjusted shares and average cost)
  // From your trades as of that bar's day; a typed holding without trades counts from the day it was typed.
  const held = !b || !holding ? null : trades.length ? positionAt(trades, dayOf(times[hi]))
    : holding.shares > 0 && holding.avg_cost && (!holding.first_date || dayOf(times[hi]) >= holding.first_date) ? { shares: holding.shares, avg: holding.avg_cost } : null;
  const pos = b && held ? { shares: held.shares, pl: held.shares * (b.c - held.avg), pct: b.c / held.avg - 1 } : null;
  const reportsHere = b ? reportAt.get(hi) ?? [] : [];
  const heldOn = (i: number) => (!holding || !bars[i] ? null : trades.length ? positionAt(trades, dayOf(times[i]))
    : holding.shares > 0 && holding.avg_cost && (!holding.first_date || dayOf(times[i]) >= holding.first_date) ? { shares: holding.shares, avg: holding.avg_cost } : null);
  const held0 = heldOn(bars.length - 1);
  // your position over the bars on screen: P/L at the first and at the last of them
  const strip = stats && held0 ? (() => {
    const s0 = heldOn(stats.a), s1 = heldOn(stats.b);
    const pl = (h: { shares: number; avg: number } | null, i: number) => (h ? h.shares * (bars[i].c - h.avg) : 0);
    return s1 ? { shares: s1.shares, avg: s1.avg, now: pl(s1, stats.b), change: pl(s1, stats.b) - pl(s0, stats.a) } : null;
  })() : null;
  /** The chart's state for the advisor (chart/session.ts sends the price summary only when it changed). */
  const sessionContext = (sent: Sent) => {
    const r = chart.current?.timeScale().getVisibleLogicalRange();
    const a = r ? Math.max(0, Math.floor(r.from)) : 0, z = r ? Math.min(bars.length - 1, Math.ceil(r.to)) : bars.length - 1;
    const lastI = Math.min(z, bars.length - 1);
    const pc = (x: number) => `${Math.round(x * 100)}%`;
    const layers = [
      wantLook && look.p ? `look-alikes of the last 3 months: ${edge ? "differ from random periods at some horizon" : "no different from random periods"}${look.p.outcomes_by_horizon.map((h) => ` | ${horizonText(h)}`).join("")}` : "",
      wantTiming && timing.t ? `time of day's low: ${timing.t.verdict.level}, ${timing.t.headline.start}-${timing.t.headline.end} on ${pc(timing.t.headline.share)} of ${timing.t.days} days vs ${pc(timing.t.headline.chance)} by chance` : "",
      earn?.next ? `next earnings ${earn.next} (in ${earn.in_days} days)` : "",
      prefs.news && newsAt.size ? `news on ${newsAt.size} bars: ${[...newsAt.entries()].slice(-3).map(([i, n]) => `${dayOf(times[i])} "${n[0].title.slice(0, 70)}"`).join("; ")}` : "",
      reports.length ? `saved advisor reports on ${ticker}: ${reports.slice(0, 3).map((x) => `${sqlDay(x.created_at)} "${x.title.slice(0, 50)}"`).join("; ")}` : "",
      season && season.years >= 5 && season.baselineUp != null ? `month by month: ${season.years} years, ${pc(season.baselineUp)} of all months up` : "",
    ].filter(Boolean);
    const userDraws = draw.list.map((d) => d.kind === "hline" ? `level ${fmtV(d.a.p)}` : d.kind === "trend" && d.b ? `trend line ${dayOf(d.a.t)} ${fmtV(d.a.p)} -> ${dayOf(d.b.t)} ${fmtV(d.b.p)}`
      : d.b ? `Fibonacci ${dayOf(d.a.t)} ${fmtV(d.a.p)} -> ${dayOf(d.b.t)} ${fmtV(d.b.p)}` : "");
    const aiDraws = ai.draws.map(({ d, n, step }) => `#${n} ${d.k}${d.k === "hline" || d.k === "invalid" ? ` ${fmtV(d.p)}` : d.k === "band" ? ` ${fmtV(d.lo)}-${fmtV(d.hi)}` : ""} "${d.label}"`
      + (step > ai.step ? ` (in step ${step}, not shown yet)` : "") + (aiInside(d, times, daily) ? "" : " (outside the bars loaded)"));
    const inSpan = span ? bars.filter((x) => x.t >= span.from && x.t <= span.to) : [];
    const now = new Date();
    return chartContext({
      now: `${now.toLocaleString("en-US", { weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "short" })}`,
      ticker, interval: iv, range: prefs.range, currency: cur, tz: data?.tz ?? null, bars: bars.slice(a, z + 1),
      indicators: computed.filter((c) => c.outs.length).map((c) => c.outs[0].kind === "zone"
        // zones as text: "S/R zones: R1 ×3 195.2-196.8; S2 ×4 180.1-181.9" (the values are bands, not one number)
        ? { label: `S/R zones (×touches, low-high): ${c.outs.map((o) => `${o.name} ${fmtV(o.base ?? null)}-${fmtV(o.data[lastI] ?? null)}`).join("; ")}`, values: [] }
        : { label: label(c.def, { ...defaults(c.def), ...c.x.params }), values: c.outs.map((o) => o.data[lastI] ?? null) }),
      layers, userDraws: userDraws.filter(Boolean), aiDraws, nextNumber: nextNumber(ai),
      pointer: pointer ? { ...pointer, bar: bars[nearest(times, pointer.t)] ?? null } : null,
      span: span && inSpan.length ? { ...span, bars: inSpan } : null,
      position: held0 ? `${num(held0.shares)} shares at average cost ${fmtV(held0.avg)}` : null,
    }, sent);
  };
  const openSession = () => { setPanel(true); setTab("advisor"); };
  /** "Teach me this indicator": asks the advisor in the chart session. */
  const askAbout = (q: string) => { openSession(); setAskNow({ q, id: Date.now() }); };
  const goBack = () => {
    if (!back) return;
    set({ range: back.range, interval: back.interval });
    setBack(null);
    chart.current?.timeScale().fitContent();
  };

  if (!server) return (
    <div className="card empty"><h2>Full chart</h2><p>The full chart page works with the PC app.</p><button className="btn" onClick={onBack}>← Back</button></div>
  );

  return (
    <div className="pro" ref={page}>
      <div className="pro-bar">
        <button className="btn sm" onClick={onBack} aria-label="Back">←</button>
        <form onSubmit={(e) => { e.preventDefault(); const t = symText.trim().toUpperCase(); if (t && t !== ticker) window.location.hash = `#/chart/${encodeURIComponent(t)}`; }}>
          <input className="pro-sym" value={symText} onChange={(e) => setSymText(e.target.value)} aria-label="Symbol" title="Type a symbol and press Enter" />
        </form>
        {holdings.length > 1 && (
          <select value={holdings.some((h) => h.ticker === ticker) ? ticker : ""} aria-label="Your holdings" title="Switch to one of your holdings"
                  onChange={(e) => { if (e.target.value) window.location.hash = `#/chart/${encodeURIComponent(e.target.value)}`; }}>
            <option value="">Your holdings…</option>
            {holdings.map((h) => <option key={h.ticker} value={h.ticker}>{h.ticker}</option>)}
          </select>
        )}
        <select value={prefs.interval} onChange={(e) => set({ interval: e.target.value })} aria-label="Bar size" title="Bar size">
          {INTERVALS.map(([v, l]) => <option key={v} value={v}>{v === "auto" ? `Auto (${INTERVALS.find((x) => x[0] === autoInterval(prefs.range))?.[1]})` : l}</option>)}
        </select>
        <RangePicker ranges={RANGES} value={prefs.range} onChange={(r) => set({ range: r })} />
        <select value={prefs.type} onChange={(e) => set({ type: e.target.value as Prefs["type"] })} aria-label="Chart type">
          {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <div className="seg" role="group" aria-label="Price scale">
          {SCALES.map(([v, l]) => <button key={v} className={prefs.scale === v ? "on" : ""} onClick={() => set({ scale: v })}>{l}</button>)}
        </div>
        <button className="btn sm" onClick={() => setPicker(true)} title="Add an indicator (Alt+I)">+ Indicator</button>
        {onAsk && <button className={`btn sm ask-chart ${panel && tab === "advisor" ? "on" : ""}`} onClick={openSession}
                          title="Talk with the advisor about this chart: it explains, draws and teaches here (Claude Code on this PC)">✦ Advisor on the chart</button>}
        <div className="spacer" />
        <button className="btn sm ghost" onClick={() => chart.current?.timeScale().fitContent()} title="Show all bars (Alt+R)">Fit</button>
        <button className="btn sm ghost" onClick={shot} title="Save the chart as a PNG image">Snapshot</button>
        <button className={`btn sm ghost ${isFull ? "on" : ""}`} onClick={full} aria-pressed={isFull} title={isFull ? "Leave full screen (Esc)" : "Full screen (Alt+Enter)"}>⛶ {isFull ? "Exit" : "Full screen"}</button>
        <button className={`btn sm ghost ${panel ? "on" : ""}`} onClick={() => setPanel(!panel)} aria-pressed={panel} title="Side panel" aria-label="Side panel">☰</button>
      </div>

      <div className={`pro-body ${panel ? "" : "no-panel"} ${panel && tab === "advisor" ? "wide-panel" : ""}`}>
        <div className="pro-tools" role="toolbar" aria-label="Drawing tools">
          {TOOLS.map(([t, l, k]) => (
            <button key={t} className={tool === t ? "on" : ""} onClick={() => pickTool(t)} title={`${l} (${k})`} aria-pressed={tool === t}>
              <ToolIcon t={t} />
            </button>
          ))}
          <hr />
          <button className={prefs.magnet ? "on" : ""} onClick={() => set({ magnet: !prefs.magnet })} title="Magnet: snap to open/high/low/close" aria-pressed={prefs.magnet}><ToolIcon t="magnet" /></button>
          <button onClick={undo} disabled={!draw.undo.length} title="Undo (Ctrl+Z)"><ToolIcon t="undo" /></button>
          <button onClick={redo} disabled={!draw.redo.length} title="Redo (Ctrl+Y)"><ToolIcon t="redo" /></button>
          <button onClick={() => draw.list.length && commit([])} disabled={!draw.list.length} title="Remove all drawings"><ToolIcon t="trash" /></button>
        </div>

        <div className="pro-chart">
          <div className="pro-legend">
            <div><b>{ticker}</b> <span className="muted">{INTERVALS.find((x) => x[0] === iv)?.[1] ?? iv} · {cur}{data?.tz ? ` · ${data.tz}` : ""}</span>
              {b && <span className="ohlc">
                {" "}O <i>{fmtV(b.o)}</i> H <i>{fmtV(b.h)}</i> L <i>{fmtV(b.l)}</i> C <i className={prev != null && b.c >= prev ? "up" : "down"}>{fmtV(b.c)}</i>
                {prev ? <i className={b.c >= prev ? "up" : "down"}> {b.c - prev >= 0 ? "+" : ""}{fmtV(b.c - prev)} ({pct((b.c - prev) / prev)})</i> : null}
                {b.v > 0 && <> Vol <i>{vol(b.v)}</i></>}
                <span className="muted"> · {fmtTime(times[hi], intraday(iv))}</span></span>}
            </div>
            {compares.map((c, k) => {
              const cb = c.d?.bars, j = cb?.length && b ? nearest(cb.map((x) => x.t + (c.d?.gmtoffset ?? 0)), times[hi]) : -1;   // nearest point for the legend
              return <div key={c.t}><span style={{ color: COMPARE_COLORS[k % COMPARE_COLORS.length] }}>{c.t}</span>{" "}
                {c.err ? <span className="muted">{c.err}</span> : cb && j >= 0 ? <i>{price(cb[j].c, c.d?.currency)}</i> : <span className="muted">loading…</span>}</div>;
            })}
            {computed.map(({ x, def, outs }) => (
              <div key={x.uid} className={x.hidden ? "muted" : ""}>
                <button type="button" className="ind-name" onClick={() => setEditing(x.uid)} title="Settings">{label(def, { ...defaults(def), ...x.params })}</button>
                {outs.map((o) => <i key={o.name} style={{ color: o.kind === "zone" ? o.color.replace(/,[\d.]+\)$/, ",1)") : o.color }}>
                  {o.kind === "zone" ? ` ${o.name.split(" ")[0]} ${fmtV(o.base ?? null)}–${fmtV(valAt(o, hi))}` : ` ${fmtV(valAt(o, hi))}`}</i>)}
              </div>
            ))}
            {wantLook && look.p?.query_dates && <div className="pro-news">Shaded: the recent shape ({look.p.query_dates[0]} to {look.p.query_dates[1]}) matched against past periods</div>}
            {lowWin && <div className="pro-news">Shaded: {lowWin.start}-{lowWin.end}, when the day's low usually came{lowWin.weak ? " (weak hint)" : ""}</div>}
            {pos && prefs.mine && <div>Your {num(pos.shares)} shares then, at this price: <i className={pos.pl >= 0 ? "up" : "down"}>{signedMoney(pos.pl, holding?.currency ?? cur)} ({pct(pos.pct)})</i></div>}
            {prefs.news && newsHere.slice(0, 2).map((n, k) => <div key={`n${k}`} className="pro-news">N · {n.title}{n.publisher ? <span className="muted"> ({n.publisher})</span> : null}</div>)}
            {prefs.reports && reportsHere.map((r) => <div key={`r${r.id}`} className="pro-news">R · Advisor report: {r.title}</div>)}
            {prefs.events && earnAt.has(hi) && <div className="pro-news">E · Earnings report around this day</div>}
            {marksHere.map((x, k) => <div key={k} className={x.side === "buy" ? "up" : "down"}>{x.group === "officials" ? "Official" : "Insider"} {x.side}: {x.who.slice(0, 3).join(", ")}{x.n > 3 ? ` +${x.n - 3}` : ""}</div>)}
          </div>
          {(pending || measure || tool !== "cursor") && (
            <div className="pro-hint">
              {measure ? <Measured a={measure.a} b={measure.b} times={times} iv={iv} cur={cur} />
                : pending ? "Click the second point (Esc to cancel)"
                : tool === "hline" ? "Click a price to draw a line" : "Click the first point"}
            </div>
          )}
          {loading && <div className="pro-loading"><span className="spinner" /></div>}
          {err && <div className="pro-err">{err}</div>}
          {back && <button className="pro-back" onClick={goBack}>← Back to now</button>}
          {data?.clamped && <div className="pro-note">{iv} bars only go back {data.days} days (Yahoo's limit): pick a larger bar size for a longer view.</div>}
          <div ref={box} className={`pro-canvas ${tool !== "cursor" ? "drawing" : ""}`} />
        </div>

        {/* always mounted (hidden when the panel is closed): an answer in progress keeps arriving and the
            saved session is not replayed twice */}
        {(<div className="pro-right" hidden={!panel}>
        {onAsk && (
          <div className="pro-tabs" role="tablist">
            <button role="tab" aria-selected={tab === "info"} className={tab === "info" ? "on" : ""} onClick={() => setTab("info")}>Chart</button>
            <button role="tab" aria-selected={tab === "advisor"} className={tab === "advisor" ? "on" : ""} onClick={() => setTab("advisor")}>
              ✦ Advisor{ai.draws.length ? ` · ${ai.draws.length}` : ""}</button>
          </div>
        )}
        {onAsk && (
          // kept mounted while the Chart tab is shown, so an answer in progress keeps arriving
          <aside className="pro-side pro-side-advisor" hidden={tab !== "advisor"}>
            <ChartSession ticker={ticker} context={sessionContext} onAnswer={onAnswer} layer={ai} onStep={setAiStep}
                          onReset={() => { setAi(emptyLayer()); aiRef.current = emptyLayer(); setAiQueue([]); setPointer(null); setSpan(null); setBack(null); }}
                          pointing={pointing} onPoint={(m) => { spanStart.current = null; setPointing(m); }} hasPointer={!!pointer} hasSpan={!!span}
                          onClearPick={() => { setPointer(null); setSpan(null); }} hasUserDraws={draw.list.length > 0} onKeep={keepAi}
                          onHighlight={setHl} askNow={askNow} />
          </aside>
        )}
        {(
          <aside className="pro-side" hidden={!!onAsk && tab !== "info"}>
            {facts.length > 0 && (
              <section>
                <h4>What the chart shows</h4>
                <ul className="pro-facts">
                  {facts.map((f) => <li key={f.id} className={f.tone}><span>{f.text}</span>{f.detail && <small className="muted"> {f.detail}</small>}</li>)}
                </ul>
                <p className="muted small">Facts from the bars, not advice or a forecast.</p>
              </section>
            )}
            {/* first load: keep the facts' place, so the sections below do not jump down when the bars arrive */}
            {!facts.length && !data && !err && (
              <section aria-hidden><h4>What the chart shows</h4><div className="skeleton" style={{ height: FACTS_SPACE }} /></section>
            )}
            <section>
              <h4>ProjectInvest layers</h4>
              <label className="pro-check" title={daily ? "" : "Needs daily bars (1D)"}>
                <input type="checkbox" checked={prefs.lookalikes} onChange={() => set({ lookalikes: !prefs.lookalikes })} /> What followed look-alikes
              </label>
              {prefs.lookalikes && (iv !== "1d" ? <p className="muted small">Shown on daily bars (pick 1D).</p>
                : look.busy ? <p className="muted small"><span className="spinner" /> Searching past periods shaped like the last 3 months (the first search takes a while)…</p>
                : look.err ? <p className="err small">{look.err}</p>
                : look.p ? (
                  <div className="pro-look">
                    <p className="small">The shaded part is the recent shape. The lines ahead show what followed past periods shaped like it (median, middle half, 8 in 10){edge ? "." : ": grey, because they did no better or worse than random periods."} Not a forecast.</p>
                    {look.p.outcomes_by_horizon.map((h) => (
                      <p key={h.horizon_days} className="small">{horizonText(h)} <span className="muted">Verdict: {VERDICT[h.verdict]}.</span></p>
                    ))}
                    <p className="muted small">{look.p.interpretation}</p>
                  </div>
                ) : null)}
              <label className="pro-check" title={intraday(iv) ? "" : "Needs intraday bars"}>
                <input type="checkbox" checked={prefs.usualLow} onChange={() => set({ usualLow: !prefs.usualLow })} /> Usual time of the day's low
              </label>
              {prefs.usualLow && (!intraday(iv) ? <p className="muted small">Shown on intraday bars (pick 1D or 5D).</p>
                : timing.busy ? <p className="muted small"><span className="spinner" /> Reading the time-of-day statistics…</p>
                : timing.err ? <p className="err small">{timing.err}</p>
                : timing.t ? <TimingNote t={timing.t} /> : null)}
              <label className="pro-check"><input type="checkbox" checked={prefs.news} onChange={() => set({ news: !prefs.news })} /> News on the bars (N)</label>
              <label className="pro-check"><input type="checkbox" checked={prefs.reports} onChange={() => set({ reports: !prefs.reports })} /> Your advisor reports (R)</label>
              {prefs.reports && reports.length > 0 && (
                <ul className="pro-reports">
                  {reports.slice(0, 6).map((r) => <li key={r.id}><a href={`#/advisor?report=${r.id}`}>{sqlDay(r.created_at)} · {r.title}</a>{(() => {
                    const i = barOnOrAfter(times, sqlDay(r.created_at));
                    return i >= 0 && bars.length ? <small className={bars[bars.length - 1].c >= bars[i].c ? "up" : "down"}> since then {pct(bars[bars.length - 1].c / bars[i].c - 1)}</small> : null;
                  })()}</li>)}
                </ul>
              )}
              <label className="pro-check" title={iv === "1d" ? "" : "Needs daily bars"}><input type="checkbox" checked={prefs.crosses} disabled={iv !== "1d"} onChange={() => set({ crosses: !prefs.crosses })} /> 50/200-day average crosses</label>
              {prefs.crosses && iv === "1d" && !crosses.length && <p className="muted small">No crosses in the bars shown.</p>}
            </section>
            <section>
              <h4>Visible range</h4>
              {stats ? (
                <dl className="pro-stats">
                  <dt>Change</dt><dd className={stats.last >= stats.first ? "up" : "down"}>{pct(stats.last / stats.first - 1)}</dd>
                  <dt>High</dt><dd>{price(stats.hi, cur)} <small>{fmtTime(stats.hiT, false)}</small></dd>
                  <dt>Low</dt><dd>{price(stats.lo, cur)} <small>{fmtTime(stats.loT, false)}</small></dd>
                  <dt>Off the high</dt><dd>{pct(stats.last / stats.hi - 1)}</dd>
                  <dt>Biggest drop</dt><dd className="down">{pct(stats.dd)}</dd>
                  {stats.vol != null && <><dt>Volatility (yr)</dt><dd>{pct(stats.vol, false, 1)}</dd></>}
                  {stats.avgV > 0 && <><dt>Avg volume</dt><dd>{vol(stats.avgV)}</dd></>}
                  <dt>Bars</dt><dd>{stats.n}</dd>
                  {strip && prefs.mine && <>
                    <dt className="pro-you">Your position</dt><dd className="pro-you">{num(strip.shares)} at {price(strip.avg, holding?.currency ?? cur)}</dd>
                    <dt>Your P/L at the end</dt><dd className={strip.now >= 0 ? "up" : "down"}>{signedMoney(strip.now, holding?.currency ?? cur)}</dd>
                    <dt>Change on screen</dt><dd className={strip.change >= 0 ? "up" : "down"}>{signedMoney(strip.change, holding?.currency ?? cur)}</dd>
                  </>}
                </dl>
              ) : <p className="muted small">No bars.</p>}
            </section>
            <section>
              <h4>Indicators <button className="link" onClick={() => setPicker(true)}>+ Add</button></h4>
              {!inds.length && <p className="muted small">None yet. Moving averages, RSI, MACD and more.</p>}
              {inds.map(({ x, def }) => (
                <div key={x.uid} className="pro-item">
                  <button className="link" onClick={() => setEditing(editing === x.uid ? null : x.uid)} title="Settings">{label(def, { ...defaults(def), ...x.params })}</button>
                  <span className="spacer" />
                  {onAsk && <button className="icon" title="Ask the advisor to teach this indicator on this chart" aria-label="Ask the advisor about this indicator"
                                    onClick={() => askAbout(`Teach me ${label(def, { ...defaults(def), ...x.params })} on this chart: what it measures, what it says now, and when it misleads. Show it step by step.`)}>?</button>}
                  <button className="icon" onClick={() => patchInd(x.uid, { hidden: !x.hidden })} title={x.hidden ? "Show" : "Hide"}>{x.hidden ? "◌" : "●"}</button>
                  <button className="icon" onClick={() => set({ indicators: prefs.indicators.filter((y) => y.uid !== x.uid) })} title="Remove" aria-label="Remove">×</button>
                  {editing === x.uid && (
                    <div className="pro-params">
                      {def.params.length ? def.params.map((p) => (
                        <label key={p.key}>{p.label}
                          <input type="number" min={p.min} max={p.max} step={p.step ?? 1} defaultValue={x.params[p.key] ?? p.def}
                                 onBlur={(e) => patchInd(x.uid, { params: { ...x.params, [p.key]: clampParam(p, Number(e.target.value)) } })}
                                 onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
                        </label>
                      )) : <span className="muted small">No settings.</span>}
                      <p className="muted small">{def.about}</p>
                    </div>
                  )}
                </div>
              ))}
            </section>
            <section>
              <h4>Compare</h4>
              <form onSubmit={addCompare} className="pro-cmp">
                <input value={cmpText} onChange={(e) => setCmpText(e.target.value)} placeholder="SPY, QQQ, MSFT…" aria-label="Symbol to compare" />
                <button className="btn sm" type="submit">Add</button>
              </form>
              {compares.map((c, k) => (
                <div key={c.t} className="pro-item"><span style={{ color: COMPARE_COLORS[k % COMPARE_COLORS.length] }}>● {c.t}</span>
                  <span className="spacer" /><button className="icon" onClick={() => setCompares(compares.filter((y) => y.t !== c.t))} title="Remove" aria-label="Remove">×</button></div>
              ))}
              {!!compares.length && <p className="muted small">Shown as % change from the first bar on screen.</p>}
            </section>
            <section>
              <h4>On the chart</h4>
              <label className="pro-check"><input type="checkbox" checked={prefs.volume} onChange={() => set({ volume: !prefs.volume })} /> Volume</label>
              <label className="pro-check"><input type="checkbox" checked={prefs.mine} onChange={() => set({ mine: !prefs.mine })} /> Your trades and average cost</label>
              <label className="pro-check"><input type="checkbox" checked={prefs.events} onChange={() => set({ events: !prefs.events })} /> Dividends and splits</label>
              <label className="pro-check"><input type="checkbox" checked={prefs.officials} onChange={() => set({ officials: !prefs.officials })} /> Officials' trades (O)</label>
              <label className="pro-check"><input type="checkbox" checked={prefs.insiders} onChange={() => set({ insiders: !prefs.insiders })} /> Company insiders' trades (I)</label>
              {(prefs.officials || prefs.insiders) && intraday(iv) && <p className="muted small">Trade marks show on daily or longer bars.</p>}
            </section>
            {season && season.years >= 3 && (
              <section>
                <h4>Month by month</h4>
                <div className="pro-season">
                  {season.months.map((m) => (
                    <div key={m.month} className={m.avg == null || season.baselineUp == null ? "" : m.avg >= 0 ? "up" : "down"} title={monthNote(m, season.baselineUp)}>
                      <b>{MONTHS[m.month]}</b><span>{m.avg == null ? "–" : `${m.avg >= 0 ? "+" : ""}${m.avg.toFixed(1)}%`}</span>
                      <small>{m.upShare == null ? "" : `${Math.round(m.upShare * 100)}% up`}</small>
                    </div>
                  ))}
                </div>
                <p className="muted small">Average move of each calendar month over {season.years} years{season.baselineUp != null ? `; ${Math.round(season.baselineUp * 100)}% of all months were up, the baseline to compare with` : ""}. History, not a forecast: hover a month for its count.</p>
              </section>
            )}
            <section>
              <h4>Drawings</h4>
              {!draw.list.length && <p className="muted small">Pick a tool on the left, then click the chart.</p>}
              {draw.list.map((d) => (
                <div key={d.id} className="pro-item">
                  <span>{d.kind === "hline" ? `Line at ${price(d.a.p, cur)}` : d.kind === "fib" ? "Fibonacci levels" : "Trend line"}</span>
                  <span className="spacer" /><button className="icon" onClick={() => commit(draw.list.filter((y) => y.id !== d.id))} title="Remove" aria-label="Remove">×</button>
                </div>
              ))}
            </section>
            <p className="muted small pro-legal">
              Indicators are calculations on past prices, not advice. Prices are adjusted for splits (older prices may also be adjusted for dividends).
              Charts: TradingView Lightweight Charts™, Copyright (c) 2026 TradingView, Inc., Apache License 2.0,{" "}
              <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">tradingview.com</a> (<a href="/third-party-licenses.txt" target="_blank" rel="noreferrer">licenses</a>).
              This app is not made or endorsed by TradingView. TradingView® is a registered trademark of TradingView, Inc.
            </p>
          </aside>
        )}
        </div>)}
      </div>

      {picker && <IndicatorPicker onPick={addIndicator} onSetup={applySetup} onClose={() => setPicker(false)} full={prefs.indicators.length >= MAX_INDICATORS} />}
    </div>
  );
}

function Measured({ a, b, times, iv, cur }: { a: Pt; b: Pt; times: number[]; iv: string; cur: string }) {
  const n = Math.abs(nearest(times, b.t) - nearest(times, a.t));
  const days = Math.round(Math.abs(b.t - a.t) / 86400);
  const d = b.p - a.p;
  return <span className={d >= 0 ? "up" : "down"}>{d >= 0 ? "+" : ""}{price(d, cur)} ({pct(a.p ? d / a.p : 0)}) · {n} bars{!intraday(iv) || days ? ` · ${days} days` : ""}</span>;
}

/** The time-of-day result in words: always with the chance baseline, and never called a pattern below "tendency". */
function TimingNote({ t }: { t: Timing }) {
  const lv = t.verdict.level, h = t.headline, pc = (x: number) => `${Math.round(x * 100)}%`;
  if (lv === "insufficient") return <p className="muted small">Not enough intraday history: {t.verdict.reason}</p>;
  return (
    <div className="pro-look">
      {lv === "tendency" ? <p className="small">Shaded: {h.start}-{h.end}, where the day's low fell on {pc(h.share)} of {t.days} days vs {pc(h.chance)} by chance. A real tendency that held on the newest days.</p>
        : lv === "weak" ? <p className="small">Lightly shaded: {h.start}-{h.end} held the low on {pc(h.share)} of days vs {pc(h.chance)} by chance. A weak hint only, not something to rely on.</p>
        : <p className="small">No reliable time of day: the best window ({h.start}-{h.end}, {pc(h.share)} vs {pc(h.chance)} by chance) is what chance gives, so nothing is shaded.</p>}
      <p className="muted small">{t.days} trading days, {t.slot_minutes}-minute slots, exchange time. More on the Timing tab.</p>
    </div>
  );
}

/** Ready-made sets: one click instead of adding indicators one by one. */
const SETUPS: { name: string; about: string; ids: [string, Record<string, number>?][] }[] = [
  { name: "Trend + momentum", about: "EMA 21, SMA 50 and 200 on the price, volume, momentum waves and MACD below",
    ids: [["ema", { n: 21 }], ["sma", { n: 50 }], ["sma", { n: 200 }], ["waves"], ["macd"]] },
  { name: "Classic", about: "SMA 50 and 200, volume, RSI", ids: [["sma", { n: 50 }], ["sma", { n: 200 }], ["rsi"]] },
];

function IndicatorPicker({ onPick, onSetup, onClose, full }: { onPick: (d: Def) => void; onSetup: (ids: [string, Record<string, number>?][]) => void;
                                                               onClose: () => void; full: boolean }) {
  const [q, setQ] = useState("");
  const ql = q.trim().toLowerCase();
  const byName = DEFS.filter((d) => !ql || `${d.name} ${d.id}`.toLowerCase().includes(ql));
  const list = byName.length ? byName : DEFS.filter((d) => d.about.toLowerCase().includes(ql));
  const groups = [...new Set(list.map((d) => d.group))];
  return (
    <Modal title="Indicators" onClose={onClose} wide>
      <input autoFocus className="pro-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search: RSI, moving average, volume…" aria-label="Search indicators" />
      {!ql && <div className="pro-setups">
        {SETUPS.map((x) => (
          <button key={x.name} className="pro-pick" onClick={() => onSetup(x.ids)}>
            <b>{x.name}</b> <small className="muted">replaces the current ones</small><span className="muted small">{x.about}</span>
          </button>))}
      </div>}
      {full && <p className="note">Up to {MAX_INDICATORS} indicators at once: remove one first.</p>}
      <div className="pro-picker">
        {groups.map((g) => (
          <div key={g}>
            <h4>{g}</h4>
            {list.filter((d) => d.group === g).map((d) => (
              <button key={d.id} className="pro-pick" disabled={full} onClick={() => onPick(d)}>
                <b>{d.name}</b> <small className="muted">{d.overlay ? "on price" : "own pane"}</small>
                <span className="muted small">{d.about}</span>
              </button>
            ))}
          </div>
        ))}
        {!list.length && <p className="muted">Nothing matches “{q}”.</p>}
      </div>
    </Modal>
  );
}

const ICONS: Record<string, string> = {
  cursor: "M5 3l14 8-6 1.5L10 19z",
  hline: "M3 12h18M6 9v6M18 9v6",
  trend: "M4 19L20 5M4 19a1.5 1.5 0 1 0 0 .01M20 5a1.5 1.5 0 1 0 0 .01",
  fib: "M3 5h18M3 9.5h18M3 13h18M3 16h18M3 20h18",
  measure: "M4 20L20 4M4 20v-5M4 20h5M20 4v5M20 4h-5",
  magnet: "M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z",
  undo: "M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10h-3",
  redo: "M15 7l5 5-5 5M20 12H9a5 5 0 0 0 0 10h3",
  trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
};
function ToolIcon({ t }: { t: string }) {
  return <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden><path d={ICONS[t]} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
