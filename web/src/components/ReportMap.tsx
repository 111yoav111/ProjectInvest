// The Constellation: an advisor report as a map. The verdict in the centre, the 8 areas on ring 1 coloured by
// signal, their facts on ring 2 with purple source satellites, and the advisor's cross-links dashed. Pan, zoom,
// hover a dot to light its path to the verdict, click it for the full text, source and fact-check result.
// PC only (advisor). Graph and layout: reportGraph.ts. Export (HTML / PNG): reportMapExport.ts.
// A chat can drive it through MapHandle (highlight, focus, addNodes, removeNode) and listen with onSelect.
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import type { Report, ReportLink } from "../api";
import { extLink, hostOf } from "../safe";
import { calmMotion } from "../viewNav";
import {
  type AddNode, type MapGraph, type MapNode, type Sig, balance, curve, deriveGraph, factRadius, layout, linkCurve, linksOf,
  pathToVerdict, prune, SIZE, STATUS_TEXT, VERDICT_ID,
} from "./reportGraph";
import { downloadMapHtml, downloadMapPng } from "./reportMapExport";

/** What a chat (or any caller) can do with the map. Ids: "verdict", a section id, "<section>.<n>" for a fact. */
export type MapHandle = {
  /** Light these nodes (and their paths to the verdict); dim the rest. [] clears. */
  highlight(ids: string[]): void;
  /** Ease the camera to a node and open its panel. */
  focus(id: string): void;
  /** Add facts (parent: an area or fact id) or areas (parent: "verdict"), and links. Returns the new ids. They show
   *  as "added in chat, not fact-checked". */
  addNodes(nodes: AddNode[], links?: ReportLink[]): string[];
  /** Take a node, and everything under it, off the map. */
  removeNode(id: string): void;
  /** Open (or with null close) a node's panel without moving the camera. */
  select(id: string | null): void;
  /** The current graph (nodes with positions, edges), read-only. */
  graph(): MapGraph;
};

type Cam = { x: number; y: number; k: number };
type Filters = { bull: boolean; bear: boolean; neutral: boolean; sources: boolean };
type Facts = { status?: string; verified?: number; total?: number; against?: string };

const SIG_WORD: Record<Sig, string> = { bull: "Bullish", bear: "Bearish", neutral: "Neutral", none: "No data" };
const GLYPH: Record<Sig, string> = { bull: "▲", bear: "▼", neutral: "●", none: "–" };
const K_MIN = 0.18, K_MAX = 3.2, LABEL_K = 0.62;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function ReportMap({ report, onSelect, onAsk, onKeep, ref }: {
  report: Report; onSelect?: (n: MapNode | null) => void; ref?: Ref<MapHandle>;
  /** Keep (or stop keeping) a saved chat-added fact for the stock's next scan. */
  onKeep?: (id: string, keep: boolean) => Promise<unknown>;
  /** "Ask about this" in a node's panel (the map chat). */
  onAsk?: (n: MapNode) => void;
}) {
  const b = report.body;
  const whole = report.kind === "portfolio-map";     // the Portfolio Constellation: its lean is by value, shown once
  const [extra, setExtra] = useState<AddNode[]>([]);
  const [extraLinks, setExtraLinks] = useState<ReportLink[]>([]);
  const [gone, setGone] = useState<Set<string>>(() => new Set());
  const graph = useMemo(() => {
    const g = prune(deriveGraph(b, extra, extraLinks), gone);
    layout(g);
    return g;
  }, [b, extra, extraLinks, gone]);
  const bal = useMemo(() => balance(graph), [graph]);

  const [hover, setHover] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [hi, setHi] = useState<Set<string>>(() => new Set());
  const [filters, setFilters] = useState<Filters>({ bull: true, bear: true, neutral: true, sources: true });
  const [query, setQuery] = useState("");
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const [showOpinion, setShowOpinion] = useState(false);
  const [touched, setTouched] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [full, setFull] = useState(false);

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const camG = useRef<SVGGElement>(null);
  const mini = useRef<SVGRectElement>(null);
  const cam = useRef<Cam>({ x: 0, y: 0, k: 1 });
  const size = useRef({ w: 800, h: 600 });
  const anim = useRef(0);
  const nodeEls = useRef(new Map<string, SVGGElement>());

  // ------------------------------------------------------------ camera
  const apply = useCallback(() => {
    const { x, y, k } = cam.current;
    camG.current?.setAttribute("transform", `translate(${x.toFixed(1)},${y.toFixed(1)}) scale(${k.toFixed(4)})`);
    const r = root.current;
    if (r) {
      r.style.setProperty("--k", k.toFixed(4));
      r.dataset.zoom = k < LABEL_K ? "far" : "near";
    }
    const st = stage.current;
    if (st) st.style.setProperty("--px", `${(x * 0.04).toFixed(1)}px`), st.style.setProperty("--py", `${(y * 0.04).toFixed(1)}px`);
    const m = mini.current;
    if (m) {
      const { w, h } = size.current;
      m.setAttribute("x", String(-x / k)); m.setAttribute("y", String(-y / k));
      m.setAttribute("width", String(w / k)); m.setAttribute("height", String(h / k));
    }
  }, []);

  /** The starting view: everything on a wide screen; on a phone the verdict and the areas (tap one to dive in). */
  const home = useCallback((): Cam => {
    const { w, h } = size.current;
    const [R1] = graph.rings ?? [190, 340];
    const narrowNow = w < 600;
    const bx = narrowNow ? { x0: -R1 - 70, x1: R1 + 70, y0: -R1 - 40, y1: R1 + 60 } : boundsOf(graph);
    const k = Math.min(K_MAX, Math.max(K_MIN, Math.min(w / (bx.x1 - bx.x0), h / (bx.y1 - bx.y0)) * 0.94));
    return { k, x: w / 2 - ((bx.x0 + bx.x1) / 2) * k, y: h / 2 - ((bx.y0 + bx.y1) / 2) * k };
  }, [graph]);

  const animateTo = useCallback((to: Cam, ms = 650) => {
    cancelAnimationFrame(anim.current);
    if (calmMotion() || ms <= 0) { cam.current = to; apply(); return; }
    const from = { ...cam.current }, t0 = performance.now();
    const step = (t: number) => {
      const p = ease(Math.min(1, (t - t0) / ms));
      // zoom moves on a log scale, so a big zoom does not rush at the end
      const k = Math.exp(Math.log(from.k) + (Math.log(to.k) - Math.log(from.k)) * p);
      cam.current = { k, x: from.x + (to.x - from.x) * p, y: from.y + (to.y - from.y) * p };
      apply();
      if (p < 1) anim.current = requestAnimationFrame(step);
    };
    anim.current = requestAnimationFrame(step);
  }, [apply]);

  const centerOn = useCallback((id: string, zoomIn = true) => {
    const n = graph.byId.get(id);
    if (!n) return;
    const { w, h } = size.current;
    const k = zoomIn ? Math.max(cam.current.k, n.kind === "verdict" ? cam.current.k : w < 600 ? 1.15 : 1.05) : cam.current.k;
    const pw = w >= 760 ? 340 : 0, ph = w < 760 ? h * 0.42 : 0;
    animateTo({ k, x: (w - pw) / 2 - n.x * k, y: (h - ph) / 2 - n.y * k });
  }, [graph, animateTo]);

  const zoomAt = useCallback((f: number, sx?: number, sy?: number) => {
    const c = cam.current, { w, h } = size.current;
    const k = Math.min(K_MAX, Math.max(K_MIN, c.k * f));
    const px = sx ?? w / 2, py = sy ?? h / 2;
    cam.current = { k, x: px - ((px - c.x) * k) / c.k, y: py - ((py - c.y) * k) / c.k };
    apply();
  }, [apply]);

  // size, first view, and re-fit when the graph changes size
  useLayoutEffect(() => {
    const st = stage.current;
    if (!st) return;
    const set = () => {
      const r = st.getBoundingClientRect();
      const was = size.current;
      size.current = { w: Math.max(1, r.width), h: Math.max(1, r.height) };
      setNarrow(r.width < 760);
      if (was.w !== size.current.w || was.h !== size.current.h) { cam.current = home(); apply(); }
    };
    size.current = { w: 0, h: 0 };
    set();
    const ro = new ResizeObserver(set);
    ro.observe(st);
    return () => ro.disconnect();
  }, [home, apply]);

  // wheel zoom (a non-passive listener: the page must not scroll while zooming the map)
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelAnimationFrame(anim.current);
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0016)), e.clientX - r.left, e.clientY - r.top);
      setTouched(true);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // drag to pan, two fingers to pinch
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ moved: number; pinch?: number }>({ moved: 0 });
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    cancelAnimationFrame(anim.current);
    if (e.pointerType === "mouse") ptrs.current.clear();      // a button let go outside the map leaves no ghost pointer
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    drag.current = { moved: 0 };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = ptrs.current.get(e.pointerId);
    if (!p) return;
    const pts = [...ptrs.current.values()];
    if (pts.length === 2) {
      const [a, c] = pts;
      const before = Math.hypot(a.x - c.x, a.y - c.y);
      ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const [a2, c2] = [...ptrs.current.values()];
      const after = Math.hypot(a2.x - c2.x, a2.y - c2.y);
      const r = svg.current!.getBoundingClientRect();
      if (before > 0) zoomAt(after / before, (a2.x + c2.x) / 2 - r.left, (a2.y + c2.y) / 2 - r.top);
      drag.current.moved += 10;
      return;
    }
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    drag.current.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.current.moved > 4) {
      // capture only once it is a drag: a capture from the start would send the click to the map, not the dot
      const el = e.currentTarget as Element;
      if (!el.hasPointerCapture?.(e.pointerId)) el.setPointerCapture?.(e.pointerId);
      cam.current = { ...cam.current, x: cam.current.x + dx, y: cam.current.y + dy };
      apply();
      if (!touched) setTouched(true);
      setTip(null);
    }
  };
  const onPointerUp = (e: React.PointerEvent) => { ptrs.current.delete(e.pointerId); };

  // ------------------------------------------------------------ selection, highlight, search
  const select = useCallback((id: string | null, move = true) => {
    setSel(id);
    setShowOpinion(false);
    onSelect?.(id ? graph.byId.get(id) ?? null : null);
    if (id && move) centerOn(id, true);
  }, [graph, onSelect, centerOn]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    // best first: a label that matches, then facts, then areas, the verdict last
    const rank = (n: MapNode) => (n.label.toLowerCase().includes(q) ? 0 : 2) + (n.kind === "fact" ? 0 : n.kind === "area" ? 1 : 3);
    return graph.nodes.filter((n) => n.kind !== "source" && `${n.text} ${n.label} ${n.kind === "area" ? "" : n.sectionTitle ?? ""}`.toLowerCase().includes(q))
      .map((n, i) => ({ n, i, r: rank(n) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.n);
  }, [query, graph]);

  const hidden = useCallback((n: MapNode): boolean => {
    if (n.kind === "source") {
      const p = graph.byId.get(n.parent ?? "");
      return !filters.sources || (!!p && hidden(p));
    }
    if (n.kind !== "fact") return false;
    const s = n.signal === "none" ? "neutral" : n.signal;
    if (!filters[s]) return true;
    const p = graph.byId.get(n.parent ?? "");
    return p?.kind === "fact" ? hidden(p) : false;
  }, [filters, graph]);

  const lit = useMemo(() => {
    const focusId = hover ?? sel;
    const out = new Set<string>();
    const add = (id: string) => { for (const x of pathToVerdict(graph, id)) out.add(x); };
    if (focusId) {
      add(focusId);
      for (const e of linksOf(graph, focusId)) { out.add(e.id); add(e.from === focusId ? e.to : e.from); }
      const n = graph.byId.get(focusId);
      if (n?.kind === "area" || n?.kind === "verdict" || n?.kind === "stock") {
        for (const c of graph.nodes) if (c.parent === focusId) { out.add(c.id); out.add(`${focusId}>${c.id}`); }
      }
    }
    for (const id of hi) if (graph.byId.has(id)) add(id);
    for (const m of matches) add(m.id);
    return out.size ? out : null;
  }, [hover, sel, hi, matches, graph]);

  const selPath = useMemo(() => (sel ? pathToVerdict(graph, sel) : new Set<string>()), [sel, graph]);

  useImperativeHandle(ref, () => ({
    highlight: (ids) => setHi(new Set(ids)),
    focus: (id) => { if (graph.byId.has(id)) select(id, true); },
    addNodes: (nodes, links = []) => {
      const taken = new Set([...graph.byId.keys(), ...extra.map((x) => x.id ?? "")]);
      const out: AddNode[] = nodes.map((n, i) => {
        let id = n.id && /^[\w.-]{1,60}$/.test(n.id) ? n.id : `${n.parent}.x${extra.length + i + 1}`;
        while (taken.has(id)) id += "_";
        taken.add(id);
        return { ...n, id };
      });
      setExtra((e) => [...e, ...out]);
      if (links.length) setExtraLinks((l) => [...l, ...links]);
      setGone((g) => { if (!out.some((x) => g.has(x.id!))) return g; const s = new Set(g); out.forEach((x) => s.delete(x.id!)); return s; });
      return out.map((x) => x.id!);
    },
    removeNode: (id) => { if (id !== VERDICT_ID) { setGone((g) => new Set(g).add(id)); if (sel && (sel === id || sel.startsWith(`${id}.`))) select(null, false); } },
    select: (id) => select(id && graph.byId.has(id) ? id : null, false),
    graph: () => graph,
  }), [graph, extra, select, sel]);

  // keyboard: Esc closes, arrows pan, +/- zoom, 0 resets
  const onKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.tagName === "INPUT") return;
    const pan = (dx: number, dy: number) => { cam.current = { ...cam.current, x: cam.current.x + dx, y: cam.current.y + dy }; apply(); };
    if (e.key === "Escape" && (sel || hi.size)) {
      e.preventDefault();
      const back = sel;
      select(null, false); setHi(new Set());
      if (back) nodeEls.current.get(back)?.focus({ preventScroll: true });
    } else if (e.key === "ArrowLeft") { e.preventDefault(); pan(60, 0); }
    else if (e.key === "ArrowRight") { e.preventDefault(); pan(-60, 0); }
    else if (e.key === "ArrowUp") { e.preventDefault(); pan(0, 60); }
    else if (e.key === "ArrowDown") { e.preventDefault(); pan(0, -60); }
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomAt(1.2); }
    else if (e.key === "-" || e.key === "_") { e.preventDefault(); zoomAt(1 / 1.2); }
    else if (e.key === "0") { e.preventDefault(); animateTo(home()); }
  };

  // the full-screen button
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const toggleFull = () => {
    (document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen())?.catch(() => undefined);
  };

  // the panel's node, and the header's numbers
  const node = sel ? graph.byId.get(sel) ?? null : null;
  const facts = (b.checked as { facts?: Facts } | undefined)?.facts;
  const ticks = b.tickers ?? [];
  const tick = ticks[0];
  const price = tick && ticks.length === 1 ? b.checked?.prices?.[tick] : undefined;
  const op = b.ai_opinion;
  const counts = useMemo(() => {
    const c = { bull: 0, bear: 0, neutral: 0, sources: 0 };
    for (const n of graph.nodes) {
      if (n.kind === "source") c.sources++;
      else if (n.kind === "fact") c[n.signal === "none" ? "neutral" : n.signal]++;
    }
    return c;
  }, [graph]);

  // entrance order: the verdict, then each area with its facts and sources blooming out from the centre
  const delay = useMemo(() => {
    const d = new Map<string, number>();
    d.set(VERDICT_ID, 0);
    for (const h of graph.nodes) if (h.kind === "stock") d.set(h.id, 120);
    let ai = 0;
    for (const a of graph.nodes) {
      if (a.kind !== "area") continue;
      const base = 220 + ai++ * 85;
      d.set(a.id, base);
      let j = 0;
      for (const f of graph.nodes) if (f.kind === "fact" && f.section === a.id) d.set(f.id, base + 260 + j++ * 45);
    }
    for (const s of graph.nodes) if (s.kind === "source") d.set(s.id, (d.get(s.parent ?? "") ?? 400) + 160);
    for (const n of graph.nodes) if (!d.has(n.id)) d.set(n.id, 0);
    return d;
  }, [graph]);

  const tipAt = (e: React.PointerEvent | React.FocusEvent, text: string) => {
    const r = stage.current!.getBoundingClientRect();
    const box = (e.currentTarget as Element).getBoundingClientRect();
    setTip({ x: box.left + box.width / 2 - r.left, y: box.top - r.top - 8, text });
  };

  const exportIt = (kind: "html" | "png") => {
    if (!svg.current || !root.current) return;
    const name = `${(tick || "report").replace(/[^\w.-]+/g, "_")}-map-${report.id}`;
    if (kind === "html") downloadMapHtml({ svg: svg.current, head: root.current.querySelector(".rmap-head") as HTMLElement, graph, report, name });
    else void downloadMapPng({ svg: svg.current, graph, report, name });
  };

  const R = graph.rings ?? [190, 340];
  const focusOn = !!lit;
  return (
    <div className={`rmap${full ? " is-full" : ""}${narrow ? " is-narrow" : ""}`} ref={root} data-zoom="near">
      <div className="rmap-head">
        <div className="rmap-title">
          <span className="rmap-tk">{whole ? "Portfolio" : ticks.length ? ticks.join(" · ") : "Report"}</span>
          {price && <span className="rmap-px">{!price.currency || price.currency === "USD" ? "$" : ""}{price.price}{price.currency && price.currency !== "USD" ? ` ${price.currency}` : ""}
            <span className="rmap-px-at"> · checked {b.checked?.at?.replace(/^\d{4}-/, "")}</span></span>}
        </div>
        <div className="rmap-pills">
          {op?.stance && (whole
            ? <span className="rmap-pill" title="Shares of the portfolio's value in holdings whose latest scan leans bullish or bearish"><span className="rmap-pill-k">By value </span><b>{op.stance}</b></span>
            : <span className="rmap-pill" title="The AI's stance: an opinion, it can be wrong"><span className="rmap-pill-k">AI stance </span><b>{op.stance}</b></span>)}
          {op?.confidence && <span className="rmap-pill">Confidence <b>{op.confidence}</b></span>}
          {facts?.status === "checked" && (facts.total ?? 0) > 0 && (
            <span className={`rmap-pill ${facts.verified === facts.total ? "ok" : "part"}`} title={`Figures checked against ${facts.against ?? "the data"}`}>
              Verified <b>{facts.verified}/{facts.total}</b>
            </span>
          )}
          {facts?.status === "pending" && <span className="rmap-pill part">Figures not checked yet</span>}
        </div>
        {bal && !whole && (
          <div className="rmap-gauge" role="img" aria-label={`Weight of the facts: bull ${bal.bull}%, bear ${bal.bear}%`}
               title="Bull vs bear, from each fact's weight times its area's weight (neutral facts left out)">
            <span className="rmap-g-l">Bull {bal.bull}%</span>
            <span className="rmap-g-bar"><i style={{ width: `${bal.bull}%` }} /><b style={{ width: `${bal.bear}%` }} /></span>
            <span className="rmap-g-r">Bear {bal.bear}%</span>
          </div>
        )}
        <div className="rmap-actions" data-noexport>
          <button className="btn sm" onClick={() => exportIt("html")} title="A single HTML file you can open in any browser, offline">Download map</button>
          <button className="btn sm ghost" onClick={() => exportIt("png")}>PNG</button>
        </div>
      </div>

      <div className="rmap-tools" data-noexport>
        <div className="rmap-search">
          <input type="search" placeholder="Find a fact…" aria-label="Find a fact on the map" value={query}
                 onChange={(e) => setQuery(e.target.value)}
                 onKeyDown={(e) => {
                   if (e.key === "Enter" && matches[0]) { e.preventDefault(); select(matches[0].id); setQuery(""); }
                   else if (e.key === "Escape") setQuery("");
                 }} />
          {matches.length > 0 && (
            <ul className="rmap-results" role="listbox" aria-label="Matches">
              {matches.slice(0, 6).map((m) => (
                <li key={m.id}><button type="button" onClick={() => { select(m.id); setQuery(""); }}>
                  <span className={`rmap-dot s-${m.signal}`} aria-hidden="true" />{m.label}<small>{m.kind === "fact" ? m.sectionTitle : m.kind}</small>
                </button></li>
              ))}
            </ul>
          )}
        </div>
        <div className="rmap-chips" role="group" aria-label="Show on the map">
          {(["bull", "bear", "neutral", "sources"] as const).map((f) => (
            <button key={f} type="button" className={`rmap-chip c-${f}${filters[f] ? " on" : ""}`} aria-pressed={filters[f]}
                    onClick={() => setFilters((x) => ({ ...x, [f]: !x[f] }))}>
              <i aria-hidden="true" />{f === "bull" ? "Bull" : f === "bear" ? "Bear" : f === "neutral" ? "Neutral" : "Sources"}<small>{counts[f]}</small>
            </button>
          ))}
        </div>
      </div>

      <div className="rmap-stage" ref={stage} onKeyDown={onKey}>
        <svg ref={svg} className={`rmap-svg${focusOn ? " is-focus" : ""}`} role="group" aria-label={`Map of the report: ${graph.nodes.filter((n) => n.kind === "area").length} areas`}
             onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
             onDoubleClick={(e) => { if ((e.target as Element).closest(".rmap-n")) return; animateTo(home()); }}
             onClick={(e) => { if (drag.current.moved <= 4 && !(e.target as Element).closest(".rmap-n, .rmap-link-hit")) select(null, false); }}>
          <defs>
            <filter id="rmap-glow" x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="5" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
            {(["bull", "bear", "neutral", "none", "verdict"] as const).map((s) => (
              <radialGradient key={s} id={`rmap-halo-${s}`}>
                <stop offset="0%" className={`rmap-stop s-${s}`} stopOpacity="0.55" />
                <stop offset="55%" className={`rmap-stop s-${s}`} stopOpacity="0.14" />
                <stop offset="100%" className={`rmap-stop s-${s}`} stopOpacity="0" />
              </radialGradient>
            ))}
          </defs>
          <g ref={camG} className="rmap-cam">
            <g className="rmap-rings" aria-hidden="true">
              {graph.rings && <><circle r={R[0]} /><circle r={R[1] + 22} /></>}
              {graph.hubs?.map((h, i) => <g key={i} transform={`translate(${h.x.toFixed(1)},${h.y.toFixed(1)})`}><circle r={h.r[0]} /><circle r={h.r[1] + 22} /></g>)}
            </g>
            <g className="rmap-edges" aria-hidden="true">
              {graph.edges.filter((e) => e.kind === "tree").map((e) => {
                const a = graph.byId.get(e.from)!, c = graph.byId.get(e.to)!;
                const off = hidden(c);
                const toArea = a.kind === "verdict" || a.kind === "stock";
                const sw = c.kind === "source" ? 0.8 : toArea ? 1.2 + e.weight * 1.25 : 0.9 + e.weight * 0.45;
                return (
                  <path key={e.id} data-e={e.id} data-a={e.from} data-b={e.to} d={curve(a, c, toArea ? 0.1 : 0.14)} pathLength={1}
                        className={`rmap-e s-${c.kind === "source" ? "src" : e.signal}${toArea ? " trunk" : ""}${off ? " off" : ""}${lit?.has(e.id) ? " lit" : ""}`}
                        style={{ strokeWidth: sw, ["--d" as string]: `${(delay.get(c.id) ?? 0) - 120}ms` }} />
                );
              })}
            </g>
            <g className="rmap-links">
              {graph.edges.filter((e) => e.kind === "link").map((e) => {
                const a = graph.byId.get(e.from)!, c = graph.byId.get(e.to)!;
                const { d, mid } = linkCurve(a, c);
                const off = hidden(a) || hidden(c);
                const why = e.why || "Related";
                return (
                  <g key={e.id} className={`rmap-link${off ? " off" : ""}${lit?.has(e.id) ? " lit" : ""}`} data-e={e.id} data-a={e.from} data-b={e.to}>
                    <path className="rmap-link-line" d={d} />
                    <path className="rmap-link-hit" d={d}
                          onPointerEnter={() => { const r = stage.current!.getBoundingClientRect(), s = svg.current!.getBoundingClientRect(), k = cam.current;
                            setTip({ x: s.left - r.left + k.x + mid.x * k.k, y: s.top - r.top + k.y + mid.y * k.k - 10, text: why }); }}
                          onPointerLeave={() => setTip(null)} />
                  </g>
                );
              })}
            </g>
            <g className="rmap-flow" aria-hidden="true">
              {sel && graph.edges.filter((e) => e.kind === "tree" && selPath.has(e.id)).map((e) => {
                const a = graph.byId.get(e.from)!, c = graph.byId.get(e.to)!;
                return <path key={e.id} d={curve(a, c, a.kind === "verdict" || a.kind === "stock" ? 0.1 : 0.14)} className={`s-${c.kind === "source" ? "src" : e.signal}`} />;
              })}
              {sel && linksOf(graph, sel).map((e) => <path key={e.id} d={linkCurve(graph.byId.get(e.from)!, graph.byId.get(e.to)!).d} className="s-link" />)}
            </g>
            <g className="rmap-nodes">
              {graph.nodes.map((n) => {
                const off = hidden(n);
                const cls = `rmap-n k-${n.kind} s-${n.kind === "source" ? "src" : n.kind === "verdict" ? "verdict" : n.signal}` +
                  `${n.status === "removed" ? " removed" : ""}${n.status === "added" ? " added" : ""}${off ? " off" : ""}` +
                  `${lit?.has(n.id) ? " lit" : ""}${hi.has(n.id) ? " ping" : ""}${hover === n.id ? " hot" : ""}${sel === n.id ? " sel" : ""}`;
                const label = n.kind === "fact" ? `${SIG_WORD[n.signal]} fact in ${n.sectionTitle}: ${n.text}` :
                  n.kind === "area" ? `${n.stock ? `${n.stock} ` : ""}${n.text}: ${SIG_WORD[n.signal]}` : n.kind === "stock" ? `${n.label}: ${SIG_WORD[n.signal]}${n.sub ? `, ${n.sub}` : ""}` : n.kind === "verdict" ? `Verdict: ${n.label}${n.sub ? `, ${n.sub}` : ""}` : `Source: ${n.text}`;
                return (
                  <g key={n.id} className={cls} transform={`translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`} data-id={n.id}
                     ref={(el) => { if (el) nodeEls.current.set(n.id, el); else nodeEls.current.delete(n.id); }}
                     tabIndex={off || n.kind === "source" ? -1 : 0} role="button" aria-label={label} aria-pressed={sel === n.id}
                     onPointerEnter={(e) => { if (e.pointerType === "mouse") { setHover(n.id); if (n.kind !== "verdict" && n.kind !== "stock" && n.label !== n.text) tipAt(e, n.text); } }}
                     onPointerLeave={() => { setHover(null); setTip(null); }}
                     onFocus={(e) => { setHover(n.id); if (n.kind === "fact" && n.label !== n.text) tipAt(e, n.text); }}
                     onBlur={() => { setHover(null); setTip(null); }}
                     onClick={(e) => { e.stopPropagation(); if (drag.current.moved > 4) return; setTip(null); select(sel === n.id ? null : n.id, sel !== n.id); }}
                     onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(n.id); } }}>
                    <g className="rmap-bloom" style={{ ["--fx" as string]: `${(-n.x).toFixed(0)}px`, ["--fy" as string]: `${(-n.y).toFixed(0)}px`, ["--d" as string]: `${delay.get(n.id) ?? 0}ms` }}>
                      <NodeShape n={n} />
                    </g>
                  </g>
                );
              })}
            </g>
          </g>
        </svg>

        {tip && <div className="rmap-tip" style={{ left: tip.x, top: tip.y }} role="status">{tip.text}</div>}

        <div className="rmap-zoom" data-noexport>
          <button type="button" aria-label="Zoom in" onClick={() => zoomAt(1.25)}>+</button>
          <button type="button" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.25)}>−</button>
          <button type="button" aria-label="Fit the map" title="Fit (double-click the map)" onClick={() => animateTo(home())}>⤾</button>
          {typeof document !== "undefined" && document.fullscreenEnabled && (
            <button type="button" aria-label={full ? "Leave full screen" : "Full screen"} onClick={toggleFull}>{full ? "⤡" : "⤢"}</button>
          )}
        </div>

        {!narrow && <Minimap graph={graph} rect={mini} hidden={hidden}
                             onJump={(wx, wy) => { const { w, h } = size.current, k = cam.current.k; cam.current = { k, x: w / 2 - wx * k, y: h / 2 - wy * k }; apply(); }} />}

        {!touched && !sel && <div className="rmap-hint" aria-hidden="true">{narrow ? "Tap an area · pinch to zoom" : "Drag to move · scroll to zoom · click a dot"}</div>}

        {node && (
          <aside className="rmap-panel" aria-label="Details" key={node.id}>
            <button type="button" className="rmap-x" aria-label="Close" onClick={() => { select(null, false); nodeEls.current.get(node.id)?.focus({ preventScroll: true }); }}>✕</button>
            <Panel node={node} graph={graph} report={report} facts={facts} go={(id) => select(id)}
                   showOpinion={showOpinion} setShowOpinion={setShowOpinion} onKeep={onKeep} />
            {onAsk && node.kind !== "source" && <button type="button" className="btn sm rmap-ask" onClick={() => onAsk(node)}>Ask about this</button>}
          </aside>
        )}
      </div>
    </div>
  );
}

function boundsOf(g: MapGraph) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of g.nodes) {
    const w = n.kind === "fact" ? n.label.length * SIZE.font * 0.56 + 20 : n.kind === "area" ? 70 : 60;
    const lx = n.anchor === "start" ? n.x + w : n.anchor === "end" ? n.x - w : n.x;
    x0 = Math.min(x0, n.x - 60, lx - (n.anchor === "middle" ? w / 2 : 0)); x1 = Math.max(x1, n.x + 60, lx + (n.anchor === "middle" ? w / 2 : 0));
    y0 = Math.min(y0, n.y - 40); y1 = Math.max(y1, n.y + 44);
  }
  return { x0, y0, x1, y1 };
}

function NodeShape({ n }: { n: MapNode }) {
  if (n.kind === "verdict") {
    return (
      <>
        <circle className="rmap-halo" r={SIZE.verdict + 34} fill="url(#rmap-halo-verdict)" />
        <circle className="rmap-ring" r={SIZE.verdict + 7} />
        <circle className="rmap-body" r={SIZE.verdict} />
        <text className="rmap-vt" y={n.sub ? -3 : 6}>{n.label}</text>
        {n.sub && <text className="rmap-vs" y={15}>{n.sub}</text>}
      </>
    );
  }
  if (n.kind === "stock") {
    return (
      <>
        <circle className="rmap-halo" r={SIZE.stock + 26} fill={`url(#rmap-halo-${n.signal})`} />
        <circle className="rmap-ring" r={SIZE.stock + 5} />
        <circle className="rmap-body" r={SIZE.stock} />
        <text className="rmap-vt" y={n.sub ? -2 : 5}>{n.label}</text>
        {n.sub && <text className="rmap-vs" y={13}>{n.sub}</text>}
      </>
    );
  }
  if (n.kind === "area") {
    return (
      <>
        <circle className="rmap-halo" r={SIZE.area + 16} fill={`url(#rmap-halo-${n.signal})`} />
        <circle className="rmap-body" r={SIZE.area} />
        <text className="rmap-glyph" y={4.5}>{GLYPH[n.signal]}</text>
        <text className="rmap-al" y={SIZE.area + 18}>{n.label}</text>
      </>
    );
  }
  if (n.kind === "source") return <rect className="rmap-body" x={-3.5} y={-3.5} width={7} height={7} rx={1.6} />;
  const r = factRadius(n.weight);
  const gap = r + 6;
  return (
    <>
      <circle className="rmap-hit" r={r + 7} />
      <circle className="rmap-body" r={r} />
      <text className="rmap-fl" x={n.anchor === "start" ? gap : n.anchor === "end" ? -gap : 0} y={n.anchor === "middle" ? n.labelDy + 4 : 4}
            textAnchor={n.anchor}>{n.label}</text>
    </>
  );
}

function Minimap({ graph, rect, hidden, onJump }: { graph: MapGraph; rect: React.RefObject<SVGRectElement | null>; hidden: (n: MapNode) => boolean; onJump: (x: number, y: number) => void }) {
  const b = useMemo(() => boundsOf(graph), [graph]);
  const box = useRef<SVGSVGElement>(null);
  const jump = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    const s = Math.max((b.x1 - b.x0) / r.width, (b.y1 - b.y0) / r.height);
    const cx = (b.x0 + b.x1) / 2 + (e.clientX - r.left - r.width / 2) * s, cy = (b.y0 + b.y1) / 2 + (e.clientY - r.top - r.height / 2) * s;
    onJump(cx, cy);
  };
  return (
    <svg ref={box} className="rmap-mini" viewBox={`${b.x0} ${b.y0} ${b.x1 - b.x0} ${b.y1 - b.y0}`} aria-hidden="true" data-noexport
         onPointerDown={(e) => { (e.currentTarget as Element).setPointerCapture?.(e.pointerId); jump(e); }}
         onPointerMove={(e) => { if (e.buttons) jump(e); }}>
      {graph.nodes.filter((n) => n.kind !== "source" && !hidden(n)).map((n) => (
        <circle key={n.id} cx={n.x} cy={n.y} r={n.kind === "verdict" ? 40 : n.kind === "stock" ? 30 : n.kind === "area" ? 22 : 10}
                className={`s-${n.kind === "verdict" ? "verdict" : n.signal}`} />
      ))}
      <rect ref={rect} className="rmap-mini-view" />
    </svg>
  );
}

function Panel({ node, graph, report, facts, go, showOpinion, setShowOpinion, onKeep }: {
  node: MapNode; graph: MapGraph; report: Report; facts?: Facts; go: (id: string) => void; showOpinion: boolean; setShowOpinion: (v: boolean) => void;
  onKeep?: (id: string, keep: boolean) => Promise<unknown>;
}) {
  const [keeping, setKeeping] = useState(false);
  const canKeep = !!onKeep && node.status === "added" && /^[A-Za-z][\w-]*\.\d+$/.test(node.id);
  const toggleKeep = () => { setKeeping(true); onKeep!(node.id, !node.kept).catch(() => undefined).finally(() => setKeeping(false)); };
  const b = report.body;
  const links = linksOf(graph, node.id);
  const area = node.section ? graph.byId.get(node.section) : undefined;
  const kids = graph.nodes.filter((c) => c.parent === node.id && c.kind !== "source");
  const srcs = graph.nodes.filter((c) => c.parent === node.id && c.kind === "source");
  const areaSrcs = node.kind === "fact" && !node.url && area ? graph.nodes.filter((c) => c.parent === area.id && c.kind === "source") : [];
  const [cls, statusText] = node.status ? STATUS_TEXT[node.status] : ["", ""];
  const sigCls = `s-${node.kind === "source" ? "src" : node.kind === "verdict" ? "verdict" : node.signal}`;
  return (
    <div className="rmap-pbody">
      {node.kind === "verdict" && (
        <>
          <div className="rmap-kicker">Verdict</div>
          <h3>{report.title}</h3>
          <p>{b.summary}</p>
          {b.ai_opinion && (!showOpinion
            ? <button className="btn sm" onClick={() => setShowOpinion(true)}>Show AI opinion</button>
            : <div className="rmap-op">
                <div className="muted small">AI opinion: it can be wrong. You are the judge.</div>
                {b.ai_opinion.stance && <b>{b.ai_opinion.stance}{b.ai_opinion.confidence ? ` · confidence ${b.ai_opinion.confidence}` : ""}</b>}
                <p>{b.ai_opinion.text}</p>
                {b.ai_opinion.risks?.length ? <ul>{b.ai_opinion.risks.map((r, i) => <li key={i}>{r}</li>)}</ul> : null}
              </div>)}
          {b.data_gaps?.length ? <div className="rmap-gaps">{b.data_gaps.length} data gap{b.data_gaps.length === 1 ? "" : "s"}: see the text view</div> : null}
        </>
      )}
      {node.kind === "stock" && (
        <>
          <div className={`rmap-kicker ${sigCls}`}>{SIG_WORD[node.signal]} · {kids.length} area{kids.length === 1 ? "" : "s"}</div>
          <h3>{node.label}</h3>
          {b.ai_opinion?.stances?.[node.label] && <p><b>{b.ai_opinion.stances[node.label]}</b> <span className="muted small">AI stance</span></p>}
          {b.votes?.[node.label]?.tally && <p className="muted small">Code votes: {b.votes[node.label].tally!.bull ?? 0} bullish, {b.votes[node.label].tally!.bear ?? 0} bearish</p>}
          <ul className="rmap-kids">
            {kids.map((k) => (
              <li key={k.id}><button type="button" onClick={() => go(k.id)}><span className={`rmap-dot s-${k.signal}`} aria-hidden="true" />{k.text}</button></li>
            ))}
          </ul>
          <a className="rmap-src" href={`#/stock/${encodeURIComponent(node.label)}`}>Open the stock page ›</a>
        </>
      )}
      {node.kind === "area" && (
        <>
          <div className={`rmap-kicker ${sigCls}`}>{node.raw === "mixed" ? "Mixed" : SIG_WORD[node.signal]} area · {kids.length} fact{kids.length === 1 ? "" : "s"}</div>
          <h3>{node.stock ? `${node.stock} · ` : ""}{node.text}</h3>
          <Weight w={node.weight} />
          <ul className="rmap-kids">
            {kids.map((k) => (
              <li key={k.id}><button type="button" onClick={() => go(k.id)} className={k.status === "removed" ? "removed" : ""}>
                <span className={`rmap-dot s-${k.signal}`} aria-hidden="true" />{k.text}
              </button></li>
            ))}
          </ul>
        </>
      )}
      {node.kind === "fact" && (
        <>
          <div className={`rmap-kicker ${sigCls}`}>{SIG_WORD[node.signal]} fact · {node.sectionTitle}</div>
          <p className={`rmap-fact${node.status === "removed" ? " removed" : ""}`}>{node.text}</p>
          {node.url && <a className="rmap-src" {...extLink(node.url)}>↗ {hostOf(node.url)}{node.date ? ` · ${node.date}` : ""}</a>}
          {areaSrcs.length > 0 && (
            <div className="rmap-srcs"><span className="muted">Area sources</span>
              {areaSrcs.map((s) => <a key={s.id} className="rmap-src" {...extLink(s.url)}>↗ {s.text}</a>)}
            </div>
          )}
          {statusText && <div className={`rmap-status ${cls}`} title={node.status === "verified" ? `Checked against ${facts?.against ?? "the data"}` : undefined}>
            {node.kept ? "Kept: the next scan checks it against its source" : statusText}</div>}
          {canKeep && (
            <button type="button" className={`btn sm rmap-keep${node.kept ? " on" : ""}`} disabled={keeping} aria-pressed={!!node.kept} onClick={toggleKeep}
                    title="The next scan of this stock checks it against its source; if confirmed, it becomes a normal fact">
              {node.kept ? "✓ Kept · undo" : "Keep for the next scan"}</button>
          )}
          <Weight w={node.weight} />
        </>
      )}
      {node.kind === "source" && (
        <>
          <div className="rmap-kicker s-src">Source · {node.sectionTitle}</div>
          <h3>{node.text}</h3>
          {node.url && <a className="rmap-src" {...extLink(node.url)}>↗ Open {hostOf(node.url)}{node.date ? ` · ${node.date}` : ""}</a>}
        </>
      )}
      {srcs.length > 0 && node.kind === "area" && (
        <div className="rmap-srcs"><span className="muted">Sources</span>
          {srcs.map((s) => <a key={s.id} className="rmap-src" {...extLink(s.url)}>↗ {s.text}</a>)}
        </div>
      )}
      {area && node.kind !== "area" && (
        <button type="button" className="rmap-in" onClick={() => go(area.id)}>
          In <span className={`rmap-dot s-${area.signal}`} aria-hidden="true" />{area.text} ›
        </button>
      )}
      {links.length > 0 && (
        <div className="rmap-chain">
          <div className="rmap-kicker">Why it matters</div>
          {links.map((e) => {
            const other = graph.byId.get(e.from === node.id ? e.to : e.from)!;
            return (
              <button type="button" key={e.id} onClick={() => go(other.id)}>
                {e.why && <span className="rmap-why">{e.why}</span>}
                <span className="rmap-to"><span className={`rmap-dot s-${other.signal}`} aria-hidden="true" />{other.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Weight({ w }: { w: number }) {
  return <div className="rmap-weight" title="How much this weighs in the verdict (1-3)">Weight <span aria-label={`${w} of 3`}>{[1, 2, 3].map((i) => <i key={i} className={i <= w ? "on" : ""} />)}</span></div>;
}
