// Saving the Constellation map (ReportMap.tsx): a single HTML file that works offline in any browser (the drawn
// map, its styles, the report's nodes and a small script for pan, zoom, hover and the side panel; no network, a
// strict CSP), and a PNG of the whole map.
import type { Report } from "../api";
import { type MapGraph, type MapNode, bounds, pathToVerdict, STATUS_TEXT } from "./reportGraph";

/** The map's CSS rules from the page's own style sheets (every rule that mentions "rmap"), and the colour tokens as
 *  they are now (the user's own colours included). */
export function mapCss(doc: Document = document): string {
  const out: string[] = [];
  for (const sh of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList;
    try { rules = sh.cssRules; } catch { continue; }
    for (const r of Array.from(rules)) if (r.cssText.includes("rmap")) out.push(r.cssText);
  }
  const cs = getComputedStyle(doc.documentElement);
  const toks = ["--page", "--surface", "--surface-2", "--surface-3", "--text", "--text-2", "--muted", "--border", "--accent", "--up", "--down", "--warn", "--grid", "--axis", "--radius"]
    .map((t) => `${t}:${cs.getPropertyValue(t).trim() || "initial"}`).join(";");
  return `:root{color-scheme:dark;${toks};font-family:${cs.fontFamily};font-size:14px;line-height:1.45}\n${out.join("\n")}`;
}

/** Text that goes inside <script type="application/json">: no "</script>" or "<!--" can close or confuse it. */
export const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The data the offline file's script reads: only what its panel shows. */
export function exportData(graph: MapGraph, report: Report) {
  const b = report.body;
  const pick = (n: MapNode) => ({ id: n.id, kind: n.kind, label: n.label, text: n.text, signal: n.signal, weight: n.weight, parent: n.parent,
                                  section: n.section, sectionTitle: n.sectionTitle, raw: n.raw, url: n.url, date: n.date, status: n.status, stock: n.stock });
  return {
    title: report.title, created: report.created_at, summary: b.summary ?? "",
    opinion: b.ai_opinion ? { stance: b.ai_opinion.stance ?? "", confidence: b.ai_opinion.confidence ?? "", text: b.ai_opinion.text ?? "", risks: b.ai_opinion.risks ?? [] } : null,
    gaps: (b.data_gaps ?? []).length,
    nodes: graph.nodes.map(pick),
    links: graph.edges.filter((e) => e.kind === "link").map((e) => ({ id: e.id, from: e.from, to: e.to, why: e.why ?? "" })),
    paths: Object.fromEntries(graph.nodes.map((n) => [n.id, [...pathToVerdict(graph, n.id)]])),
    bounds: bounds(graph),
    status: STATUS_TEXT,
  };
}

/** The whole offline page. `svgMarkup` and `headMarkup` are the map as drawn (React escaped every text in them). */
export function buildHtml(o: { title: string; css: string; svgMarkup: string; headMarkup: string; toolsMarkup: string; data: unknown }): string {
  const csp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
<style>
${o.css}
html,body{margin:0;height:100%;background:var(--page);color:var(--text)}
*{box-sizing:border-box}
.rmap.is-export{height:100vh;border-radius:0;border:0}
.rmap-foot{position:absolute;right:12px;bottom:8px;font-size:11px;color:var(--muted);pointer-events:none}
</style></head><body>
<div class="rmap is-export" data-zoom="near">
${o.headMarkup}
${o.toolsMarkup}
<div class="rmap-stage" tabindex="-1">${o.svgMarkup}
<div class="rmap-zoom"><button type="button" data-z="in" aria-label="Zoom in">+</button><button type="button" data-z="out" aria-label="Zoom out">−</button><button type="button" data-z="fit" aria-label="Fit the map">⤾</button></div>
<div class="rmap-foot">ProjectInvest · AI report, not financial advice · saved ${esc(new Date().toISOString().slice(0, 10))}</div>
</div></div>
<script type="application/json" id="rmap-data">${scriptJson(o.data)}</script>
<script>(${offlineRuntime.toString()})();</script>
</body></html>`;
}

/** Download the map as one offline HTML file. */
export function downloadMapHtml(o: { svg: SVGSVGElement; head: HTMLElement | null; graph: MapGraph; report: Report; name: string }) {
  const svg = o.svg.cloneNode(true) as SVGSVGElement;
  clean(svg);
  const head = o.head?.cloneNode(true) as HTMLElement | undefined;
  head?.querySelectorAll("[data-noexport]").forEach((x) => x.remove());
  const tools = o.svg.closest(".rmap")?.querySelector(".rmap-chips")?.cloneNode(true) as HTMLElement | undefined;
  const html = buildHtml({
    title: `${o.report.title} · map`, css: mapCss(), svgMarkup: svg.outerHTML, headMarkup: head?.outerHTML ?? "",
    toolsMarkup: tools ? `<div class="rmap-tools">${tools.outerHTML}</div>` : "", data: exportData(o.graph, o.report),
  });
  save(`${o.name}.html`, new Blob([html], { type: "text/html" }));
}

/** Download a PNG of the whole map (fitted, 2x), on the map's dark sky. */
export async function downloadMapPng(o: { svg: SVGSVGElement; graph: MapGraph; report: Report; name: string }) {
  const b = bounds(o.graph);
  const pad = 40, scale = 2;
  const W = Math.round(b.x1 - b.x0 + pad * 2), H = Math.round(b.y1 - b.y0 + pad * 2 + 30);
  const svg = o.svg.cloneNode(true) as SVGSVGElement;
  clean(svg);
  svg.querySelectorAll(".off").forEach((x) => x.remove());
  svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  svg.setAttribute("width", String(W * scale)); svg.setAttribute("height", String(H * scale));
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.querySelector(".rmap-cam")?.setAttribute("transform", `translate(${pad - b.x0},${pad + 30 - b.y0})`);
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
  // the map's colour rules hang off .rmap: the image's own root takes that class (without the page box styles)
  svg.classList.add("rmap");
  const font = getComputedStyle(document.documentElement).fontFamily;
  style.textContent = `${mapCss()}\nsvg.rmap{--k:1;display:block;border:0;border-radius:0;background:none;font-family:${font},sans-serif}\n` +
    "*{animation:none!important;transition:none!important}";
  svg.insertBefore(style, svg.firstChild);
  const cap = document.createElementNS("http://www.w3.org/2000/svg", "text");
  cap.setAttribute("x", "16"); cap.setAttribute("y", "22"); cap.setAttribute("class", "rmap-cap");
  cap.textContent = `${o.report.title} · ${o.report.created_at.slice(0, 10)} · ProjectInvest · AI report, not advice`;
  svg.appendChild(cap);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    await new Promise<void>((ok, bad) => { img.onload = () => ok(); img.onerror = () => bad(new Error("map image")); img.src = url; });
    const cv = document.createElement("canvas");
    cv.width = W * scale; cv.height = H * scale;
    const g = cv.getContext("2d");
    if (!g) return;
    sky(g, cv.width, cv.height);
    g.drawImage(img, 0, 0);
    const blob = await new Promise<Blob | null>((ok) => cv.toBlob(ok, "image/png"));
    if (blob) save(`${o.name}.png`, blob);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The page's star field and vignette, painted on a canvas (the same look as .rmap-stage). */
function sky(g: CanvasRenderingContext2D, w: number, h: number) {
  g.fillStyle = "#0d0d0d";
  g.fillRect(0, 0, w, h);
  const r = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.6);
  r.addColorStop(0, "rgba(30,56,84,0.55)"); r.addColorStop(1, "rgba(13,13,13,0)");
  g.fillStyle = r; g.fillRect(0, 0, w, h);
  let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < (w * h) / 9000; i++) {
    g.fillStyle = `rgba(255,255,255,${0.08 + rnd() * 0.3})`;
    g.fillRect(rnd() * w, rnd() * h, 1.4, 1.4);
  }
}

/** Interaction state is not saved: no hover, selection or dimming in the file. */
function clean(svg: SVGSVGElement) {
  svg.classList.remove("is-focus");
  svg.querySelectorAll(".lit, .hot, .sel").forEach((x) => x.classList.remove("lit", "hot", "sel"));
  svg.querySelectorAll(".rmap-flow > *").forEach((x) => x.remove());
}

function save(name: string, blob: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ------------------------------------------------------------------------------------------------------------------
 * The offline file's script. It runs on its own in the saved page (serialized with toString()): it must not use
 * anything from this module. It reads #rmap-data and only ever writes text with textContent.
 * ---------------------------------------------------------------------------------------------------------------- */
type OData = ReturnType<typeof exportData>;
function offlineRuntime() {
  const D = JSON.parse(document.getElementById("rmap-data")!.textContent || "{}") as OData;
  const byId = new Map(D.nodes.map((n) => [n.id, n]));
  const root = document.querySelector(".rmap") as HTMLElement;
  const stage = root.querySelector(".rmap-stage") as HTMLElement;
  const svg = root.querySelector(".rmap-svg") as SVGSVGElement;
  const camG = svg.querySelector(".rmap-cam") as SVGGElement;
  const flow = svg.querySelector(".rmap-flow") as SVGGElement;
  const SIG: Record<string, string> = { bull: "Bullish", bear: "Bearish", neutral: "Neutral", none: "No data" };
  let cam = { x: 0, y: 0, k: 1 };
  let sel: string | null = null;
  const filters: Record<string, boolean> = { bull: true, bear: true, neutral: true, sources: true };
  const apply = () => {
    camG.setAttribute("transform", `translate(${cam.x},${cam.y}) scale(${cam.k})`);
    root.style.setProperty("--k", String(cam.k));
    root.dataset.zoom = cam.k < 0.62 ? "far" : "near";
    stage.style.setProperty("--px", `${cam.x * 0.04}px`); stage.style.setProperty("--py", `${cam.y * 0.04}px`);
  };
  const fit = () => {
    const r = stage.getBoundingClientRect(), b = D.bounds;
    const k = Math.min(3, Math.max(0.18, Math.min(r.width / (b.x1 - b.x0), r.height / (b.y1 - b.y0)) * 0.94));
    cam = { k, x: r.width / 2 - ((b.x0 + b.x1) / 2) * k, y: r.height / 2 - ((b.y0 + b.y1) / 2) * k };
    apply();
  };
  const zoom = (f: number, px?: number, py?: number) => {
    const r = stage.getBoundingClientRect();
    const x = px ?? r.width / 2, y = py ?? r.height / 2, k = Math.min(3.2, Math.max(0.18, cam.k * f));
    cam = { k, x: x - ((x - cam.x) * k) / cam.k, y: y - ((y - cam.y) * k) / cam.k };
    apply();
  };
  const lit = (id: string | null) => {
    const on = new Set<string>();
    if (id) {
      for (const x of D.paths[id] || []) on.add(x);
      for (const l of D.links) if (l.from === id || l.to === id) { on.add(l.id); for (const x of D.paths[l.from === id ? l.to : l.from] || []) on.add(x); }
      for (const n of D.nodes) if (n.parent === id && n.kind !== "source") { on.add(n.id); on.add(`${id}>${n.id}`); }
    }
    svg.classList.toggle("is-focus", on.size > 0);
    svg.querySelectorAll<SVGElement>("[data-id],[data-e]").forEach((el) => {
      const k = el.getAttribute("data-id") ?? el.getAttribute("data-e") ?? "";
      el.classList.toggle("lit", on.has(k));
    });
  };
  const hidden = (n: OData["nodes"][number] | undefined): boolean => {
    if (!n) return false;
    if (n.kind === "source") return !filters.sources || hidden(byId.get(n.parent ?? ""));
    if (n.kind !== "fact") return false;
    return !filters[n.signal === "none" ? "neutral" : n.signal] || (byId.get(n.parent ?? "")?.kind === "fact" && hidden(byId.get(n.parent ?? "")));
  };
  const refilter = () => {
    svg.querySelectorAll<SVGElement>(".rmap-n").forEach((el) => {
      const off = hidden(byId.get(el.getAttribute("data-id") ?? ""));
      el.classList.toggle("off", off);
      el.setAttribute("tabindex", off || el.classList.contains("k-source") ? "-1" : "0");
    });
    svg.querySelectorAll<SVGElement>("[data-e]").forEach((el) => {
      el.classList.toggle("off", hidden(byId.get(el.getAttribute("data-a") ?? "")) || hidden(byId.get(el.getAttribute("data-b") ?? "")));
    });
  };
  const el = (tag: string, cls?: string, text?: string) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const safe = (u?: string) => (u && /^https?:\/\//i.test(u) ? u : undefined);
  const host = (u: string) => { try { return new URL(u).hostname; } catch { return ""; } };
  const link = (u: string, text: string) => { const a = el("a", "rmap-src", text) as HTMLAnchorElement; a.href = u; a.target = "_blank"; a.rel = "noopener noreferrer"; return a; };
  let panel: HTMLElement | null = null;
  const select = (id: string | null, move: boolean) => {
    sel = id;
    panel?.remove(); panel = null;
    flow.replaceChildren();
    lit(id);
    if (!id) return;
    const n = byId.get(id);
    if (!n) return;
    for (const x of D.paths[id] || []) {
      const e = svg.querySelector<SVGPathElement>(`path[data-e="${x.replace(/["\\]/g, "")}"]`);
      if (!e) continue;
      const p = e.cloneNode() as SVGPathElement;
      p.setAttribute("class", [...e.classList].filter((c) => c.startsWith("s-")).join(" "));
      p.removeAttribute("style"); p.removeAttribute("pathLength"); p.removeAttribute("data-e");
      flow.appendChild(p);
    }
    panel = el("aside", "rmap-panel");
    const x = el("button", "rmap-x", "✕"); x.setAttribute("aria-label", "Close"); x.onclick = () => select(null, false);
    const body = el("div", "rmap-pbody");
    panel.append(x, body);
    const sc = n.kind === "source" ? "src" : n.kind === "verdict" ? "verdict" : n.signal;
    if (n.kind === "verdict") {
      body.append(el("div", "rmap-kicker", "Verdict"), el("h3", "", D.title), el("p", "", D.summary));
      if (D.opinion) {
        const d = el("details", "rmap-op"); d.append(el("summary", "", "Show AI opinion"), el("div", "rmap-muted", "AI opinion: it can be wrong. You are the judge."));
        if (D.opinion.stance) d.append(el("b", "", `${D.opinion.stance}${D.opinion.confidence ? ` · confidence ${D.opinion.confidence}` : ""}`));
        d.append(el("p", "", D.opinion.text));
        if (D.opinion.risks.length) { const ul = el("ul"); D.opinion.risks.forEach((r) => ul.append(el("li", "", r))); d.append(ul); }
        body.append(d);
      }
    } else if (n.kind === "area" || n.kind === "stock") {
      const kids = D.nodes.filter((c) => c.parent === n.id && c.kind !== "source");
      body.append(el("div", `rmap-kicker s-${sc}`, `${n.raw === "mixed" ? "Mixed" : SIG[n.signal]} ${n.kind === "stock" ? "stock" : "area"} · ${kids.length} ${n.kind === "stock" ? "areas" : "facts"}`),
        el("h3", "", n.kind === "area" && n.stock ? `${n.stock} · ${n.text}` : n.text));
      const ul = el("ul", "rmap-kids");
      for (const k of kids) {
        const b = el("button", k.status === "removed" ? "removed" : ""); b.append(el("span", `rmap-dot s-${k.signal}`), document.createTextNode(k.text));
        b.onclick = () => select(k.id, true);
        const li = el("li"); li.append(b); ul.append(li);
      }
      body.append(ul);
    } else {
      body.append(el("div", `rmap-kicker s-${sc}`, n.kind === "source" ? `Source · ${n.sectionTitle}` : `${SIG[n.signal]} fact · ${n.sectionTitle}`));
      body.append(el("p", `rmap-fact${n.status === "removed" ? " removed" : ""}`, n.text));
      const u = safe(n.url);
      if (u) body.append(link(u, `↗ ${host(u)}${n.date ? ` · ${n.date}` : ""}`));
      const st = n.status ? D.status[n.status] : undefined;
      if (st && st[1]) body.append(el("div", `rmap-status ${st[0]}`, st[1]));
    }
    const area = n.section ? byId.get(n.section) : undefined;
    if (area && n.kind !== "area") { const b = el("button", "rmap-in", `In ${area.text} ›`); b.onclick = () => select(area.id, true); body.append(b); }
    const ls = D.links.filter((l) => l.from === id || l.to === id);
    if (ls.length) {
      const c = el("div", "rmap-chain"); c.append(el("div", "rmap-kicker", "Why it matters"));
      for (const l of ls) {
        const o = byId.get(l.from === id ? l.to : l.from)!;
        const b = el("button"); if (l.why) b.append(el("span", "rmap-why", l.why));
        const to = el("span", "rmap-to"); to.append(el("span", `rmap-dot s-${o.signal}`), document.createTextNode(o.label)); b.append(to);
        b.onclick = () => select(o.id, true); c.append(b);
      }
      body.append(c);
    }
    stage.append(panel);
    if (move) {
      const r = stage.getBoundingClientRect(), g = svg.querySelector(`[data-id="${id.replace(/["\\]/g, "")}"]`)?.getAttribute("transform") ?? "";
      const m = /translate\(([-\d.]+),([-\d.]+)\)/.exec(g);
      if (m) { const k = Math.max(cam.k, 1); const pw = r.width >= 760 ? 340 : 0, ph = r.width < 760 ? r.height * 0.42 : 0; cam = { k, x: (r.width - pw) / 2 - +m[1] * k, y: (r.height - ph) / 2 - +m[2] * k }; apply(); }
    }
  };
  // pointer: drag to pan, pinch, click a dot
  const ptrs = new Map<number, { x: number; y: number }>();
  let moved = 0;
  svg.addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse") ptrs.clear(); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0; });
  svg.addEventListener("pointermove", (e) => {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    if (ptrs.size === 2) {
      const [a, c] = [...ptrs.values()]; const before = Math.hypot(a.x - c.x, a.y - c.y);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const [a2, c2] = [...ptrs.values()]; const r = svg.getBoundingClientRect();
      if (before) zoom(Math.hypot(a2.x - c2.x, a2.y - c2.y) / before, (a2.x + c2.x) / 2 - r.left, (a2.y + c2.y) / 2 - r.top);
      moved += 10; return;
    }
    const dx = e.clientX - p.x, dy = e.clientY - p.y; ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved += Math.abs(dx) + Math.abs(dy);
    if (moved > 4) { if (!svg.hasPointerCapture(e.pointerId)) svg.setPointerCapture(e.pointerId); cam = { ...cam, x: cam.x + dx, y: cam.y + dy }; apply(); }
  });
  const up = (e: PointerEvent) => ptrs.delete(e.pointerId);
  svg.addEventListener("pointerup", up); svg.addEventListener("pointercancel", up);
  svg.addEventListener("wheel", (e) => { e.preventDefault(); const r = svg.getBoundingClientRect(); zoom(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0016)), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  svg.addEventListener("dblclick", (e) => { if (!(e.target as Element).closest(".rmap-n")) fit(); });
  svg.addEventListener("click", (e) => {
    if (moved > 4) return;
    const g = (e.target as Element).closest(".rmap-n");
    const id = g?.getAttribute("data-id") ?? null;
    select(id && id !== sel ? id : null, !!id && id !== sel);
  });
  svg.addEventListener("pointerover", (e) => { const g = (e.target as Element).closest(".rmap-n"); if (g) lit(g.getAttribute("data-id")); });
  svg.addEventListener("pointerout", (e) => { if ((e.target as Element).closest(".rmap-n")) lit(sel); });
  svg.addEventListener("focusin", (e) => lit((e.target as Element).getAttribute("data-id")));
  svg.addEventListener("focusout", () => lit(sel));
  root.addEventListener("keydown", (e) => {
    const t = e.target as Element;
    if (e.key === "Escape") { const back = sel; select(null, false); if (back) (svg.querySelector(`[data-id="${back.replace(/["\\]/g, "")}"]`) as SVGElement | null)?.focus(); }
    else if ((e.key === "Enter" || e.key === " ") && t.classList?.contains("rmap-n")) { e.preventDefault(); select(t.getAttribute("data-id"), true); }
    else if (e.key === "+" || e.key === "=") zoom(1.2);
    else if (e.key === "-") zoom(1 / 1.2);
    else if (e.key === "0") fit();
    else if (e.key.startsWith("Arrow") && t.tagName !== "BUTTON") {
      e.preventDefault();
      cam = { ...cam, x: cam.x + (e.key === "ArrowLeft" ? 60 : e.key === "ArrowRight" ? -60 : 0), y: cam.y + (e.key === "ArrowUp" ? 60 : e.key === "ArrowDown" ? -60 : 0) }; apply();
    }
  });
  root.querySelectorAll<HTMLButtonElement>("[data-z]").forEach((b) => b.addEventListener("click", () => { const z = b.dataset.z; if (z === "in") zoom(1.25); else if (z === "out") zoom(0.8); else fit(); }));
  root.querySelectorAll<HTMLButtonElement>(".rmap-chip").forEach((b) => b.addEventListener("click", () => {
    const f = ["bull", "bear", "neutral", "sources"].find((x) => b.classList.contains(`c-${x}`));
    if (!f) return;
    filters[f] = !filters[f]; b.classList.toggle("on", filters[f]); b.setAttribute("aria-pressed", String(filters[f])); refilter();
  }));
  // link tooltips: the "why"
  const tip = el("div", "rmap-tip"); tip.style.display = "none"; stage.append(tip);
  svg.querySelectorAll(".rmap-link").forEach((g) => {
    const l = D.links.find((x) => x.id === g.getAttribute("data-e"));
    g.addEventListener("pointermove", (e) => {
      const r = stage.getBoundingClientRect(); const pe = e as PointerEvent;
      tip.textContent = l?.why || "Related"; tip.style.display = ""; tip.style.left = `${pe.clientX - r.left}px`; tip.style.top = `${pe.clientY - r.top - 14}px`;
    });
    g.addEventListener("pointerleave", () => { tip.style.display = "none"; });
  });
  addEventListener("resize", fit);
  fit();
}
