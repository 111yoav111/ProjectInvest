// The weekly recap card: big number, a graph, and a few pictures; no paragraphs. Used by the pop-up and the studio.
import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { money, signedMoney } from "../format";
import { pct } from "../widget/model";
import { inkOf } from "../widget/draw";
import { type Look, type Recap, type WeeklyPrefs } from "./model";

const short = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const wday = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric" });

function Graph({ r, look, color }: { r: Recap; look: Look; color: string }) {
  const xs = r.points.map((p) => p.value), W = 300, H = 92;
  if (xs.length < 2) return null;
  let lo = Math.min(...xs), hi = Math.max(...xs);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const y = (v: number) => H - 6 - ((v - lo) / (hi - lo)) * (H - 12);
  if (look.chart === "bars") {
    const n = xs.length - 1, bw = W / Math.max(1, n);
    return (
      <svg className="wk-graph" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
        {xs.slice(1).map((v, i) => {
          const d = v - xs[i], all = Math.max(...xs.slice(1).map((x, k) => Math.abs(x - xs[k])), 1e-9), h = Math.max(3, (Math.abs(d) / all) * (H / 2 - 6));
          return <rect key={i} x={i * bw + bw * 0.18} width={bw * 0.64} y={d >= 0 ? H / 2 - h : H / 2} height={h} rx={4} fill={d >= 0 ? inkOf(look.ink, look.bg, look.bg2).up : inkOf(look.ink, look.bg, look.bg2).down} />;
        })}
        <line x1={0} x2={W} y1={H / 2} y2={H / 2} stroke={inkOf(look.ink).faint} />
      </svg>
    );
  }
  const pts = xs.map((v, i) => `${((i / (xs.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return (
    <svg className="wk-graph" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
      <defs><linearGradient id="wkfill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={color} stopOpacity="0.35" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <line x1={0} x2={W} y1={y(xs[0])} y2={y(xs[0])} stroke={inkOf(look.ink).faint} strokeDasharray="4 4" />
      {look.chart === "area" && <polygon points={`0,${H} ${pts} ${W},${H}`} fill="url(#wkfill)" />}
      <polyline points={pts} fill="none" stroke={color} strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function WeeklyCard({ r, p, onOpenStock }: { r: Recap; p: WeeklyPrefs; onOpenStock?: (t: string) => void }) {
  const ink = inkOf(p.look.ink, p.look.bg, p.look.bg2), tone = (v: number | null) => (v == null ? ink.muted : v >= 0 ? ink.up : ink.down);
  const bg = p.look.bg2 ? `linear-gradient(150deg, ${p.look.bg} 0%, ${p.look.bg2} 140%)` : p.look.bg;
  const part = (k: string) => {
    switch (k) {
      case "headline": return (
        <div className="wk-head" key={k}>
          <div className="wk-big" style={{ color: tone(r.pct) }}>{pct(r.pct)}</div>
          {r.change != null && <div className="wk-amt" style={{ color: ink.muted }}>{signedMoney(r.change, r.base)} · {money(r.end, r.base, true)}</div>}
        </div>);
      case "chart": return r.points.length > 1 ? <Graph key={k} r={r} look={p.look} color={tone(r.pct)} /> : null;
      case "streak": return r.days.length ? (
        <div className="wk-row" key={k}>
          <span className="wk-dots">{r.days.map((d, i) => <i key={i} style={{ background: d > 0 ? ink.up : d < 0 ? ink.down : ink.faint }} />)}</span>
          <span style={{ color: ink.muted }}>{r.days.filter((d) => d > 0).length}↑ {r.days.filter((d) => d < 0).length}↓</span>
        </div>) : null;
      case "market": {
        if (r.market == null || r.pct == null) return null;
        const m = Math.max(Math.abs(r.pct), Math.abs(r.market), 0.01);
        return (
          <div className="wk-vs" key={k}>
            {([["You", r.pct], ["S&P 500", r.market]] as const).map(([n, v]) => (
              <div key={n} className="wk-vs-row"><span style={{ color: ink.muted }}>{n}</span>
                <span className="wk-bar"><i style={{ width: `${Math.max(4, (Math.abs(v) / m) * 100)}%`, background: tone(v) }} /></span>
                <b style={{ color: tone(v) }}>{pct(v)}</b></div>))}
          </div>);
      }
      case "best": return r.best ? (
        <div className="wk-pills" key={k}>
          <button type="button" className="wk-pill" style={{ borderColor: ink.faint }} onClick={() => onOpenStock?.(r.best!.t)}><span style={{ color: ink.muted }}>Best</span> {r.best.t} <b style={{ color: tone(r.best.pct) }}>{pct(r.best.pct)}</b></button>
          {r.worst && <button type="button" className="wk-pill" style={{ borderColor: ink.faint }} onClick={() => onOpenStock?.(r.worst!.t)}><span style={{ color: ink.muted }}>Worst</span> {r.worst.t} <b style={{ color: tone(r.worst.pct) }}>{pct(r.worst.pct)}</b></button>}
        </div>) : null;
      case "ahead": return r.ahead.length ? (
        <div className="wk-pills" key={k}>
          {r.ahead.map((a) => <button type="button" key={a.t} className="wk-pill" style={{ borderColor: ink.faint }} onClick={() => onOpenStock?.(a.t)}><span style={{ color: ink.muted }}>Earnings</span> {a.t} <span style={{ color: ink.muted }}>{wday(a.date)}</span></button>)}
        </div>) : null;
      case "alerts": return r.alerts.n ? (
        <div className="wk-row wk-alert" key={k}><span>{r.alerts.n} {r.alerts.n === 1 ? "alert" : "alerts"}</span>{r.alerts.top && <span className="wk-clip" style={{ color: ink.muted }}>{r.alerts.top}</span>}</div>) : null;
      default: return null;
    }
  };
  return (
    <div className="wk-card" style={{ background: bg, color: ink.text }}>
      <div className="wk-top"><span style={{ color: ink.muted }}>{short(r.from)} – {short(r.to)}</span></div>
      {p.sections.filter((s) => s.on).map((s) => part(s.k))}
    </div>
  );
}

/** The pop-up: the card rising over a dimmed app; tap anywhere outside, or ✓, to close. */
export function WeeklyPopup({ r, p, onClose, onEdit, onOpenStock }: { r: Recap; p: WeeklyPrefs; onClose: () => void; onEdit?: () => void; onOpenStock?: (t: string) => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  // ✓ takes focus on open; on close focus goes back where it was (e.g. Preview), not to the page start.
  const [back] = useState(() => document.activeElement);
  useEffect(() => () => { if (back instanceof HTMLElement && back.isConnected) back.focus(); }, [back]);
  return createPortal(
    <div className="overlay wk-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="wk-pop" role="dialog" aria-modal="true" aria-label="Your week">
        <WeeklyCard r={r} p={p} onOpenStock={(t) => { onClose(); onOpenStock?.(t); }} />
        <div className="wk-actions">
          {onEdit && <button type="button" className="btn ghost" onClick={() => { onClose(); onEdit(); }} aria-label="Customize">✎</button>}
          <button type="button" className="btn primary" onClick={onClose} aria-label="Close" autoFocus>✓</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
