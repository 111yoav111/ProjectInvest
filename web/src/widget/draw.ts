// Draws the widget on a canvas: the editor's live preview. Android draws the home-screen widget with the same steps
// (WidgetDraw.java): change both together.
import { seriesColor } from "../format";
import { layout, marketName, money, pct, priceText, type Block, type Placed, type WidgetConfig, type WidgetData } from "./model";

type Ink = { text: string; muted: string; up: string; down: string; faint: string };
/** Relative brightness of a color (0 black .. 1 white). */
export function lum(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}
/** Text colors; light text on a bright, colorful background gets pale green and red, which stay readable there. */
export const inkOf = (ink: "light" | "dark", bg?: string, bg2?: string | null): Ink => ink === "dark"
  ? { text: "#15151a", muted: "rgba(21,21,26,0.58)", up: "#0a8a2a", down: "#d03b3b", faint: "rgba(21,21,26,0.14)" }
  : { text: "#f4f4f2", muted: "rgba(244,244,242,0.62)", faint: "rgba(244,244,242,0.16)",
      ...(bg && Math.max(lum(bg), bg2 ? lum(bg2) : 0) > 0.3 ? { up: "#c4ffd6", down: "#ffd1d1" } : { up: "#2bd46a", down: "#ff6b6b" }) };

const font = (size: number, bold: boolean) => `${bold ? "700" : "400"} ${size.toFixed(1)}px system-ui, sans-serif`;
/** The first of the texts that fits `max` px at `size` (shrinking to 75% if none does), ellipsized as a last resort. */
function fit(g: CanvasRenderingContext2D, texts: string[], max: number, size: number, bold: boolean): { t: string; size: number } {
  for (const t of texts) { g.font = font(size, bold); if (g.measureText(t).width <= max) return { t, size }; }
  const last = texts[texts.length - 1];
  for (let s = size * 0.92; s >= size * 0.75; s *= 0.92) { g.font = font(s, bold); if (g.measureText(last).width <= max) return { t: last, size: s }; }
  const s = size * 0.75;
  g.font = font(s, bold);
  let t = last;
  while (t.length > 1 && g.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return { t: `${t}…`, size: s };
}
function text(g: CanvasRenderingContext2D, texts: string[], x: number, y: number, max: number, size: number, bold: boolean, color: string, right = false) {
  const f = fit(g, texts, max, size, bold);
  g.font = font(f.size, bold); g.fillStyle = color; g.textAlign = right ? "right" : "left"; g.textBaseline = "alphabetic";
  g.fillText(f.t, x, y);
  return g.measureText(f.t).width;
}
function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const k = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath(); g.moveTo(x + k, y); g.arcTo(x + w, y, x + w, y + h, k); g.arcTo(x + w, y + h, x, y + h, k);
  g.arcTo(x, y + h, x, y, k); g.arcTo(x, y, x + w, y, k); g.closePath();
}
function withAlpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function spark(g: CanvasRenderingContext2D, xs: number[], x: number, y: number, w: number, h: number, color: string, s: number, fill: boolean, faint: string) {
  if (xs.length < 2) { g.strokeStyle = faint; g.lineWidth = 2 * s; g.beginPath(); g.moveTo(x, y + h / 2); g.lineTo(x + w, y + h / 2); g.stroke(); return; }
  let lo = Math.min(...xs), hi = Math.max(...xs);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const px = (i: number) => x + (i / (xs.length - 1)) * w, py = (v: number) => y + h - ((v - lo) / (hi - lo)) * h;
  // yesterday's close, dashed
  g.strokeStyle = faint; g.lineWidth = 1 * s; g.setLineDash([3 * s, 3 * s]);
  g.beginPath(); g.moveTo(x, py(xs[0])); g.lineTo(x + w, py(xs[0])); g.stroke(); g.setLineDash([]);
  g.beginPath(); xs.forEach((v, i) => (i ? g.lineTo(px(i), py(v)) : g.moveTo(px(i), py(v))));
  if (fill) {
    g.save(); g.lineTo(x + w, y + h); g.lineTo(x, y + h); g.closePath();
    const gr = g.createLinearGradient(0, y, 0, y + h); gr.addColorStop(0, withAlpha(color, 0.32)); gr.addColorStop(1, withAlpha(color, 0));
    g.fillStyle = gr; g.fill(); g.restore();
    g.beginPath(); xs.forEach((v, i) => (i ? g.lineTo(px(i), py(v)) : g.moveTo(px(i), py(v))));
  }
  g.strokeStyle = color; g.lineWidth = 2 * s; g.lineJoin = "round"; g.lineCap = "round"; g.stroke();
}
export const STALE_MS = 2 * 3600_000;
const signColor = (ink: Ink, v: number | null | undefined) => (v == null ? ink.muted : v >= 0 ? ink.up : ink.down);
export function clock(at: number, now = Date.now()): string {
  const d = new Date(at), n = new Date(now);
  if (d.toDateString() !== n.toDateString()) return `${d.getDate()} ${d.toLocaleDateString(undefined, { month: "short" })}`;
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function block(g: CanvasRenderingContext2D, b: Block, r: Placed, u: number, s: number, c: WidgetConfig, d: WidgetData | null, ink: Ink) {
  const { x, y, w, h } = r, cur = d?.base ?? "USD";
  switch (b.kind) {
    case "value": {
      // numbers older than 2 hours say when they are from
      const old = d && Date.now() - d.at > STALE_MS ? ` · ${clock(d.at)}` : "";
      text(g, [`Portfolio${old}`, "Portfolio"], x, y + 0.55 * u, w, 0.48 * u, false, ink.muted);
      const v = !d ? ["—"] : c.hide ? ["••••••"] : [money(d.value, cur), money(d.value, cur, true)];
      text(g, v, x, y + 1.85 * u, w, 1.15 * u, true, ink.text);
      break;
    }
    case "day": case "gain": {
      const amt = b.kind === "day" ? d?.day : d?.gain, p = b.kind === "day" ? d?.dayPct : d?.gainPct;
      text(g, [b.kind === "day" ? "Today" : "All time"], x, y + 0.45 * u, w, 0.46 * u, false, ink.muted);
      const t = amt == null ? ["—"] : c.hide ? [pct(p ?? null)]
        : [`${money(amt, cur, false, true)}  ${pct(p ?? null)}`, `${money(amt, cur, true, true)}  ${pct(p ?? null)}`, pct(p ?? null)];
      text(g, t, x, y + 1.05 * u, w, 0.6 * u, true, signColor(ink, amt));
      break;
    }
    case "line": {
      const xs = d?.line ?? [];
      spark(g, xs, x, y + 0.1 * u, w, h - 0.2 * u, xs.length > 1 && xs[xs.length - 1] < xs[0] ? ink.down : ink.up, s, true, ink.faint);
      break;
    }
    case "movers": {
      const rows = (d?.weights ?? []).map((x) => ({ t: x.t, q: d!.quotes[x.t] })).filter((x) => x.q && x.q.pct != null)
        .sort((a, z) => Math.abs(z.q.pct!) - Math.abs(a.q.pct!) || (a.t < z.t ? -1 : 1)).slice(0, b.n ?? 3);
      if (!rows.length) { text(g, ["No moves yet"], x, y + 0.65 * u, w, 0.48 * u, false, ink.muted); break; }
      rows.forEach((m, k) => {
        const by = y + k * 0.95 * u + 0.66 * u, col = signColor(ink, m.q.pct);
        g.font = font(0.52 * u, true);
        const pw = g.measureText(pct(m.q.pct)).width + 0.5 * u;
        g.fillStyle = withAlpha(col.startsWith("#") ? col : "#888888", 0.18);
        roundRect(g, x + w - pw, by - 0.52 * u, pw, 0.72 * u, 0.36 * u); g.fill();
        text(g, [pct(m.q.pct)], x + w - 0.25 * u, by, pw, 0.52 * u, true, col, true);
        text(g, [m.t], x, by, w - pw - 0.3 * u, 0.54 * u, true, ink.text);
      });
      break;
    }
    case "stock": {
      const t = b.ticker ?? "", q = d?.quotes[t];
      const pw = text(g, [q ? pct(q.pct) : "—"], x + w, y + 0.6 * u, w * 0.5, 0.54 * u, true, signColor(ink, q?.pct), true);
      text(g, [t], x, y + 0.6 * u, w - pw - 0.3 * u, 0.56 * u, true, ink.text);
      text(g, [q ? priceText(q.p) : ""], x, y + 1.35 * u, w * 0.5, 0.48 * u, false, ink.muted);
      if (q && w > 110 * s) spark(g, q.line, x + w * 0.48, y + 0.85 * u, w * 0.52, 0.6 * u, signColor(ink, q.pct), s, false, ink.faint);
      break;
    }
    case "markets": {
      const ms = (b.symbols ?? []).slice(0, 3), cw = ms.length ? w / ms.length : w;
      ms.forEach((m, k) => {
        const q = d?.quotes[m], cx = x + k * cw;
        text(g, [marketName(m)], cx, y + 0.55 * u, cw - 0.2 * u, 0.44 * u, false, ink.muted);
        text(g, [q ? pct(q.pct) : "—"], cx, y + 1.25 * u, cw - 0.2 * u, 0.56 * u, true, signColor(ink, q?.pct));
      });
      break;
    }
    case "pie": {
      const ws = d?.weights ?? [], dia = Math.min(h, w * 0.45), cx = x + dia / 2, cy = y + h / 2, th = dia * 0.22;
      g.lineWidth = th; g.lineCap = "butt";
      if (!ws.length) { g.strokeStyle = ink.faint; g.beginPath(); g.arc(cx, cy, dia / 2 - th / 2, 0, Math.PI * 2); g.stroke(); }
      let a = -Math.PI / 2;
      ws.forEach((x, i) => {
        const e = a + (x.w / 100) * Math.PI * 2;
        g.strokeStyle = seriesColor(i); g.beginPath(); g.arc(cx, cy, dia / 2 - th / 2, a, e); g.stroke(); a = e;
      });
      const lx = x + dia + 0.5 * u, lw = w - dia - 0.5 * u, top = ws.slice(0, 4), rh = 0.7 * u;
      const y0 = cy - (top.length * rh) / 2 + 0.5 * u;
      top.forEach((x, i) => {
        const ly = y0 + i * rh;
        g.fillStyle = seriesColor(i); g.beginPath(); g.arc(lx + 0.15 * u, ly - 0.15 * u, 0.15 * u, 0, Math.PI * 2); g.fill();
        const pw = text(g, [`${Math.round(x.w)}%`], lx + lw, ly, lw * 0.4, 0.44 * u, false, ink.muted, true);
        text(g, [x.t], lx + 0.45 * u, ly, lw - pw - 0.6 * u, 0.46 * u, true, ink.text);
      });
      break;
    }
    case "label":
      text(g, [b.text || "My portfolio"], x, y + 0.82 * u, w, 0.62 * u, true, ink.text);
      break;
    case "time":
      text(g, [d ? `↻ ${clock(d.at)}` : "↻ —"], x, y + 0.55 * u, w, 0.44 * u, false, ink.muted);
      break;
  }
}

/** The whole widget: background, then each block that fits. Returns the layout (the editor shows what was left out). */
export function drawWidget(g: CanvasRenderingContext2D, c: WidgetConfig, d: WidgetData | null, w: number, h: number, s: number, selected?: string | null) {
  const t = c.theme, ink = inkOf(t.ink, t.bg, t.bg2);
  g.clearRect(0, 0, w, h);
  g.save();
  roundRect(g, 0, 0, w, h, t.radius * s); g.clip();
  g.globalAlpha = t.alpha;
  if (t.bg2) { const gr = g.createLinearGradient(0, 0, w, h); gr.addColorStop(0, t.bg); gr.addColorStop(1, t.bg2); g.fillStyle = gr; }
  else g.fillStyle = t.bg;
  g.fillRect(0, 0, w, h);
  if (t.glow) {
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, Math.max(w, h) * 0.9);
    gr.addColorStop(0, withAlpha(t.glow, 0.42)); gr.addColorStop(1, withAlpha(t.glow, 0));
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
  }
  g.globalAlpha = 1;
  const L = layout(c, w, h, s);
  for (const it of L.items) {
    const b = c.blocks[it.i];
    g.save(); g.beginPath(); g.rect(it.x - 2 * s, it.y - 2 * s, it.w + 4 * s, it.h + 4 * s); g.clip();
    block(g, b, it, L.u, s, c, d, ink);
    g.restore();
    if (selected && b.id === selected) {   // the editor's selection ring (never on the real widget)
      g.strokeStyle = "rgba(255,255,255,0.85)"; g.lineWidth = 1.5 * s; g.setLineDash([4 * s, 3 * s]);
      roundRect(g, it.x - 4 * s, it.y - 3 * s, it.w + 8 * s, it.h + 6 * s, 8 * s); g.stroke(); g.setLineDash([]);
    }
  }
  g.restore();
  return L;
}
