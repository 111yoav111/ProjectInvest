// The report as a graph for the Constellation map (ReportMap.tsx): the verdict in the centre, the areas on ring 1,
// their facts on ring 2 with source satellites, and the advisor's cross-links. Pure functions, no DOM: tested in
// reportGraph.test.ts. Ids follow backend/invest/reports.py (section_ids / point_ids): keep the two rules the same.
import type { Point, ReportBody, ReportLink, Section } from "../api";
import { hostOf, safeUrl } from "../safe";
import { sectionTitle } from "./sectionTitle";

export type Sig = "bull" | "bear" | "neutral" | "none";
export type NodeKind = "verdict" | "stock" | "area" | "fact" | "source";
/** A fact's fact-check result: passed with figures / kept (no figures to check) / removed / not checked yet. */
export type FactStatus = "verified" | "kept" | "checked" | "removed" | "pending" | "unchecked" | "added" | "copied" | "note";

export type MapNode = {
  id: string; kind: NodeKind; label: string; text: string; signal: Sig; weight: number;
  parent?: string; section?: string; sectionTitle?: string; raw?: string;
  url?: string; date?: string; status?: FactStatus; sub?: string;
  /** A chat-added fact the user kept: the stock's next scan checks it against its source. */
  kept?: boolean;
  /** In a report on several stocks: the stock whose cluster holds this node. */
  stock?: string;
  /** Placed by layout(): world position, the angle from the centre, and where the label sits. */
  x: number; y: number; angle: number; anchor: "start" | "end" | "middle"; labelDy: number;
};
export type MapEdge = { id: string; from: string; to: string; kind: "tree" | "link"; why?: string; signal: Sig; weight: number };
export type MapGraph = { nodes: MapNode[]; edges: MapEdge[]; byId: Map<string, MapNode>; rings?: [number, number];
  /** One per stock cluster (a report on several stocks): its centre and ring radii, for the faint guide rings. */
  hubs?: { x: number; y: number; r: [number, number] }[] };
/** What a chat (or any caller) may add: a fact under an area (or a fact), or a new area under the verdict. */
export type AddNode = { id?: string; parent: string; text: string; label?: string; signal?: "bull" | "bear" | "neutral"; weight?: number; url?: string; date?: string };

/** What the panel says about a fact's check: [class, text]. */
export const STATUS_TEXT: Record<string, [string, string]> = {
  verified: ["ok", "✓ Verified: its figures match the data"],
  kept: ["", "No figures to check"],
  checked: ["ok", "✓ Kept by the fact check"],
  removed: ["bad", "✕ Removed by the fact check: its figures could not be confirmed"],
  pending: ["warn", "Figures not checked yet"],
  unchecked: ["", "Saved before fact checks existed"],
  added: ["warn", "Added in chat: not fact-checked"],
  copied: ["", "From a saved scan: its report has the full check"],
  note: ["", ""],
};

const ID_OK = /^[A-Za-z][\w-]{0,40}$/;
const SEC_SIG: Record<string, Sig> = { bullish: "bull", bearish: "bear", neutral: "neutral", mixed: "neutral" };
const PT_SIG = new Set(["bull", "bear", "neutral"]);
export const VERDICT_ID = "verdict";

/** Each section's id: its own "id" when it is a plain unique word, else "sec<n>" (same rule as reports.py). */
export function sectionIds(sections: unknown[]): string[] {
  const out: string[] = [];
  sections.forEach((s, i) => {
    const sid = s && typeof s === "object" ? (s as { id?: unknown }).id : undefined;
    out.push(typeof sid === "string" && ID_OK.test(sid) && !out.includes(sid) ? sid : `sec${i + 1}`);
  });
  return out;
}

const textOf = (p: unknown) => (typeof p === "string" ? p : p && typeof p === "object" ? String((p as { text?: unknown }).text ?? "") : "");
const weightOf = (w: unknown, dflt: number) => (typeof w === "number" && Number.isInteger(w) && w >= 1 && w <= 3 ? w : dflt);
export const areaTitle = (t: string) => sectionTitle(t).replace(/^\s*\d+\s*[·.:-]\s*/, "").trim() || sectionTitle(t);

/** A label short enough for the map: the text cut at a word boundary (the full text is in the side panel). */
export function shortLabel(s: string, max = 28): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.55 ? cut.slice(0, sp) : cut).replace(/[\s,;:(·-]+$/, "")}…`;
}

type Facts = { status?: string };

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** The centre's label: the ticker, two tickers side by side, or "N stocks". */
export const reportLabel = (ticks: string[]) => !ticks.length ? "Report" : ticks.length <= 2 ? ticks.join(" · ") : `${ticks.length} stocks`;
/** Which of the report's stocks a section is about: its "ticker", else a ticker in its id ("street-nvda"). */
export function stockOf(s: Section, sid: string, ticks: string[]): string | undefined {
  const own = typeof s?.ticker === "string" ? s.ticker.toUpperCase() : "";
  if (ticks.includes(own)) return own;
  const parts = sid.toLowerCase().split(/[-_]/);
  return parts.length > 1 ? ticks.find((t) => parts.includes(slug(t))) : undefined;
}
const sigWord = (n: MapNode) => n.raw === "mixed" ? "mixed" : n.signal === "bull" ? "bullish" : n.signal === "bear" ? "bearish" : n.signal === "neutral" ? "neutral" : "no data";

/** The report as nodes and edges (positions are 0 until layout()). Old reports work: a point takes its section's
 *  signal, weights default to 1 (points) and 2 (sections), and links are optional. */
export function deriveGraph(body: ReportBody, extra: AddNode[] = [], extraLinks: ReportLink[] = []): MapGraph {
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const blank = { x: 0, y: 0, angle: 0, anchor: "middle" as const, labelDy: 0 };
  const op = body.ai_opinion;
  const ticks = [...new Set((body.tickers ?? []).map((t) => String(t).toUpperCase()).filter(Boolean))];
  const tick = ticks[0];
  nodes.push({ id: VERDICT_ID, kind: "verdict", label: tick === "PORTFOLIO" ? "Portfolio" : reportLabel(ticks), sub: op?.stance ? shortLabel(op.stance, 24) : undefined,
               text: body.summary ?? "", signal: "none", weight: 3, ...blank });
  const secs = (body.sections ?? []) as Section[];
  const sids = sectionIds(secs);
  // a report on several stocks: one cluster per stock (its own lean and stance), areas about all of them in the middle
  const owner = ticks.length > 1 ? secs.map((s, i) => stockOf(s, sids[i], ticks)) : [];
  const hubId = new Map<string, string>();
  if (owner.some(Boolean)) {
    for (const t of ticks) {
      if (!owner.includes(t)) continue;
      let id = `stock-${slug(t)}`;
      while (sids.includes(id) || [...hubId.values()].includes(id)) id += "_";
      hubId.set(t, id);
      const tally = body.votes?.[t]?.tally;
      const bu = Number(tally?.bull ?? 0), be = Number(tally?.bear ?? 0);
      const stance = op?.stances?.[t];
      nodes.push({ id, kind: "stock", label: t, text: t, stock: t, weight: 3, parent: VERDICT_ID,
                   signal: !tally ? "none" : bu > be ? "bull" : be > bu ? "bear" : "neutral",
                   sub: typeof stance === "string" && stance.trim() ? shortLabel(stance, 20) : tally ? `${bu}▲ ${be}▼` : undefined, ...blank });
      edges.push({ id: `${VERDICT_ID}>${id}`, from: VERDICT_ID, to: id, kind: "tree", signal: "none", weight: 3 });
    }
  }
  const facts = (body.checked as { facts?: Facts } | undefined)?.facts;
  const ids = body.fact_ids && typeof body.fact_ids === "object" ? body.fact_ids : undefined;
  const verified = new Set(Array.isArray(ids?.verified) ? ids!.verified.map(String) : []);
  const removed = (Array.isArray(ids?.removed) ? ids!.removed : []).filter((r) => r && typeof r.id === "string");
  const status = (id: string): FactStatus => {
    if (facts?.status === "pending") return "pending";
    if (facts?.status !== "checked") return "unchecked";
    if (!ids) return "checked";
    return verified.has(id) ? "verified" : "kept";
  };
  secs.forEach((s, i) => {
    if (!s || typeof s !== "object") return;
    const sid = sids[i];
    const raw = typeof s.signal === "string" ? s.signal : "n/a";
    const sig = SEC_SIG[raw] ?? "none";
    const title = areaTitle(String(s.title ?? sid));
    const w = weightOf(s.weight, 2);
    const stock = owner[i];
    const up = stock ? hubId.get(stock)! : VERDICT_ID;
    nodes.push({ id: sid, kind: "area", label: shortLabel(title, 22), text: title, signal: sig, weight: w, parent: up,
                 section: sid, sectionTitle: title, raw, stock, ...blank });
    edges.push({ id: `${up}>${sid}`, from: up, to: sid, kind: "tree", signal: sig, weight: w });
    // kept points take the numbers the fact check did not remove, in order (reports.py point_ids)
    const gone = new Map(removed.filter((r) => r.id.startsWith(`${sid}.`)).map((r) => [r.id, r]));
    const pts: { id: string; p: Point | null; rem?: (typeof removed)[number] }[] = [];
    let n = 0;
    for (const p of (Array.isArray(s.points) ? s.points : []) as Point[]) {
      n++;
      while (gone.has(`${sid}.${n}`)) n++;
      if (textOf(p).trim()) pts.push({ id: `${sid}.${n}`, p });
    }
    for (const r of gone.values()) pts.push({ id: r.id, p: null, rem: r });
    pts.sort((a, b) => Number(a.id.slice(sid.length + 1)) - Number(b.id.slice(sid.length + 1)));
    const urls = new Set<string>();
    for (const { id, p, rem } of pts) {
      const o = p && typeof p === "object" ? p : {};
      const text = rem ? String(rem.text) : textOf(p);
      const psig = PT_SIG.has(String((o as { signal?: unknown }).signal ?? rem?.signal)) ? (String((o as { signal?: unknown }).signal ?? rem?.signal) as Sig) : sig === "none" ? "neutral" : sig;
      const url = safeUrl((o as { url?: unknown }).url);
      const date = typeof (o as { date?: unknown }).date === "string" ? (o as { date: string }).date : undefined;
      const pw = weightOf((o as { weight?: unknown }).weight, 1);
      const own = (o as { label?: unknown }).label;
      nodes.push({ id, kind: "fact", label: shortLabel(typeof own === "string" && own.trim() ? own : text), text, signal: psig, weight: pw, parent: sid, section: sid, sectionTitle: title,
                   url, date, status: rem ? "removed" : (o as { source?: unknown }).source === "chat" ? "added"
                     : (o as { from_report?: unknown }).from_report != null ? "copied" : (o as { note?: unknown }).note === true ? "note" : status(id),
                   kept: (o as { source?: unknown; keep?: unknown }).source === "chat" && (o as { keep?: unknown }).keep === true, stock, ...blank });
      edges.push({ id: `${sid}>${id}`, from: sid, to: id, kind: "tree", signal: psig, weight: pw });
      if (url) {
        urls.add(url);
        nodes.push({ id: `${id}~src`, kind: "source", label: hostOf(url), text: hostOf(url), signal: "none", weight: 1, parent: id,
                     section: sid, sectionTitle: title, url, date, stock, ...blank });
      }
    }
    let k = 0;
    for (const src of Array.isArray(s.sources) ? s.sources : []) {
      const url = safeUrl(src?.url);
      if (!url || urls.has(url) || k >= 4) continue;
      urls.add(url);
      k++;
      const t = String(src.title || hostOf(url));
      nodes.push({ id: `${sid}~s${k}`, kind: "source", label: shortLabel(t, 26), text: t, signal: "none", weight: 1, parent: sid,
                   section: sid, sectionTitle: title, url, stock, ...blank });
    }
  });
  const byId = new Map(nodes.map((x) => [x.id, x]));
  // nodes a chat added (never fact-checked: they say so in the panel)
  extra.forEach((a, i) => {
    const par = byId.get(a.parent);
    if (!par || par.kind === "source" || !String(a.text ?? "").trim()) return;
    const kind: NodeKind = par.kind === "verdict" || par.kind === "stock" ? "area" : "fact";
    let id = a.id && ID_OK.test(a.id.replace(/[.~]/g, "_")) ? a.id : `${par.id}.x${i + 1}`;
    while (byId.has(id)) id += "_";
    const sig: Sig = a.signal && PT_SIG.has(a.signal) ? a.signal : par.signal === "none" ? "neutral" : par.signal;
    const area = kind === "area" ? id : (par.section ?? par.id);
    const title = kind === "area" ? areaTitle(a.text) : par.sectionTitle;
    const node: MapNode = { id, kind, label: shortLabel(a.label || a.text, kind === "area" ? 22 : 28), text: a.text, signal: sig, weight: weightOf(a.weight, 1),
                            parent: par.id, section: area, sectionTitle: title, url: safeUrl(a.url), date: a.date, status: "added", stock: par.stock, ...blank };
    nodes.push(node);
    byId.set(id, node);
    edges.push({ id: `${par.id}>${id}`, from: par.id, to: id, kind: "tree", signal: sig, weight: node.weight });
  });
  const links = [...(Array.isArray(body.links) ? body.links : []), ...extraLinks];
  const seen = new Set<string>();
  // the same area in two stocks' clusters: linked, so the map reads across (e.g. Analysts: NVDA bullish, AMD mixed)
  if (hubId.size > 1) {
    const by = new Map<string, MapNode[]>();
    for (const n of nodes) if (n.kind === "area" && n.stock) by.set(n.text.toLowerCase(), [...(by.get(n.text.toLowerCase()) ?? []), n]);
    for (const grp of by.values()) {
      const one = grp.filter((n, i) => grp.findIndex((m) => m.stock === n.stock) === i);
      for (let i = 1; i < one.length; i++) {
        const a = one[i - 1], b = one[i];
        seen.add([a.id, b.id].sort().join("~"));
        edges.push({ id: `${a.id}~${b.id}`, from: a.id, to: b.id, kind: "link", signal: "none", weight: 1,
                     why: `${a.text}: ${a.stock} ${sigWord(a)} · ${b.stock} ${sigWord(b)}` });
      }
    }
  }
  for (const l of links.slice(0, 60)) {
    if (!l || typeof l.from !== "string" || typeof l.to !== "string" || l.from === l.to) continue;
    const a = byId.get(l.from), b = byId.get(l.to);
    const key = [l.from, l.to].sort().join("~");
    if (!a || !b || seen.has(key)) continue;           // a link to a missing point is dropped, never guessed
    seen.add(key);
    edges.push({ id: `${l.from}~${l.to}`, from: l.from, to: l.to, kind: "link", why: typeof l.why === "string" ? l.why.slice(0, 140) : undefined,
                 signal: "none", weight: 1 });
  }
  return { nodes, edges, byId };
}

/** The graph without these nodes and everything under them (the verdict stays). */
export function prune(g: MapGraph, ids: Set<string>): MapGraph {
  if (!ids.size) return g;
  const gone = (n: MapNode | undefined): boolean => !!n && n.id !== VERDICT_ID && (ids.has(n.id) || gone(g.byId.get(n.parent ?? "")));
  const nodes = g.nodes.filter((n) => !gone(n));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return { nodes, byId, edges: g.edges.filter((e) => byId.has(e.from) && byId.has(e.to)) };
}

/** Bull vs bear share, from each fact's weight times its area's weight (removed facts and neutral ones left out).
 *  null when nothing leans either way. */
export function balance(g: MapGraph): { bull: number; bear: number } | null {
  let bull = 0, bear = 0;
  for (const n of g.nodes) {
    if (n.kind !== "fact" || n.status === "removed") continue;
    const w = n.weight * (g.byId.get(n.section ?? "")?.weight ?? 2);
    if (n.signal === "bull") bull += w;
    else if (n.signal === "bear") bear += w;
  }
  if (bull + bear === 0) return null;
  const b = Math.round((100 * bull) / (bull + bear));
  return { bull: b, bear: 100 - b };
}

/** The ids lit when a node is hovered: the node, its chain up to the verdict and the tree edges between. */
export function pathToVerdict(g: MapGraph, id: string): Set<string> {
  const out = new Set<string>();
  let n = g.byId.get(id);
  while (n) {
    out.add(n.id);
    if (!n.parent) break;
    out.add(`${n.parent}>${n.id}`);
    n = g.byId.get(n.parent);
  }
  return out;
}

/** The cross-links that touch a node: "why it matters". */
export const linksOf = (g: MapGraph, id: string) => g.edges.filter((e) => e.kind === "link" && (e.from === id || e.to === id));

// ---------------------------------------------------------------- layout
export const SIZE = { verdict: 52, stock: 36, area: 18, fact: 7, source: 3.5, font: 12.5, areaFont: 13.5 };
export const factRadius = (w: number) => 5.5 + w * 1.5;
/** Width of a label in world units (an estimate of the app's sans at that size: tests use the same measure). */
export const textWidth = (s: string, font = SIZE.font) => s.length * font * 0.56 + 2;

type Box = { x0: number; y0: number; x1: number; y1: number };

/** The label's box for a placed node (world units). */
export function labelBox(n: MapNode): Box | null {
  if (n.kind === "source" || n.kind === "verdict" || n.kind === "stock") return null;
  const f = n.kind === "area" ? SIZE.areaFont : SIZE.font;
  const w = textWidth(n.label, f), h = f + 4;
  if (n.kind === "area") return { x0: n.x - w / 2, y0: n.y + SIZE.area + 6, x1: n.x + w / 2, y1: n.y + SIZE.area + 6 + h };
  const gap = factRadius(n.weight) + 6;
  if (n.anchor === "start") return { x0: n.x + gap, y0: n.y - h / 2, x1: n.x + gap + w, y1: n.y + h / 2 };
  if (n.anchor === "end") return { x0: n.x - gap - w, y0: n.y - h / 2, x1: n.x - gap, y1: n.y + h / 2 };
  const y = n.y + n.labelDy;
  return { x0: n.x - w / 2, y0: y - h / 2, x1: n.x + w / 2, y1: y + h / 2 };
}

export function dotBox(n: MapNode): Box {
  const r = n.kind === "verdict" ? SIZE.verdict : n.kind === "stock" ? SIZE.stock : n.kind === "area" ? SIZE.area : n.kind === "fact" ? factRadius(n.weight) : SIZE.source;
  return { x0: n.x - r, y0: n.y - r, x1: n.x + r, y1: n.y + r };
}

const overlap = (a: Box, b: Box, pad = 0) => Math.min(a.x1 + pad - b.x0, b.x1 + pad - a.x0, a.y1 + pad - b.y0, b.y1 + pad - a.y0) > 0;

function placeLabel(n: MapNode) {
  const c = Math.cos(n.angle), s = Math.sin(n.angle);
  if (Math.abs(c) > 0.42) { n.anchor = c > 0 ? "start" : "end"; n.labelDy = 0; }
  else { n.anchor = "middle"; n.labelDy = s < 0 ? -(factRadius(n.weight) + 10) : factRadius(n.weight) + 12; }
}

/** Ring radii for a cluster of areas: ring 1 (areas) and ring 2 (facts), far enough apart that a sector's facts sit
 *  at least ~34 units apart along the arc. */
function radii(g: MapGraph, areas: MapNode[]): [number, number] {
  const N = Math.max(1, areas.length);
  const R1 = Math.max(190, (N * 150) / (2 * Math.PI));
  const maxM = Math.max(1, ...areas.map((a) => g.nodes.filter((n) => n.kind === "fact" && n.section === a.id).length));
  return [R1, Math.max(R1 + 150, (maxM * 34) / (((2 * Math.PI) / N) * 0.8))];
}

/** One radial cluster: `areas` on ring 1 around (cx, cy), from angle `start`, their facts on ring 2. */
function ring(g: MapGraph, cx: number, cy: number, areas: MapNode[], [R1, R2]: [number, number], start: number) {
  const S = (2 * Math.PI) / Math.max(1, areas.length);
  areas.forEach((a, i) => {
    const th = start + i * S;
    Object.assign(a, { x: cx + R1 * Math.cos(th), y: cy + R1 * Math.sin(th), angle: th, anchor: "middle", labelDy: 0 });
    const fs = g.nodes.filter((n) => n.kind === "fact" && n.section === a.id && g.byId.get(n.parent ?? "")?.kind !== "fact");
    const m = fs.length;
    const step = m > 1 ? Math.min(0.24, (S * 0.82) / (m - 1)) : 0;
    fs.forEach((f, j) => {
      const ang = th + (j - (m - 1) / 2) * step;
      const r = R2 + (m >= 3 && j % 2 ? 44 : 0);
      Object.assign(f, { x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang), angle: ang });
      placeLabel(f);
    });
    // chat-added facts under a fact hang just outside it
    g.nodes.filter((n) => n.kind === "fact" && n.parent && g.byId.get(n.parent)?.kind === "fact" && n.section === a.id).forEach((f, j) => {
      const p = g.byId.get(f.parent!)!;
      const ang = p.angle + (j % 2 ? 1 : -1) * 0.06 * (1 + (j >> 1));
      const r = Math.hypot(p.x - cx, p.y - cy) + 70;
      Object.assign(f, { x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang), angle: ang });
      placeLabel(f);
    });
    // the section's own sources: purple satellites on the sector edge, between ring 1 and ring 2
    g.nodes.filter((n) => n.kind === "source" && n.parent === a.id).forEach((s, k) => {
      const ang = th + S * 0.5 - 0.06 - 0.045 * k * (R1 / ((R1 + R2) / 2));
      const r = (R1 + R2) / 2;
      Object.assign(s, { x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang), angle: ang });
    });
  });
}

/** Deterministic radial layout, then a light relaxation that pushes fact labels apart (no label overlaps another
 *  label or a dot). A report on several stocks: one cluster per stock around the centre, areas about all of them on
 *  the centre's own ring. Positions are written into the nodes. Returns the world bounds. */
export function layout(g: MapGraph): Box {
  const v = g.byId.get(VERDICT_ID)!;
  Object.assign(v, { x: 0, y: 0, angle: 0 });
  const mid = g.nodes.filter((n) => n.kind === "area" && n.parent === VERDICT_ID);
  const hubs = g.nodes.filter((n) => n.kind === "stock");
  g.rings = undefined; g.hubs = undefined;
  if (mid.length || !hubs.length) {
    g.rings = radii(g, mid);
    ring(g, 0, 0, mid, g.rings, -Math.PI / 2);
  }
  if (hubs.length) {
    const rs = hubs.map((h) => radii(g, g.nodes.filter((n) => n.kind === "area" && n.parent === h.id)));
    const far = Math.max(...rs.map((r) => r[1])) + 90;              // a cluster's reach, labels included
    const inner = g.rings ? g.rings[1] + 90 : SIZE.verdict + 40;
    const N = hubs.length;
    const D = Math.max(inner + far, N > 1 ? (far + 30) / Math.sin(Math.PI / N) : 0);
    g.hubs = [];
    hubs.forEach((h, i) => {
      // two stocks side by side, more around the centre
      const th = N === 2 ? Math.PI * (i === 0 ? 1 : 0) : -Math.PI / 2 + (i * 2 * Math.PI) / N;
      Object.assign(h, { x: D * Math.cos(th), y: D * Math.sin(th), angle: th, anchor: "middle", labelDy: 0 });
      const areas = g.nodes.filter((n) => n.kind === "area" && n.parent === h.id);
      // the areas start just past the trunk to the centre, so none sits on it
      ring(g, h.x, h.y, areas, rs[i], th + Math.PI + Math.PI / Math.max(1, areas.length));
      g.hubs!.push({ x: h.x, y: h.y, r: rs[i] });
    });
  }
  relax(g);
  // a fact's own source: a small satellite just off the dot (placed after the relaxation, it rides along)
  for (const s of g.nodes) {
    if (s.kind !== "source") continue;
    const p = g.byId.get(s.parent ?? "");
    if (p?.kind !== "fact") continue;
    const out = factRadius(p.weight) + 7;
    const side = p.anchor === "middle" ? -1 : 1;
    Object.assign(s, { x: p.x + side * out * 0.7 * (p.anchor === "end" ? -1 : 1), y: p.y - out * 0.85, angle: p.angle });
  }
  return bounds(g);
}

/** Pushes fact nodes (with their labels) apart until no label overlaps another label or dot, pulled gently back
 *  towards their place on the ring. Fixed: the verdict, the areas and their labels. */
export function relax(g: MapGraph, iterations = 260) {
  const mov = g.nodes.filter((n) => n.kind === "fact");
  const fixed: Box[] = [];
  for (const n of g.nodes) {
    if (n.kind === "verdict" || n.kind === "stock" || n.kind === "area") { fixed.push(dotBox(n)); const lb = labelBox(n); if (lb) fixed.push(lb); }
  }
  const home = mov.map((n) => ({ x: n.x, y: n.y }));
  // one box per fact (its dot and label together): pushes on separate boxes can cancel out and jam
  const boxes = (n: MapNode) => {
    const d = dotBox(n), l = labelBox(n);
    return [l ? { x0: Math.min(d.x0, l.x0), y0: Math.min(d.y0, l.y0), x1: Math.max(d.x1, l.x1), y1: Math.max(d.y1, l.y1) } : d];
  };
  const PAD = 3;
  for (let it = 0; it < iterations; it++) {
    let moved = false;
    const spring = it < iterations - 60 ? 0.03 : 0;
    for (let i = 0; i < mov.length; i++) {
      const a = mov[i];
      for (let j = i + 1; j < mov.length; j++) {
        const b = mov[j];
        for (const ba of boxes(a)) for (const bb of boxes(b)) {
          const d = push(ba, bb, PAD);
          if (!d) continue;
          a.x -= d[0] / 2; a.y -= d[1] / 2; b.x += d[0] / 2; b.y += d[1] / 2;
          moved = true;
        }
      }
      for (const f of fixed) for (const ba of boxes(a)) {
        const d = push(f, ba, PAD);
        if (!d) continue;
        a.x += d[0]; a.y += d[1];
        moved = true;
      }
      if (spring) { a.x += (home[i].x - a.x) * spring; a.y += (home[i].y - a.y) * spring; }
    }
    if (!moved && !spring) break;
  }
}

/** The smallest move (on one axis) that separates b from a, or null when they do not overlap. */
function push(a: Box, b: Box, pad: number): [number, number] | null {
  const dx1 = a.x1 + pad - b.x0, dx2 = b.x1 + pad - a.x0, dy1 = a.y1 + pad - b.y0, dy2 = b.y1 + pad - a.y0;
  if (dx1 <= 0 || dx2 <= 0 || dy1 <= 0 || dy2 <= 0) return null;
  const mx = dx1 < dx2 ? dx1 : -dx2, my = dy1 < dy2 ? dy1 : -dy2;
  // labels are wide and short: moving one up or down is the cheap way out, sideways only when it is much shorter
  return Math.abs(mx) * 2.5 < Math.abs(my) ? [mx + Math.sign(mx) * 0.01, 0] : [0, my + Math.sign(my) * 0.01];
}

/** Pairs of placed boxes that overlap (dots and labels of facts and areas, the verdict): [] when the map is clean. */
export function overlaps(g: MapGraph): [string, string][] {
  const items: { id: string; b: Box }[] = [];
  for (const n of g.nodes) {
    if (n.kind === "source") continue;
    items.push({ id: n.id, b: dotBox(n) });
    const lb = labelBox(n);
    if (lb) items.push({ id: `${n.id}:label`, b: lb });
  }
  const out: [string, string][] = [];
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    if (items[i].id.split(":")[0] === items[j].id.split(":")[0]) continue;
    if (overlap(items[i].b, items[j].b)) out.push([items[i].id, items[j].id]);
  }
  return out;
}

export function bounds(g: MapGraph): Box {
  const b: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const n of g.nodes) for (const x of [dotBox(n), labelBox(n)]) {
    if (!x) continue;
    b.x0 = Math.min(b.x0, x.x0); b.y0 = Math.min(b.y0, x.y0); b.x1 = Math.max(b.x1, x.x1); b.y1 = Math.max(b.y1, x.y1);
  }
  return b;
}

/** A gently bent curve from a to b (quadratic). `bend` > 0 bows it clockwise; cross-links bow toward the centre. */
export function curve(a: { x: number; y: number }, b: { x: number; y: number }, bend = 0.12): string {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, dx = b.x - a.x, dy = b.y - a.y;
  return `M${r1(a.x)},${r1(a.y)} Q${r1(mx - dy * bend)},${r1(my + dx * bend)} ${r1(b.x)},${r1(b.y)}`;
}
export function linkCurve(a: { x: number; y: number }, b: { x: number; y: number }): { d: string; mid: { x: number; y: number } } {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const cx = mx * 0.45, cy = my * 0.45;                      // pulled toward the verdict: arcs through the inside
  return { d: `M${r1(a.x)},${r1(a.y)} Q${r1(cx)},${r1(cy)} ${r1(b.x)},${r1(b.y)}`, mid: { x: (a.x + 2 * cx + b.x) / 4, y: (a.y + 2 * cy + b.y) / 4 } };
}
const r1 = (v: number) => Math.round(v * 10) / 10;
