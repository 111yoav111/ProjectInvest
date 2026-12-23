import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { asList } from "./asList";
import { sectionTitle } from "./sectionTitle";
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type Chart, type Report, type ReportMeta } from "../api";
import { SERIES, sqlTime } from "../format";
import { extLink, hostOf, safeUrl } from "../safe";
import type { MapHandle } from "./ReportMap";
import type { MapNode } from "./reportGraph";
import { asScene, type Scene } from "../pictures/scene";

// The map, its chat and the side-by-side compare load when a map is first shown: the report list opens without them.
const ReportMap = lazy(() => import("./ReportMap").then((m) => ({ default: m.ReportMap })));
const PictureView = lazy(() => import("../pictures/PictureView").then((m) => ({ default: m.PictureView })));
const MapChat = lazy(() => import("./MapChat").then((m) => ({ default: m.MapChat })));
const CompareView = lazy(() => import("./CompareView").then((m) => ({ default: m.CompareView })));

/** A side-by-side table in a section (`compare` gives it ready): the first column names the row. */
type SecTable = { columns: string[]; rows: (string | number)[][]; flags?: string[] };

/** A point is text, or text with its own source (the fact check keeps figures that carry a URL and date). */
type Point = string | { text?: string; url?: string; date?: string };
const pointText = (p: unknown) => (typeof p === "string" ? p : String((p as { text?: unknown })?.text ?? ""));
type Facts = { status?: string; verified?: number; total?: number; against?: string };

type Flag = { source: string; text: string };
const SIGNAL_LABEL: Record<string, string> = { bullish: "Bullish", bearish: "Bearish", neutral: "Neutral", mixed: "Mixed", "n/a": "No data" };

/** Scans and analyses open on the map; the text view is one click away (and the only view for other reports). */
const hasMap = (r: Report) => (r.body.sections ?? []).length >= 2;

export function ReportView({ report: saved }: { report: Report }) {
  const [showOpinion, setShowOpinion] = useState(false);
  const [mode, setMode] = useState<"picture" | "map" | "text" | null>(null);
  // facts the map chat adds or removes come back as the saved body
  const [body, setBody] = useState(saved.body);
  useEffect(() => setBody(saved.body), [saved]);
  const report = body === saved.body ? saved : { ...saved, body };
  const b = report.body;
  // pictures the advisor drew for this question (backend/invest/pictures.py): the first thing shown
  const drawn = (b as { scenes?: unknown }).scenes;
  const scenes = (Array.isArray(drawn) ? drawn : []).map(asScene).filter((x): x is Scene => !!x).slice(0, 4);
  const view = mode ?? (scenes.length ? "picture" : hasMap(report) && (report.kind === "scan" || report.kind === "analysis" || report.kind === "portfolio-map") ? "map" : "text");
  const facts = (b.checked as { facts?: Facts } | undefined)?.facts;
  // compare with another stock's scan (single-stock scans and analyses only)
  const one = (r: { kind: string; tickers: string[] }) => (r.kind === "scan" || r.kind === "analysis") && r.tickers.length === 1;
  const [others, setOthers] = useState<ReportMeta[] | null>(null);
  const [other, setOther] = useState<Report | null>(null);
  const [cmpErr, setCmpErr] = useState<string | null>(null);
  useEffect(() => { setOther(null); setOthers(null); setCmpErr(null); }, [saved.id]);
  const listOthers = () => api.reports().then((rs) => {
    const seen = new Set([report.tickers[0]]);
    setOthers(rs.filter((r) => one(r) && !seen.has(r.tickers[0]) && (seen.add(r.tickers[0]), true)));
  }).catch((e) => setCmpErr(String((e as Error).message || e)));
  const pick = (id: number) => api.report(id).then((r) => { setOther(r); setCmpErr(null); }).catch((e) => setCmpErr(String((e as Error).message || e)));
  // prompt-injection flags the server noted while the advisor read its sources (chat.py)
  const raw = (b as { injection_flags?: unknown }).injection_flags;
  const flags = Array.isArray(raw) ? raw.filter((f): f is Flag => !!f && typeof f.text === "string" && typeof f.source === "string").slice(0, 20) : [];
  return (
    <div>
      <div className="card-head">
        <div>
          <h2 style={{ fontSize: 18 }}>{report.title}</h2>
          <div className="muted small">{sqlTime(report.created_at)?.toLocaleString() ?? report.created_at} · {report.kind === "preopen" ? "pre-open" : report.kind === "portfolio-map" ? "built from your saved scans" : report.kind} · via {report.source}</div>
        </div>
        <div className="rv-tools">
        {hasMap(report) && one(report) && !other && view === "map" && (others == null
          ? <button type="button" className="btn sm" onClick={listOthers}>Compare with…</button>
          : others.length ? <select className="cmp-pick" aria-label="Compare with another stock's scan" defaultValue=""
                                    onChange={(e) => e.target.value && pick(Number(e.target.value))}>
              <option value="" disabled>Pick a stock…</option>
              {others.map((r) => <option key={r.id} value={r.id}>{r.tickers[0]} · {sqlTime(r.created_at)?.toLocaleDateString() ?? r.created_at}</option>)}
            </select>
          : <span className="muted small">No other stock scanned yet</span>)}
        {(hasMap(report) || scenes.length > 0) && !other && (
          <div className="seg" role="group" aria-label="Report view">
            {scenes.length > 0 && <button className={view === "picture" ? "on" : ""} aria-pressed={view === "picture"} onClick={() => setMode("picture")}>Picture</button>}
            {hasMap(report) && <button className={view === "map" ? "on" : ""} aria-pressed={view === "map"} onClick={() => setMode("map")}>Map</button>}
            <button className={view === "text" ? "on" : ""} aria-pressed={view === "text"} onClick={() => setMode("text")}>Text</button>
          </div>
        )}
        </div>
      </div>
      {cmpErr && <p className="err small">{cmpErr}</p>}
      {other ? <Suspense fallback={<div className="skeleton map-sk" />}><CompareView left={report} right={other} onClose={() => setOther(null)} /></Suspense>
        : view === "picture" ? (
        <div className="rep-pics">
          <p className="summary">{b.summary}</p>
          <Suspense fallback={<div className="skeleton map-sk" />}>{scenes.map((x, i) => <PictureView key={i} scene={x} />)}</Suspense>
          <p className="muted small">Not financial advice. Data can be delayed or wrong; verify with the sources.</p>
        </div>
      ) : view === "map" ? (
        <>
          <Suspense fallback={<div className="skeleton map-sk" />}><MapWithChat report={report} onBody={setBody} /></Suspense>
          <p className="muted small" style={{ marginTop: 12 }}>Not financial advice. Data can be delayed or wrong; verify with the sources.</p>
        </>
      ) : <>
      <p className="summary">{b.summary}</p>
      {b.checked && (
        <div className="report-check" title="When this report was saved, its prices were compared with the live market.">
          <span>✓ Checked {b.checked.at}</span>
          {facts?.status === "checked" && (facts.total ?? 0) > 0 && (
            <span className={`fact-badge ${facts.verified === facts.total ? "" : "part"}`}
                  title={`Figures in points that match ${facts.against ?? "the tool output"}. Points that did not were removed and are listed under Data gaps.`}>
              Verified {facts.verified}/{facts.total}
            </span>
          )}
          {facts?.status === "pending" && <span className="warn-text">Figures not checked yet</span>}
          {Object.entries(b.checked.prices ?? {}).map(([t, p]) => (
            <span key={t}><b>{t}</b> {p.price} {p.currency ?? ""}{p.last_trade ? ` · last trade ${p.last_trade}` : ""}</span>
          ))}
          {b.checked.unverified?.length ? <span className="warn-text">No live price to check: {b.checked.unverified.join(", ")}</span> : null}
          {b.checked.sources != null && <span>{b.checked.sources} sources</span>}
          <span>Prices move: this is a snapshot of that moment.</span>
        </div>
      )}

      {(b.sections ?? []).length > 0 && (
        <div className="table-wrap" style={{ marginBottom: 8 }}>
          <table>
            <thead><tr><th scope="col">Area</th><th scope="col" style={{ textAlign: "left" }}>Signal</th><th scope="col" style={{ textAlign: "left" }}>Key point</th></tr></thead>
            <tbody>
              {b.sections!.map((s, i) => (
                <tr key={i}>
                  <td><a href={`#sec-${i}`} style={{ color: "inherit" }}>{sectionTitle(String(s.title))}</a></td>
                  <td style={{ textAlign: "left" }}><span className={`signal ${s.signal ?? "n/a"}`}>{SIGNAL_LABEL[s.signal ?? "n/a"]}</span></td>
                  <td style={{ textAlign: "left", whiteSpace: "normal" }} className="small">{pointText(asList(s.points)[0])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(b.sections ?? []).map((s, i) => (
        <div className="section" id={`sec-${i}`} key={i}>
          <h3>{sectionTitle(String(s.title))} <span className={`signal ${s.signal ?? "n/a"}`}>{SIGNAL_LABEL[s.signal ?? "n/a"]}</span></h3>
          {asList(s.points).length > 0 && <ul>{(asList(s.points) as Point[]).map((p, j) => (
            <li key={j}>{pointText(p)}{typeof p === "object" && p && (p as { source?: unknown }).source === "chat" ? <span className="muted small"> · added in chat, not fact-checked</span> : null}{typeof p === "object" && p && safeUrl(p.url) ? <> <a className="small" {...extLink(p.url!)}>{hostOf(p.url!)}{p.date ? `, ${p.date}` : ""} ↗</a></> : null}</li>
          ))}</ul>}
          {s.chart && <ReportChart chart={s.chart} />}
          {"table" in s && <ReportTable t={(s as { table?: unknown }).table} label={s.title} />}
          {asList(s.sources).length > 0 && (
            <div className="sources">
              {(asList(s.sources) as NonNullable<typeof s.sources>).filter((x) => safeUrl(x?.url)).map((x, j) => (
                <a key={j} {...extLink(x.url)}>{x.title || hostOf(x.url)} ↗</a>
              ))}
            </div>
          )}
        </div>
      ))}

      {flags.length > 0 && (
        <details className="section inject-flags">
          <summary className="warn-text">Ignored {flags.length} piece{flags.length === 1 ? "" : "s"} of text that tried to give the AI orders</summary>
          <p className="muted small">Found in sources while this report was written. Treated as data and not followed.</p>
          <ul className="muted small">{flags.map((f, i) => <li key={i}><b>{f.source}</b>: “{f.text}”</li>)}</ul>
        </details>
      )}

      {asList(b.data_gaps).length > 0 && (
        <div className="section"><h3>Data gaps</h3><ul className="muted">{asList(b.data_gaps).map((g, i) => <li key={i}>{pointText(g)}</li>)}</ul></div>
      )}

      {b.ai_opinion && (
        <div className="section">
          {!showOpinion ? (
            <button className="btn" onClick={() => setShowOpinion(true)}>Show AI opinion</button>
          ) : (
            <div className="opinion">
              <div className="muted small" style={{ marginBottom: 6 }}>AI opinion: it can be wrong. You are the judge: check the data above.</div>
              {b.ai_opinion.stance && <div style={{ fontWeight: 600, marginBottom: 6 }}>{b.ai_opinion.stance}{b.ai_opinion.confidence ? ` · confidence: ${b.ai_opinion.confidence}` : ""}</div>}
              <p className="summary" style={{ fontSize: 14, margin: 0 }}>{b.ai_opinion.text}</p>
              {asList(b.ai_opinion.risks).length > 0 && (
                <><div style={{ marginTop: 10, fontWeight: 600 }}>Risks</div><ul>{asList(b.ai_opinion.risks).map((r, i) => <li key={i}>{pointText(r)}</li>)}</ul></>
              )}
            </div>
          )}
        </div>
      )}
      <p className="muted small" style={{ marginTop: 16 }}>Not financial advice. Data can be delayed or wrong; verify with the sources.</p>
      </>}
    </div>
  );
}

/** The map with its quick chat: a dock beside it on a wide card, a panel over the map's left side on a smaller one,
 *  a bottom sheet on a phone (opened from a button). */
function MapWithChat({ report, onBody }: { report: Report; onBody: (b: Report["body"]) => void }) {
  const map = useRef<MapHandle>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState<MapNode | null>(null);
  const [ask, setAsk] = useState<{ q: string; id: number } | null>(null);
  const [wide, setWide] = useState(true);
  const [open, setOpen] = useState(() => !window.matchMedia("(max-width: 700px)").matches);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWide(e.contentRect.width >= 1120));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const onAsk = (n: MapNode) => {
    setAsk({ q: n.kind === "verdict" ? "Walk me through this verdict" : `Tell me more about ${n.id} (${n.label})`, id: Date.now() });
    setOpen(true);
  };
  const onKeep = (id: string, keep: boolean) => api.keepChatFact!(report.id, id, keep).then((r) => onBody(r.body));
  const chat = <MapChat report={report} map={map} selected={sel} askNow={ask} onBody={onBody} />;
  return (
    <div ref={wrap} className={`mapchat-wrap ${wide ? "wide" : "narrow"}`}>
      <div className="mapchat-map">
        <ReportMap key={report.id} ref={map} report={report} onSelect={setSel} onAsk={onAsk} onKeep={onKeep} />
        {!wide && !open && <button type="button" className="btn primary mapchat-open" onClick={() => setOpen(true)}>Ask about this map</button>}
        {!wide && open && (
          <div className="mapchat-sheet" role="region" aria-label="Map chat">
            <div className="mapchat-sheet-head"><b>Ask about this map</b><button type="button" className="rmap-x" aria-label="Close the chat" onClick={() => setOpen(false)}>✕</button></div>
            {chat}
          </div>
        )}
      </div>
      {wide && <aside className="mapchat-dock" aria-label="Map chat">{chat}</aside>}
    </div>
  );
}

function ReportTable({ t, label }: { t: unknown; label: string }) {
  // From an AI report: anything malformed shows nothing.
  const x = t as SecTable | null;
  if (!x || !Array.isArray(x.columns) || !Array.isArray(x.rows) || x.columns.length < 2) return null;
  const rows = x.rows.filter(Array.isArray).slice(0, 40);
  const cell = (v: unknown) => (v == null || v === "" || v === "n/a" ? <span className="muted">n/a</span> : String(v));
  return (
    <div className="table-wrap rep-table" tabIndex={0} role="region" aria-label={`${label}: table`}>
      <table>
        <thead><tr>{x.columns.slice(0, 6).map((c, i) => <th key={i} scope="col">{String(c ?? "")}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <th scope="row">{String(r[0] ?? "")}</th>
              {x.columns.slice(1, 6).map((_, j) => <td key={j}>{cell(r[j + 1])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {Array.isArray(x.flags) && x.flags.slice(0, 4).map((f, i) => <p key={i} className="small warn-text rep-flag">⚠ {String(f)}</p>)}
    </div>
  );
}

function ReportChart({ chart }: { chart: Chart }) {
  const axis = { tick: { fill: "var(--muted)", fontSize: 11 }, tickLine: false };
  const tip = { contentStyle: { background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 },
                labelStyle: { color: "var(--muted)" }, itemStyle: { color: "var(--text)" } };
  const unit = typeof chart.unit === "string" ? chart.unit : "";
  // The chart comes from an AI report: a malformed one shows nothing instead of breaking the page.
  if (chart.type === "bar") {
    if (!Array.isArray(chart.labels) || !Array.isArray(chart.values)) return null;
    const data = chart.labels.map((l, i) => ({ label: String(l), value: Number(chart.values[i]) }));
    return (
      <div style={{ height: 200, marginTop: 10 }}>
        {chart.title && <div className="muted small">{chart.title}</div>}
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="label" {...axis} axisLine={{ stroke: "var(--axis)" }} />
            <YAxis {...axis} axisLine={false} width={48} tickFormatter={(v: number) => `${v}${unit}`} />
            <Tooltip {...tip} cursor={{ fill: "var(--surface-2)" }} formatter={(v) => `${v}${unit}`} />
            <Bar dataKey="value" maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false}>
              {data.map((d, i) => <Cell key={i} fill={d.value < 0 ? "#e66767" : "#3987e5"} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    );
  }
  if (!Array.isArray(chart.series)) return null;
  const series = chart.series.filter((s) => s && typeof s.name === "string" && Array.isArray(s.points))
    .map((s) => ({ ...s, points: s.points.filter((p) => Array.isArray(p)) }));
  const dates = [...new Set(series.flatMap((s) => s.points.map((p) => p[0])))].sort();
  const data = dates.map((d) => {
    const row: Record<string, string | number> = { d };
    for (const s of series) { const p = s.points.find((x) => x[0] === d); if (p) row[s.name] = p[1]; }
    return row;
  });
  return (
    <div style={{ height: 220, marginTop: 10 }}>
      {chart.title && <div className="muted small">{chart.title}</div>}
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="d" {...axis} axisLine={{ stroke: "var(--axis)" }} minTickGap={40} />
          <YAxis {...axis} axisLine={false} width={48} tickFormatter={(v: number) => `${v}${unit}`} domain={["auto", "auto"]} />
          <Tooltip {...tip} formatter={(v) => `${v}${unit}`} />
          {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12, color: "var(--text-2)" }} />}
          {series.slice(0, 8).map((s, i) => (
            <Line key={s.name} dataKey={s.name} stroke={SERIES[i]} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
