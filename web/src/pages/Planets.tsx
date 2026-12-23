// Planets (PC and phone): a market, several markets, the portfolio or the user's own mix as a planet. Sectors are clusters, stocks
// are dots (size: market cap, colour: the move), holdings glow, earnings soon get a ring, lines join stocks that move
// together beyond the market. Drag a sector or a stock off the planet to open it; circle an area to list it or make a
// new planet; split the planet into bearish and bullish by the code score. Pinch or wheel to zoom. Data: backend/invest/planets.py
// on the PC, local/planets.ts on the phone (the same rules; no AI on the phone, so no "Ask AI").
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Holding, type LookupHit } from "../api";
import { Hint } from "../components/Hint";
import { ModalShell } from "../components/Modals";
import { phoneUi } from "../device";
import { localDay, shortDay } from "../format";
import table from "../sectors.json";
import {
  BUILT_IN, capText, lean, together, type Market, type Member, PART_NAME, type PlanetData, type PlanetLoad, planetApi, reasons,
  type Saved, spec as mkSpec, STAGE, signedPct as pct
} from "../planets/data";
import { dayMoves, edge, frame, frameIndex, heat, inPoly, type Placed, type PlanetMove, R, sectorLayout, splitLayout, todayMove } from "../planets/layout";
import { labelSize, sectorSize, shortSector } from "../planets/labels";
import { type Rel, RelationView } from "../planets/RelationView";

const StockPage = lazy(() => import("./StockPage").then((m) => ({ default: m.StockPage })));
const SectorView = lazy(() => import("../planets/SectorView").then((m) => ({ default: m.SectorView })));

type Mode = "sectors" | "split";
type Drag = { kind: "stock" | "sector" | "pan" | "lasso"; id: string; x0: number; y0: number; x: number; y: number; moved: number; cam?: Cam };
type Cam = { x: number; y: number; k: number };
type Open = { kind: "stock" | "sector"; id: string } | null;
const SECTOR_NAMES = Object.keys((table as { sectors: Record<string, unknown> }).sectors);
const VIEW = R + 70;

export function Planets({ holdings, base, onReload, onAsk }: {
  holdings: Holding[]; base: string; onReload: () => void; onAsk?: (q: string) => void;
}) {
  const [markets, setMarkets] = useState<Market[]>([]);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [savedReady, setSavedReady] = useState(false);      // a saved planet is looked up only once the list has come
  // the phone starts with the portfolio: a big market is a year of prices for hundreds of stocks over the phone's connection
  const first = phoneUi() ? "portfolio" : "sp500";
  const [cur, setCur] = useState<string>(() => { try { return localStorage.getItem("planet") || first; } catch { return first; } });
  const [load, setLoad] = useState<PlanetLoad | null>(null);
  const [mode, setMode] = useState<Mode>("sectors");
  const [sel, setSel] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [lasso, setLasso] = useState<[number, number][] | null>(null);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const [building, setBuilding] = useState(false);
  const [adding, setAdding] = useState(false);              // the market list ("＋ Market")
  const [lapse, setLapse] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [rel, setRel] = useState<Rel | null>(null);         // a link opened in the side panel
  const [showLinks, setShowLinks] = useState(() => { try { return localStorage.getItem("planet.links") === "1"; } catch { return false; } });
  const toggleLinks = () => setShowLinks((v) => { try { localStorage.setItem("planet.links", v ? "0" : "1"); } catch { /* remembered only when it can be */ } return !v; });
  const [tool, setTool] = useState<"move" | "lasso">("move");
  const [cam, setCam] = useState<Cam>({ x: 0, y: 0, k: 1 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const side = useRef<HTMLElement>(null);
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; mx: number; my: number; cam: Cam } | null>(null);
  const moved = useRef(0);                                  // how far the pointer went (a pan does not re-render per move)
  const phone = phoneUi();

  // pan and pinch: at most one camera update per screen frame
  const camNow = useRef(cam);
  camNow.current = cam;
  const camNext = useRef<Cam | null>(null), camRaf = useRef(0);
  const queueCam = useCallback((f: (c: Cam) => Cam) => {
    camNext.current = f(camNext.current ?? camNow.current);
    if (!camRaf.current) camRaf.current = requestAnimationFrame(() => {
      camRaf.current = 0;
      const n = camNext.current;
      camNext.current = null;
      if (n) setCam(n);
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(camRaf.current), []);

  const all = useMemo(() => [...BUILT_IN, ...saved], [saved]);
  // the last planet, once known: a saved one waits for the saved list (never a big market in its place), a lost one is the first
  const builtIn = BUILT_IN.find((p) => p.id === cur);
  const found = builtIn ?? saved.find((p) => p.id === cur);
  const planet = found ?? BUILT_IN.find((p) => p.id === first)!;
  const known = !!found || savedReady;
  useEffect(() => { if (known) try { localStorage.setItem("planet", planet.id); } catch { /* private window */ } }, [planet.id, known]);
  useEffect(() => {
    planetApi.markets().then((m) => setMarkets(m.markets)).catch(() => undefined);
    planetApi.saved().then(setSaved).catch(() => undefined).finally(() => setSavedReady(true));
  }, []);

  // load the planet; poll while the server builds it
  const specKey = known ? JSON.stringify(planet.spec) : "";
  useEffect(() => {
    if (!specKey) return;
    let alive = true, timer = 0;
    setLoad(null); setSel(null); setPicked(null); setLapse(null); setPlaying(false); setOpen(null); setRel(null);
    const tick = () => planetApi.load(planet.spec).then((r) => {
      if (!alive) return;
      setLoad(r);
      if (r.state === "loading" || (r.state === "ready" && r.refreshing)) timer = window.setTimeout(tick, r.state === "loading" ? 1200 : 15000);
    }).catch((e: Error) => alive && setLoad({ state: "error", error: e.message }));
    tick();
    return () => { alive = false; clearTimeout(timer); };
  }, [specKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const data = load?.state === "ready" ? load : null;
  const members = useMemo(() => data?.members ?? [], [data]);
  const byT = useMemo(() => new Map(members.map((m) => [m.t, m])), [members]);
  const mineKey = holdings.map((h) => h.ticker).join(",");
  // keyed on the tickers: each price poll brings a new holdings array, and the dot layer must not redraw for it
  const mine = useMemo(() => new Set(mineKey ? mineKey.split(",") : []), [mineKey]);
  // the portfolio on its own: dots sized by what the user holds (as on the Allocation pie); any other planet: market cap
  const byHolding = planet.spec.portfolio && !planet.spec.markets.length && !planet.spec.tickers.length;
  const sized = useMemo(() => (byHolding ? members.map((m) => ({ ...m, cap: m.pos ?? 0 })) : members), [members, byHolding]);
  const layouts = useMemo(() => ({} as Partial<Record<Mode, Placed>>), [sized]);   // both views kept: switching back is instant
  const placed: Placed = useMemo(() => (layouts[mode] ??= mode === "split" ? splitLayout(sized) : sectorLayout(sized)), [layouts, sized, mode]);
  const pos = useMemo(() => new Map(placed.dots.map((d) => [d.t, d])), [placed]);
  const series = data?.series ?? null;
  const fIdx = useMemo(() => (series ? frameIndex(series) : null), [series]);
  const fr = useMemo(() => (series && fIdx && lapse != null ? frame(series, lapse, fIdx) : null), [series, fIdx, lapse]);
  // the whole planet's move (outline colour and the % above it): today's, or the replay day's against the day before
  const today = useMemo(() => todayMove(sized), [sized]);
  const days = useMemo(() => (series ? dayMoves(series, sized) : null), [series, sized]);
  const shown: PlanetMove | null = lapse == null ? today : days?.[lapse] ?? null;
  const lastDay = series?.dates[series.dates.length - 1];
  const when = lapse != null && series ? `on ${shortDay(series.dates[lapse], true)}`
    : lastDay && lastDay !== localDay() ? `on ${shortDay(lastDay, true)}` : "today";      // the market is closed: its last day
  const rim = edge(shown?.pct);

  // time-lapse: one trading day every 120 ms
  useEffect(() => {
    if (!playing || !series) return;
    const id = window.setInterval(() => setLapse((i) => {
      const n = (i ?? 0) + 1;
      if (n >= series.dates.length) { setPlaying(false); return series.dates.length - 1; }
      return n;
    }), 120);
    return () => clearInterval(id);
  }, [playing, series]);

  // ------------------------------------------------------------------ pointer: pan, zoom, drag out, lasso
  // how many screen pixels one unit of the map takes (rounded: a small resize re-draws nothing): labels stay readable
  const stage = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(0);
  useEffect(() => {
    const el = stage.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setFit(Math.round((Math.min(el.clientWidth, el.clientHeight) / (2 * VIEW)) * 50) / 50));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const world = useCallback((cx: number, cy: number) => {
    const s = svg.current;
    if (!s) return { x: 0, y: 0 };
    const b = s.getBoundingClientRect();
    const u = (2 * VIEW) / Math.min(b.width, b.height);
    const vx = (cx - b.left - b.width / 2) * u, vy = (cy - b.top - b.height / 2) * u;
    return { x: (vx - cam.x) / cam.k, y: (vy - cam.y) / cam.k };
  }, [cam]);

  const down = (e: React.PointerEvent, kind: Drag["kind"], id = "") => {
    if (e.button !== 0 || pinch.current || touches.current.size > 1) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    const p = world(e.clientX, e.clientY);
    const k = kind === "pan" && (tool === "lasso" || e.shiftKey) ? "lasso" : kind;
    moved.current = 0;
    setDrag({ kind: k, id, x0: p.x, y0: p.y, x: p.x, y: p.y, moved: 0, cam });
    if (k === "lasso") { setLasso([[p.x, p.y]]); setPicked(null); }
  };
  const move = (e: React.PointerEvent) => {
    if (!drag) return;
    if (drag.kind === "pan") {
      const s = svg.current!.getBoundingClientRect(), u = (2 * VIEW) / Math.min(s.width, s.height);
      const dx = (e.movementX || 0) * u, dy = (e.movementY || 0) * u;
      queueCam((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
      moved.current += Math.abs(dx) + Math.abs(dy);
      return;
    }
    const p = world(e.clientX, e.clientY);
    moved.current = Math.max(moved.current, Math.hypot(p.x - drag.x0, p.y - drag.y0) * cam.k);
    if (drag.kind === "lasso") { setLasso((l) => (l && (l.length < 2 || Math.hypot(p.x - l[l.length - 1][0], p.y - l[l.length - 1][1]) > 4) ? [...l, [p.x, p.y]] : l)); return; }
    setDrag({ ...drag, x: p.x, y: p.y, moved: moved.current });
  };
  const up = () => {
    const d = drag && { ...drag, moved: moved.current };
    setDrag(null);
    if (!d) return;
    if (d.kind === "lasso") {
      const poly = lasso ?? [];
      setLasso(null);
      if (poly.length < 3) return;
      const inside = placed.dots.filter((t) => inPoly(t.x, t.y, poly)).map((t) => t.t);
      setPicked(inside.length ? inside : null);
      setSel(null);
      return;
    }
    if (d.kind === "pan") { if (d.moved < 3) { setSel(null); setPicked(null); setRel(null); } return; }
    const out = Math.hypot(d.x, d.y) > R + 12;
    if (d.moved > 6 && out) { setOpen({ kind: d.kind, id: d.id }); return; }
    if (d.moved <= 6) {
      if (d.kind === "stock") pickStock(d.id === sel ? null : d.id);
      else setOpen({ kind: "sector", id: d.id });
    }
  };
  // The wheel zooms the planet, never the page: React's wheel handler is passive (it cannot stop the page scrolling),
  // so a native listener with { passive: false } does it. A trackpad's small steps zoom a little, a mouse notch ~15%.
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    const f = Math.exp(-Math.max(-300, Math.min(300, dy)) * 0.0012);
    const s = svg.current!.getBoundingClientRect(), u = (2 * VIEW) / Math.min(s.width, s.height);
    const vx = (e.clientX - s.left - s.width / 2) * u, vy = (e.clientY - s.top - s.height / 2) * u;
    queueCam((c) => {
      const k = Math.max(0.6, Math.min(8, c.k * f));
      return { k, x: vx - ((vx - c.x) * k) / c.k, y: vy - ((vy - c.y) * k) / c.k };
    });
  };
  const wheelRef = useRef(wheel);
  wheelRef.current = wheel;
  const hasSvg = !!data;
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const on = (e: WheelEvent) => wheelRef.current(e);
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
  }, [hasSvg]);

  function pickStock(t: string | null) { setSel(t); setPicked(null); setRel(null); }

  // the stock or sector drawer: Escape closes it, focus goes to it and back where it was
  const drawerClose = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const back = document.activeElement as HTMLElement | null;
    drawerClose.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); back?.focus?.(); };
  }, [open]);

  // full screen (PC): the planet, its bar and side panel fill the screen; Esc leaves
  const root = useRef<HTMLDivElement>(null);
  const [isFull, setIsFull] = useState(false);
  useEffect(() => {
    const on = () => setIsFull(document.fullscreenElement === root.current && !!root.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const full = () => (document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen())?.catch(() => undefined);

  // ------------------------------------------------------------------ saved planets
  const saveList = (list: Saved[]) => planetApi.save(list).then(setSaved).catch(() => undefined);
  const addPlanet = (p: Saved) => { const list = [...saved, p]; setSaved(list); saveList(list); setCur(p.id); setBuilding(false); setAdding(false); };
  // a market from the list: its planet if there is one already, else a new planet of it
  const addMarket = (m: Market) => {
    const have = all.find((p) => p.spec.markets.length === 1 && p.spec.markets[0] === m.id && !p.spec.portfolio && !p.spec.tickers.length && !p.spec.sectors.length);
    if (have) { setCur(have.id); setAdding(false); }
    else addPlanet({ id: `m-${m.id}`, name: m.name, spec: mkSpec({ markets: [m.id] }) });
  };
  const remove = (id: string) => { saveList(saved.filter((p) => p.id !== id)); if (cur === id) setCur(first); };

  // two fingers: zoom around the point between them (one finger keeps pan, drag-out and the lasso)
  const view = (cx: number, cy: number) => {
    const b = svg.current!.getBoundingClientRect(), u = (2 * VIEW) / Math.min(b.width, b.height);
    return { x: (cx - b.left - b.width / 2) * u, y: (cy - b.top - b.height / 2) * u };
  };
  const touchDown = (e: React.PointerEvent) => {
    if (e.pointerType !== "touch") return;
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.current.size === 2) {
      const [a, b] = [...touches.current.values()];
      const m = view((a.x + b.x) / 2, (a.y + b.y) / 2);
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: m.x, my: m.y, cam: camNext.current ?? cam };
      setDrag(null); setLasso(null);
    }
  };
  const touchMove = (e: React.PointerEvent) => {
    if (!touches.current.has(e.pointerId)) return false;
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = pinch.current;
    if (!p || touches.current.size < 2) return false;
    const [a, b] = [...touches.current.values()];
    const k = Math.max(0.6, Math.min(8, p.cam.k * Math.hypot(a.x - b.x, a.y - b.y) / p.d));
    const m = view((a.x + b.x) / 2, (a.y + b.y) / 2);
    queueCam(() => ({ k, x: m.x - ((p.mx - p.cam.x) * k) / p.cam.k, y: m.y - ((p.my - p.cam.y) * k) / p.cam.k }));
    return true;
  };
  const touchUp = (e: React.PointerEvent) => {
    touches.current.delete(e.pointerId);
    if (touches.current.size < 2) pinch.current = null;
  };

  // a narrow screen shows the details under the planet: bring them into view when a stock, a link or an area is picked
  useEffect(() => {
    if ((sel || rel || picked) && side.current && window.matchMedia?.("(max-width: 900px)").matches)
      side.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [sel, rel, picked]);

  const focus = sel ?? (hover && !hover.startsWith("s:") ? hover : null);
  const partners = useMemo(() => {                   // the lines drawn: only with Links on
    if (!data || !focus || !showLinks) return [];
    return data.links.filter((l) => l[0] === focus || l[1] === focus);
  }, [data, focus, showLinks]);
  const partnerSet = useMemo(() => (sel && showLinks ? new Set(partners.flatMap((l) => [l[0], l[1]])) : null), [sel, showLinks, partners]);
  const pickedSet = useMemo(() => (picked ? new Set(picked) : null), [picked]);
  // the dot layer re-renders only when what it shows changes (not on every pan or hover); its handlers stay the same
  const downRef = useRef(down);
  downRef.current = down;
  const onDot = useCallback((e: React.PointerEvent, t: string) => downRef.current(e, "stock", t), []);
  const onHover = useCallback((e: React.PointerEvent, t: string | null) => { if (e.pointerType !== "touch") setHover(t); }, []);
  const pickRef = useRef(pickStock);
  pickRef.current = pickStock;
  const onSelKey = useCallback((t: string) => pickRef.current(t), []);
  const selLinks = useMemo(() => (data && sel ? data.links.filter((l) => l[0] === sel || l[1] === sel) : []), [data, sel]);
  const dragOut = drag && (drag.kind === "stock" || drag.kind === "sector") && drag.moved > 6;

  return (
    <div className={`planets${phone ? " phone" : ""}`} ref={root}>
      <div className="pl-bar">
        <div className="pl-chips" role="tablist" aria-label="Planets">
          {all.map((p) => (
            <span key={p.id} className={`pl-chip${p.id === planet.id ? " on" : ""}`}>
              <button type="button" role="tab" aria-selected={p.id === planet.id} onClick={() => setCur(p.id)}>{p.name}</button>
              {!BUILT_IN.some((b) => b.id === p.id) && <button type="button" className="pl-x" aria-label={`Delete ${p.name}`} onClick={() => remove(p.id)}>×</button>}
            </span>
          ))}
          <button type="button" className="pl-chip add" onClick={() => setAdding(true)} disabled={!markets.length}
                  title="Pick a market from the full list">＋ Market</button>
          <button type="button" className="pl-chip add" onClick={() => setBuilding(true)}>＋ New planet</button>
        </div>
        <div className="pl-modes" role="group" aria-label="View">
          <button type="button" className={mode === "sectors" ? "on" : ""} aria-pressed={mode === "sectors"} onClick={() => { setMode("sectors"); setPicked(null); }}>Sectors</button>
          <button type="button" className={mode === "split" ? "on" : ""} aria-pressed={mode === "split"} onClick={() => { setMode("split"); setPicked(null); }}>Bearish · Bullish</button>
          <button type="button" className={tool === "lasso" ? "on" : ""} aria-pressed={tool === "lasso"} title="Circle an area (or hold Shift and drag)" onClick={() => setTool(tool === "lasso" ? "move" : "lasso")}>◌ Circle</button>
          <button type="button" className={showLinks ? "on" : ""} aria-pressed={showLinks} title="Lines between stocks (and sectors) that move together beyond the market"
                  onClick={toggleLinks}>⟋ Links</button>
          {!phone && document.fullscreenEnabled && (
            <button type="button" className={isFull ? "on" : ""} aria-pressed={isFull} title={isFull ? "Leave full screen (Esc)" : "Full screen"} onClick={full}>
              ⛶ {isFull ? "Exit" : "Full screen"}
            </button>
          )}
        </div>
      </div>

      <div className="pl-main">
        <div ref={stage} className={`pl-stage${tool === "lasso" ? " lasso" : ""}${dragOut ? " dragging" : ""}${playing ? " playing" : ""}`}>
          {!data ? <Loading load={load} name={planet.name} /> : (
            <svg ref={svg} viewBox={`${-VIEW} ${-VIEW} ${2 * VIEW} ${2 * VIEW}`} className="pl-svg" role="group" aria-label={`${planet.name}: ${members.length} stocks`}
                 onPointerDownCapture={touchDown} onPointerUpCapture={touchUp} onPointerCancelCapture={touchUp}
                 onPointerDown={(e) => { if (!pinch.current) down(e, "pan"); }} onPointerMove={(e) => { if (!touchMove(e) && !pinch.current) move(e); }}
                 onPointerUp={up} onPointerCancel={up}
                 onDoubleClick={(e) => { if (!(e.target as Element).closest?.(".pl-dot, .pl-slabel")) setCam({ x: 0, y: 0, k: 1 }); }}>
              <defs>
                <radialGradient id="pl-body" cx="38%" cy="32%" r="75%">
                  <stop offset="0%" stopColor="#3b2f7a" /><stop offset="55%" stopColor="#21194a" /><stop offset="100%" stopColor="#120e28" />
                </radialGradient>
                <radialGradient id="pl-atmo"><stop offset="86%" stopColor={rim ?? "#7d6cf0"} stopOpacity="0" /><stop offset="93%" stopColor={rim ?? "#7d6cf0"} stopOpacity={rim ? ".5" : ".35"} /><stop offset="100%" stopColor={rim ?? "#7d6cf0"} stopOpacity="0" /></radialGradient>
                <linearGradient id="pl-split" x1="0" x2="1"><stop offset="0%" stopColor="#e66767" stopOpacity=".16" /><stop offset="50%" stopColor="#000" stopOpacity="0" /><stop offset="100%" stopColor="#0ca30c" stopOpacity=".16" /></linearGradient>
                <filter id="pl-glow" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="3.5" /></filter>
                <clipPath id="pl-clip"><circle r={R} /></clipPath>
              </defs>
              <g transform={`translate(${cam.x.toFixed(1)},${cam.y.toFixed(1)}) scale(${cam.k.toFixed(3)})`}>
                <circle r={R * 1.09} fill="url(#pl-atmo)" />
                <circle r={R} fill="url(#pl-body)" className={`pl-planet${rim ? " moved" : ""}`} style={rim ? { stroke: rim } : undefined} />
                <PlanetPct move={shown} when={when} holding={byHolding} k={cam.k} />
                {mode === "split" && (
                  <g clipPath="url(#pl-clip)" className="pl-splitbg">
                    <rect x={-R} y={-R} width={2 * R} height={2 * R} fill="url(#pl-split)" />
                    <line x1={0} x2={0} y1={-R} y2={R} />
                  </g>
                )}
                {mode === "split" && (
                  <g className="pl-arrows" aria-hidden="true">
                    <text x={-R * 0.52} y={-R - 22} textAnchor="middle">bearish ←</text>
                    <text x={R * 0.52} y={-R - 22} textAnchor="middle">→ bullish</text>
                  </g>
                )}
                {mode === "split" && placed.dots.length === 0 && (
                  <text className="pl-empty" y={0} textAnchor="middle">No stock has two checks with data yet · try Refresh in a few minutes</text>
                )}
                {mode === "sectors" && placed.clusters.map((c) => (
                  <g key={c.s} className={`pl-cluster${hover === `s:${c.s}` ? " hot" : ""}`}>
                    <circle cx={c.x} cy={c.y} r={c.r} />
                  </g>
                ))}
                {mode === "sectors" && showLinks && data.sector_links.map(([a, b, r]) => {
                  const A = placed.clusters.find((c) => c.s === a), B = placed.clusters.find((c) => c.s === b);
                  if (!A || !B) return null;
                  const path = `M${A.x},${A.y} Q${(A.x + B.x) * 0.3},${(A.y + B.y) * 0.3} ${B.x},${B.y}`;
                  const on = rel?.kind === "sectors" && ((rel.a === a && rel.b === b) || (rel.a === b && rel.b === a));
                  return <g key={`${a}~${b}`}>
                    <path className={`pl-slink${on ? " on" : ""}`} d={path} style={{ strokeWidth: 1 + r * 4 }} />
                    <path className="pl-hit" d={path} role="button" tabIndex={0} aria-label={`${a} and ${b}: what this link means`}
                          onPointerDown={(e) => e.stopPropagation()} onClick={() => { setRel({ kind: "sectors", a, b, r }); setSel(null); setPicked(null); }}
                          onKeyDown={(e) => { if (e.key === "Enter") setRel({ kind: "sectors", a, b, r }); }}>
                      <title>{`${a} and ${b} move together beyond the market: click for what it means`}</title></path>
                  </g>;
                })}
                {partners.map(([a, b, r]) => {
                  const A = pos.get(a), B = pos.get(b);
                  return A && B ? <g key={`${a}~${b}`}>
                    <line className="pl-link" x1={A.x} y1={A.y} x2={B.x} y2={B.y} style={{ strokeOpacity: 0.3 + r * 0.6 }} />
                    <line className="pl-hit" x1={A.x} y1={A.y} x2={B.x} y2={B.y} onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => setRel({ kind: "stocks", a, b, r })}><title>{`${a} and ${b}: click for what this link means`}</title></line>
                  </g> : null;
                })}
                <DotLayer placed={placed} byT={byT} fr={fr} mine={mine} picked={pickedSet} partners={partnerSet} sel={sel}
                          px={fit * Math.round(cam.k * 4) / 4} soft={phone} onDot={onDot} onHover={onHover} onSel={onSelKey} />
                {mode === "sectors" && placed.clusters.map((c) => (
                  <text key={c.s} x={c.x} y={c.y - c.r - 6} className="pl-slabel" style={{ fontSize: sectorSize(c.r, cam.k, fit * cam.k) }}
                        onPointerDown={(e) => down(e, "sector", c.s)} onPointerEnter={(e) => onHover(e, `s:${c.s}`)} onPointerLeave={(e) => onHover(e, null)}>
                    {phone ? shortSector(c.s) : c.s}<title>{`${c.s}: ${c.n} stocks. Drag it off the planet (or click) to open.`}</title>
                  </text>
                ))}
                {lasso && <polygon className="pl-lasso" points={lasso.map((p) => p.join(",")).join(" ")} />}
                {dragOut && drag && (
                  <g className="pl-ghost" transform={`translate(${drag.x},${drag.y})`}>
                    <circle r={drag.kind === "sector" ? 34 : 18} />
                    <text y={4}>{drag.id}</text>
                  </g>
                )}
              </g>
              {dragOut && <text className="pl-drop" y={VIEW - 18} textAnchor="middle">Drop outside the planet to open</text>}
            </svg>
          )}
          {data && !phone && <Legend lapse={lapse != null} split={mode === "split"} off={placed.off.length} links={showLinks} holding={byHolding} />}
        </div>

        {data && phone && <Legend lapse={lapse != null} split={mode === "split"} off={placed.off.length} links={showLinks} holding={byHolding} />}
        <aside className="pl-side" aria-label="Details" ref={side}>
          {rel && data ? <RelationView rel={rel} data={data} by={byT} mine={mine} onBack={() => setRel(null)} onRel={setRel}
                                       onOpenStock={(t) => setOpen({ kind: "stock", id: t })} onOpenSector={(s) => setOpen({ kind: "sector", id: s })} onAsk={onAsk} />
            : picked ? <Picked list={picked.map((t) => byT.get(t)!).filter(Boolean)} split={mode === "split"} onPick={(t) => pickStock(t)}
                            onMake={(name) => addPlanet({ id: `p${Date.now().toString(36)}`, name, spec: mkSpec({ tickers: picked.slice(0, 300) }) })} onClose={() => setPicked(null)} />
            : sel && byT.get(sel) ? <StockCard m={byT.get(sel)!} own={mine.has(sel)} links={selLinks} names={byT} onRel={setRel} onOpen={() => setOpen({ kind: "stock", id: sel })} onAsk={onAsk} />
            : data ? <Summary data={data} name={planet.name} onSector={(s) => setOpen({ kind: "sector", id: s })} /> : null}
        </aside>
      </div>

      {data?.series && (
        <div className="pl-lapse">
          <button type="button" className="btn sm" aria-label={playing ? "Pause" : "Play the last six months"}
                  onClick={() => { if (playing) setPlaying(false); else { if (lapse == null || lapse >= data.series!.dates.length - 1) setLapse(0); setPlaying(true); } }}>{playing ? "❚❚" : "▶"}</button>
          <input type="range" min={0} max={data.series.dates.length - 1} value={lapse ?? data.series.dates.length - 1} aria-label="Day"
                 aria-valuetext={lapse == null ? "Today" : shortDay(data.series.dates[lapse], true)}
                 onChange={(e) => { setPlaying(false); setLapse(Number(e.target.value)); }} />
          <span className="pl-day">{lapse == null ? "Today" : shortDay(data.series.dates[lapse], true)}</span>
          {lapse != null && <button type="button" className="btn sm ghost" onClick={() => { setPlaying(false); setLapse(null); }}>Today</button>}
          {lapse == null && <span className="muted small pl-lapse-hint">▶ replays the last 6 months · dots: gain since then · % on top: the planet's move that day</span>}
        </div>
      )}
      {data && (data.errors.length > 0 || data.truncated) && (
        <p className="muted small pl-err">{[...data.errors, data.truncated ? "The first 900 stocks are shown." : ""].filter(Boolean).join(" · ")}</p>
      )}
      {data && <p className="muted small pl-src">Members: {planet.spec.markets.length ? <WikiLinks ids={planet.spec.markets} markets={markets} /> : "your choice"} · Prices, ratings: Yahoo Finance · Scores: the app's own checks</p>}

      {open && (
        <div className="pl-drawer" role="dialog" aria-modal="true" aria-label={open.id}>
          <button type="button" className="pl-close" aria-label="Close" ref={drawerClose} onClick={() => setOpen(null)}>✕</button>
          <Suspense fallback={<div className="skeleton" style={{ height: 300 }} />}>
            {open.kind === "stock"
              ? <StockPage key={open.id} ticker={open.id} holding={holdings.find((h) => h.ticker === open.id) ?? null} base={base} onBack={() => setOpen(null)} onChanged={onReload} onAsk={onAsk} />
              : <SectorView name={open.id} members={members.filter((m) => m.s === open.id)} series={series} mine={mine}
                            onOpenStock={(t) => setOpen({ kind: "stock", id: t })} onPick={(t) => { setOpen(null); pickStock(t); }} />}
          </Suspense>
        </div>
      )}
      {building && <Builder markets={markets} onCancel={() => setBuilding(false)} onSave={addPlanet} />}
      {adding && <MarketList markets={markets} all={all} full={saved.length >= 40} onPick={addMarket} onCancel={() => setAdding(false)} />}
    </div>
  );
}

type Frame = Map<string, { pct: number | null; scale: number }>;

/** The stocks. A label shows once it can be read at this zoom (labels.ts; zoom comes in quarter steps, so a pinch re-draws the
 *  dots only when a label could appear). The phone draws holdings with a soft ring, not a blur filter (cheaper to paint). */
const DotLayer = memo(function DotLayer({ placed, byT, fr, mine, picked, partners, sel, px, soft, onDot, onHover, onSel }: {
  placed: Placed; byT: Map<string, Member>; fr: Frame | null; mine: Set<string>; picked: Set<string> | null; partners: Set<string> | null;
  sel: string | null; px: number; soft: boolean; onDot: (e: React.PointerEvent, t: string) => void;
  onHover: (e: React.PointerEvent, t: string | null) => void; onSel: (t: string) => void;
}) {
  return <>{placed.dots.map((d) => {
    const m = byT.get(d.t)!;
    const f = fr?.get(d.t);
    const r = d.r * (f?.scale ?? 1);
    const label = d.t.replace(/\.[A-Z]+$/, ""), size = labelSize(r, label.length, px);
    const own = mine.has(d.t);
    const dim = (picked && !picked.has(d.t)) || (partners && sel !== d.t && !partners.has(d.t));
    return (
      <g key={d.t} className={`pl-dot${own ? " mine" : ""}${sel === d.t ? " sel" : ""}${dim ? " dim" : ""}`}
         style={{ transform: `translate(${d.x.toFixed(1)}px,${d.y.toFixed(1)}px)` }}
         onPointerDown={(e) => onDot(e, d.t)} onPointerEnter={(e) => onHover(e, d.t)} onPointerLeave={(e) => onHover(e, null)}
         role="button" tabIndex={0} aria-label={`${d.t}, ${m.n}: ${pct(m.chg)} today, ${lean(m.score)}${own ? ", you own it" : ""}`}
         onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSel(d.t); } }}>
        {own && (soft ? <circle r={r + 5} className="pl-glow soft" /> : <circle r={r + 5} className="pl-glow" filter="url(#pl-glow)" />)}
        {m.earn && <circle r={r + 3.2} className="pl-event"><title>{`Earnings ${shortDay(m.earn)}`}</title></circle>}
        <circle r={r} fill={heat(f ? f.pct : m.chg, f ? 15 : 3)} className="pl-body" />
        {size > 0 && <text y={size * 0.34} style={{ fontSize: size }}>{label}</text>}
      </g>
    );
  })}</>;
});

/** The planet's move over it: "+0.84% today" (or the replay day's). What it is and how much of the planet it counts is in
 *  its tooltip; with no move it says so. Its size holds on screen as the planet is zoomed. */
function PlanetPct({ move, when, holding, k }: { move: PlanetMove | null; when: string; holding: boolean; k: number }) {
  const v = move?.pct;
  const what = `The whole planet's move against the previous trading day's close: its stocks weighted by ${holding ? "your holding in each" : "market cap"}` +
    (move ? `, ${move.n} of ${move.of} stocks with a ${holding ? "value" : "market cap"} counted` : "") +
    (v == null ? ". Not shown: under half the planet's value has a price for that day." : ".");
  return (
    <text className={`pl-move ${v == null ? "none" : v >= 0 ? "up" : "down"}`} y={-R - 30} textAnchor="middle" style={{ fontSize: 30 / Math.sqrt(k) }}>
      {v == null ? `– ${when}` : `${pct(v, 2)} ${when}`}<title>{what}</title>
    </text>
  );
}

/** The Wikipedia articles a planet's members come from, with their licence (CC BY-SA 4.0). */
function WikiLinks({ ids, markets }: { ids: string[]; markets: Market[] }) {
  const ms = ids.map((id) => markets.find((m) => m.id === id)).filter((m): m is Market => !!m);
  if (!ms.length) return <>Wikipedia lists (CC BY-SA 4.0)</>;
  return <>{ms.map((m, i) => <span key={m.id}>{i > 0 ? ", " : ""}{m.page
    ? <a href={`https://en.wikipedia.org/wiki/${encodeURIComponent(m.page.replace(/ /g, "_"))}`} target="_blank" rel="noreferrer noopener">{m.name} (Wikipedia)</a>
    : `${m.name} (Wikipedia)`}</span>)} · <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer noopener">CC BY-SA 4.0</a></>;
}

/** "＋ Market": every market the app can read, by region. One already on a chip opens; any other becomes a new planet. */
function MarketList({ markets, all, full, onPick, onCancel }: { markets: Market[]; all: Saved[]; full: boolean; onPick: (m: Market) => void; onCancel: () => void }) {
  const has = (id: string) => all.some((p) => p.spec.markets.length === 1 && p.spec.markets[0] === id && !p.spec.portfolio && !p.spec.tickers.length && !p.spec.sectors.length);
  const regions = [...new Set(markets.map((m) => m.region))];
  let n = 0;
  return (
    <ModalShell label="Add a market" onClose={onCancel}>
      <div className="pl-build pl-mlist">
        <h3>Add a market</h3>
        <p className="muted small">Each market is a planet of its member stocks (the list from Wikipedia). One you already have just opens.</p>
        {regions.map((r) => (
          <div key={r} className="pl-group"><span className="muted small">{r}</span>
            <div className="pl-tags">
              {markets.filter((m) => m.region === r).map((m) => {
                const on = has(m.id);
                return <button type="button" key={m.id} autoFocus={n++ === 0} className={on ? "on" : ""} disabled={!on && full}
                               title={on ? "Already a planet: opens it" : full ? "40 saved planets is the most: delete one first" : `Add ${m.name} as a planet`}
                               onClick={() => onPick(m)}>{m.name}{on ? " ✓" : ""}</button>;
              })}
            </div>
          </div>
        ))}
        {full && <p className="muted small">You have 40 saved planets, the most there can be: delete one to add another.</p>}
        <div className="pl-actions"><button type="button" className="btn ghost" onClick={onCancel}>Close</button></div>
      </div>
    </ModalShell>
  );
}

function Loading({ load, name }: { load: PlanetLoad | null; name: string }) {
  if (load?.state === "error") return <div className="pl-loading"><p className="err">{load.error}</p></div>;
  const p = load?.state === "loading" ? load.progress : 0.02;
  return (
    <div className="pl-loading" role="status">
      <svg viewBox="-60 -60 120 120" className="pl-orb" aria-hidden="true">
        <circle r={44} className="track" /><circle r={44} className="fill" style={{ strokeDasharray: `${(p * 276).toFixed(0)} 276` }} />
        <circle r={30} className="core" />
      </svg>
      <b>{name}</b>
      <span className="muted">{load?.state === "loading" ? STAGE[load.stage] ?? load.stage : "Starting"}…</span>
      <span className="muted small">The first time takes a minute: a year of prices for every stock.{phoneUi() ? " Big markets use more mobile data." : ""}</span>
    </div>
  );
}

function Legend({ lapse, split, off, links, holding }: { lapse: boolean; split: boolean; off: number; links: boolean; holding: boolean }) {
  return (
    <div className="pl-legend" aria-hidden="true">
      <span className="pl-heat"><i style={{ background: `linear-gradient(90deg, ${heat(-3)}, ${heat(0)}, ${heat(3)})` }} />{lapse ? "−15% … +15% since the start" : "−3% … +3% today"}</span>
      <span><b className="lg-glow" />yours</span>
      <span><b className="lg-ring" />earnings soon</span>
      <span>size: {holding ? "your holding" : "market cap"}</span>
      <span><b className="lg-edge" />planet: its move ({holding ? "by holding" : "cap-weighted"})</span>
      {split && off > 0 && <span>{off} without enough data</span>}
      {links && <span><b className="lg-link" />move together (point at a stock)</span>}
    </div>
  );
}

function ScoreBar({ s }: { s: number | null }) {
  return (
    <div className="pl-score" role="img" aria-label={lean(s)}>
      <span className="b">bearish</span>
      <span className="track">{s != null && <i style={{ left: `${(50 + s * 50).toFixed(1)}%` }} />}</span>
      <span className="u">bullish</span>
    </div>
  );
}

function StockCard({ m, own, links, names, onRel, onOpen, onAsk }: { m: Member; own: boolean; links: [string, string, number][];
  names: Map<string, Member>; onRel: (r: Rel) => void; onOpen: () => void; onAsk?: (q: string) => void }) {
  const [more, setMore] = useState(false);
  const q = `Planets put ${m.t} at "${lean(m.score)}" (score ${m.score?.toFixed(2) ?? "none"}) from these checks: ${m.parts.map((p) => `${PART_NAME[p.k]}: ${p.text}`).join("; ")}. In 3 short lines: is that fair, and what do the checks miss?`;
  return (
    <div className="pl-card">
      <div className="pl-card-h">
        <b>{m.t}</b>{own && <span className="pl-own">yours</span>}
        <span className={`pl-chg ${(m.chg ?? 0) >= 0 ? "up" : "down"}`}>{pct(m.chg)}</span>
      </div>
      <div className="muted small">{m.n} · {m.s}{m.cap ? ` · ${capText(m.cap)}` : ""}{m.earn ? ` · earnings ${shortDay(m.earn)}` : ""}</div>
      <ScoreBar s={m.score} />
      <ul className="pl-parts">
        {m.parts.map((p) => (
          <li key={p.k}>
            <span className="k">{PART_NAME[p.k]}{p.w > 1 ? " ×2" : ""}</span>
            <span className="bar"><i className={p.s >= 0 ? "up" : "down"} style={{ width: `${Math.abs(p.s) * 50}%`, [p.s >= 0 ? "left" : "right"]: "50%" }} /></span>
            <span className="t">{p.text}</span>
          </li>
        ))}
        {!m.parts.length && <li className="muted small">No checks could be read for this stock.</li>}
      </ul>
      {links.length > 0 && (
        <div className="pl-moves">
          <div className="small"><b>Moves with</b>
            <Hint label="What moving together means">Over the last year, on days this stock did better or worse than the planet as a
              whole, these stocks often did the same (r: correlation of those extra daily moves, 1 = always in step). Usual reasons: two
              share classes of one company, the same business or customers, the same supply chain. It is not a reason to buy or sell;
              owning both adds less spread than it looks. Click one for why.</Hint></div>
          <ul>
            {(more ? links : links.slice(0, 5)).map(([a, b, r]) => {
              const o = a === m.t ? b : a, om = names.get(o);
              return <li key={o}><button type="button" className="pl-moverow" onClick={() => onRel({ kind: "stocks", a: m.t, b: o, r })}
                                         title={`Why ${m.t} and ${o} move together`}>
                <b>{o}</b><span className="muted small"> {together(r)} · r {r.toFixed(2)}{om && om.s !== m.s ? ` · ${om.s}` : ""}</span><span className="why">why ›</span></button></li>;
            })}
          </ul>
          {links.length > 5 && <button type="button" className="btn sm ghost" onClick={() => setMore(!more)}>{more ? "Fewer" : `+${links.length - 5} more`}</button>}
        </div>
      )}
      <div className="pl-actions">
        <button type="button" className="btn sm" onClick={onOpen}>Open {m.t}</button>
        {onAsk && m.parts.length > 0 && <button type="button" className="btn sm ghost" onClick={() => onAsk(q)} title="A short AI view of these numbers (opens the advisor)">Ask AI ›</button>}
      </div>
    </div>
  );
}

function Picked({ list, split, onPick, onMake, onClose }: { list: Member[]; split: boolean; onPick: (t: string) => void; onMake: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const sorted = [...list].sort((a, b) => (split ? (b.score ?? -9) - (a.score ?? -9) : (b.cap ?? 0) - (a.cap ?? 0)));
  const avg = list.filter((m) => m.score != null);
  const mean = avg.length ? avg.reduce((a, m) => a + m.score!, 0) / avg.length : null;
  return (
    <div className="pl-card">
      <div className="pl-card-h"><b>{list.length} stocks</b><span className="muted small">{lean(mean)}</span><button type="button" className="pl-x" aria-label="Clear" onClick={onClose}>×</button></div>
      <ScoreBar s={mean} />
      <ul className="pl-picked">
        {sorted.slice(0, 60).map((m) => {
          const why = reasons(m, 1)[0];
          return (
            <li key={m.t}><button type="button" onClick={() => onPick(m.t)}>
              <span className="tk">{m.t}</span><span className={`pl-chg ${(m.chg ?? 0) >= 0 ? "up" : "down"}`}>{pct(m.chg)}</span>
              {split ? <span className="why">{why ? why.text : lean(m.score)}</span> : <span className="why">{m.s}</span>}
            </button></li>
          );
        })}
      </ul>
      {list.length > 60 && <div className="muted small">and {list.length - 60} more</div>}
      <form className="pl-make" onSubmit={(e) => { e.preventDefault(); onMake(name.trim() || `My planet (${list.length})`); }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New planet name" maxLength={60} aria-label="New planet name" />
        <button type="submit" className="btn sm">Make a planet</button>
      </form>
    </div>
  );
}

function Summary({ data, name, onSector }: { data: PlanetData; name: string; onSector: (s: string) => void }) {
  const secs = useMemo(() => {
    const by = new Map<string, { n: number; cap: number; chg: number; w: number }>();
    for (const m of data.members) {
      const x = by.get(m.s) ?? { n: 0, cap: 0, chg: 0, w: 0 };
      x.n++; x.cap += m.cap ?? 0;
      if (m.chg != null && m.cap) { x.chg += m.chg * m.cap; x.w += m.cap; }
      by.set(m.s, x);
    }
    return [...by.entries()].map(([s, x]) => ({ s, n: x.n, cap: x.cap, chg: x.w ? x.chg / x.w : null })).sort((a, b) => b.cap - a.cap);
  }, [data]);
  const maxCap = Math.max(1, ...secs.map((s) => s.cap));
  return (
    <div className="pl-card">
      <div className="pl-card-h"><b>{name}</b><span className="muted small">{data.members.length} stocks</span>
        <Hint label="How Planets works">Drag a sector or a stock off the planet to open it (or tap a sector). Pinch or scroll to zoom. Circle an area (◌ or Shift-drag) to list it or make a planet
          from it. Bearish · Bullish places each stock by the app's own checks (analysts, trend, 12-month momentum, earnings outlook{phoneUi() ? "" : ", your saved advisor scan counts double"});
          click a stock for its numbers and the stocks it moves with. ⟋ Links draws those as
          lines (and sectors that move together as curves). ▶ replays the last 6 months.</Hint></div>
      <ul className="pl-secs">
        {secs.map((s) => (
          <li key={s.s}><button type="button" onClick={() => onSector(s.s)}>
            <span className="nm">{s.s}</span>
            <span className="cap"><i style={{ width: `${(s.cap / maxCap) * 100}%`, background: heat(s.chg) }} /></span>
            <span className={`pl-chg ${(s.chg ?? 0) >= 0 ? "up" : "down"}`}>{pct(s.chg)}</span>
          </button></li>
        ))}
      </ul>
    </div>
  );
}

function Builder({ markets, onCancel, onSave }: { markets: Market[]; onCancel: () => void; onSave: (p: Saved) => void }) {
  const [name, setName] = useState("");
  const [mk, setMk] = useState<string[]>([]);
  const [port, setPort] = useState(false);
  const [secs, setSecs] = useState<string[]>([]);
  const [tks, setTks] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<LookupHit[]>([]);
  useEffect(() => {
    const s = q.trim();
    if (s.length < 1) { setHits([]); return; }
    const id = window.setTimeout(() => api.lookup(s).then((h) => setHits(h.slice(0, 6))).catch(() => setHits([])), 250);
    return () => clearTimeout(id);
  }, [q]);
  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const ok = mk.length > 0 || port || tks.length > 0;
  const auto = [...mk.map((m) => markets.find((x) => x.id === m)?.name ?? m), port ? "Portfolio" : "", tks.length ? `${tks.length} stocks` : ""].filter(Boolean).join(" + ");
  return (
    <ModalShell label="New planet" onClose={onCancel}>
      <form className="pl-build" onSubmit={(e) => { e.preventDefault(); if (ok) onSave({ id: `p${Date.now().toString(36)}`, name: (name.trim() || auto).slice(0, 60), spec: mkSpec({ markets: mk, portfolio: port, tickers: tks, sectors: secs }) }); }}>
        <h3>New planet</h3>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={auto || "Name"} maxLength={60} aria-label="Name" autoFocus />
        <div className="pl-group"><span className="muted small">Markets (several merge into one)</span>
          <div className="pl-tags">
            {markets.map((m) => <button type="button" key={m.id} className={mk.includes(m.id) ? "on" : ""} aria-pressed={mk.includes(m.id)} onClick={() => toggle(mk, setMk, m.id)}>{m.name}</button>)}
            <button type="button" className={port ? "on" : ""} aria-pressed={port} onClick={() => setPort(!port)}>My portfolio</button>
          </div>
        </div>
        <div className="pl-group"><span className="muted small">Stocks</span>
          <div className="pl-tags">{tks.map((t) => <button type="button" key={t} className="on" onClick={() => toggle(tks, setTks, t)}>{t} ×</button>)}</div>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a stock" aria-label="Search a stock" />
          {hits.length > 0 && <ul className="pl-hits">{hits.map((h) => <li key={h.ticker}><button type="button" onClick={() => { if (!tks.includes(h.ticker)) setTks([...tks, h.ticker]); setQ(""); }}>
            <b>{h.ticker}</b> <span className="muted small">{h.name}</span></button></li>)}</ul>}
        </div>
        <div className="pl-group"><span className="muted small">Only these sectors (optional)</span>
          <div className="pl-tags">{SECTOR_NAMES.map((s) => <button type="button" key={s} className={secs.includes(s) ? "on" : ""} aria-pressed={secs.includes(s)} onClick={() => toggle(secs, setSecs, s)}>{s}</button>)}</div>
        </div>
        <div className="pl-actions"><button type="submit" className="btn" disabled={!ok}>Create</button><button type="button" className="btn ghost" onClick={onCancel}>Cancel</button></div>
      </form>
    </ModalShell>
  );
}
