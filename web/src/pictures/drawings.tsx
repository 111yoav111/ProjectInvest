// The ten drawings. Each gets its picture, the width it has in px, what is selected, and `pick` to explain a part.
// Color follows the app: a stock keeps its series color, green/red only ever mean up/down, text stays in text colors.
import type { KeyboardEvent, ReactNode } from "react";
import { CASH, SERIES, price as fmtPrice, seriesColor } from "../format";
import { extLink, safeUrl } from "../safe";
import { dollars, placeLabels, signed, slope, steps, streams, tilt, type Kind, type Scene } from "./scene";

type Of<K extends Kind> = Extract<Scene, { kind: K }>;
type P<K extends Kind> = { s: Of<K>; w: number; sel: string | null; pick: (id: string, text: string) => void };

/** What makes a part touchable: mouse, finger and keyboard. */
const touch = (id: string, text: string, p: { sel: string | null; pick: (id: string, text: string) => void }) => ({
  tabIndex: 0, role: "button", "aria-label": text, className: `pic-hit${p.sel === id ? " sel" : ""}`,
  onClick: () => p.pick(id, text), onMouseEnter: () => p.pick(id, text), onFocus: () => p.pick(id, text),
  onKeyDown: (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); p.pick(id, text); } },
});
const textW = (t: string, px = 12) => t.length * px * 0.56 + 6;
const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const updown = (v: number) => (v > 0 ? "var(--up)" : v < 0 ? "var(--down)" : "var(--muted)");

/** A glowing ball, like the map's sun. */
function Orb({ x, y, r, c, children }: { x: number; y: number; r: number; c: string; children?: ReactNode }) {
  return (
    <g style={{ color: c }}>
      <circle cx={x} cy={y} r={r * 1.9} fill="currentColor" className="pic-halo" />
      <circle cx={x} cy={y} r={r} fill="currentColor" stroke="var(--page)" strokeWidth={2} />
      <circle cx={x - r * 0.3} cy={y - r * 0.35} r={r * 0.38} fill="#fff" opacity={0.28} />
      {children}
    </g>
  );
}

function Race({ s, sel, pick }: P<"race">) {
  const top = Math.max(...s.stocks.map((x) => x.wins)), lead = s.stocks.filter((x) => x.wins === top).length === 1;
  return (
    <div className="race">
      <div className="race-top">
        {s.stocks.map((x, i) => (
          <div key={x.t} className={`race-star${lead && x.wins === top ? " lead" : ""}`} style={{ color: SERIES[i] }}>
            <span className="race-orb" style={{ width: 34 + x.wins * 8, height: 34 + x.wins * 8 }}>{x.wins}</span>
            <b>{x.t}</b><small>{x.wins === 1 ? "round won" : "rounds won"}</small>
          </div>
        ))}
      </div>
      {s.rounds.map((r) => {
        const t = touch(r.key, `${r.say} ${r.how}`, { sel, pick });
        return (
          <div key={r.key} {...t} className={`race-lane ${t.className}`}>
            <div className="race-q">{r.q}{r.win == null && <span className="race-tie">too close to call</span>}</div>
            {s.stocks.map((x, i) => (
              <div key={x.t} className={`race-row${r.win === i ? " win" : ""}`} style={{ color: SERIES[i] }}>
                <span className="race-t">{x.t}</span>
                <span className="race-track">
                  {r.pos[i] != null && <span className="race-run" style={{ width: `${2 + (r.pos[i] as number) * 98}%` }}><i /></span>}
                </span>
                <span className="race-v">{r.vals[i] ?? "no data"}{r.win === i && <span className="race-w" aria-label="wins this round"> ★</span>}</span>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function Hill({ s, w, sel, pick }: P<"hill">) {
  const all = [s.price, ...s.marks.map((m) => m.p)], lo = Math.min(...all), hi = Math.max(...all);
  const L = 26, R = w - 26, at = (p: number) => L + ((p - lo) / (hi - lo || 1)) * (R - L);
  const now = { k: "now", label: "Now", p: s.price, say: `The price now: ${fmtPrice(s.price, s.currency)}${s.last_trade ? ` (last trade ${s.last_trade})` : ""}.` };
  const pts = [...s.marks, now], xs = pts.map((m) => at(m.p));
  const lab = pts.map((m) => fmtPrice(m.p, s.currency));
  const pos = placeLabels(xs, pts.map((m, i) => Math.max(textW(m.label), textW(lab[i], 13))), w);
  const rows = Math.max(...pos.map((p) => p.row)) + 1, sky = rows * 38 + 34, H = 190, base = sky + H;
  const y = (x: number) => base - slope((x - L) / (R - L)) * (H - 24);
  const path = Array.from({ length: 41 }, (_, i) => { const x = L + ((R - L) * i) / 40; return `${x},${y(x)}`; });
  const color = (k: string) => (k === "now" ? "var(--accent)" : k === "paid" ? "var(--warn)" : k === "target" ? "#9085e9" : "var(--text-2)");
  return (
    <svg width={w} height={base + 22} role="group" aria-label={s.answer}>
      <defs><linearGradient id="pic-hill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--accent)" stopOpacity=".5" /><stop offset="1" stopColor="var(--accent)" stopOpacity=".04" /></linearGradient></defs>
      <polygon points={`0,${base} 0,${y(L)} ${path.join(" ")} ${w},${y(R)} ${w},${base}`} fill="url(#pic-hill)" />
      <polyline points={`0,${y(L)} ${path.join(" ")} ${w},${y(R)}`} fill="none" stroke="var(--accent)" strokeWidth={2} />
      {pts.map((m, i) => <line key={m.k} x1={xs[i]} x2={xs[i]} y1={36 + (rows - 1 - pos[i].row) * 38} y2={y(xs[i])} stroke={color(m.k)}
        strokeWidth={m.k === "now" ? 2 : 1} strokeDasharray={m.k === "now" ? undefined : "3 4"} />)}
      {pts.map((m, i) => {
        const top = 14 + (rows - 1 - pos[i].row) * 38, g = touch(m.k, m.say, { sel, pick });
        return (
          <g key={m.k} {...g}>
            <rect x={pos[i].x - 40} y={top - 12} width={80} height={34} fill="transparent" />
            <text x={pos[i].x} y={top} textAnchor="middle" className="pic-t pic-over">{m.label}</text>
            <text x={pos[i].x} y={top + 16} textAnchor="middle" className="pic-n pic-over">{lab[i]}</text>
            {m.k === "now" ? <Orb x={xs[i]} y={y(xs[i]) - 9} r={10} c="var(--accent)" /> : <circle cx={xs[i]} cy={y(xs[i])} r={5} fill={color(m.k)} stroke="var(--page)" strokeWidth={2} />}
          </g>
        );
      })}
      <text x={6} y={base + 16} className="pic-m">cheaper</text><text x={w - 6} y={base + 16} textAnchor="end" className="pic-m">more expensive</text>
    </svg>
  );
}

function Push({ s, w, sel, pick }: P<"push">) {
  const st = steps(s.parts), ends = [0, s.total, ...st.flatMap((x) => [x.from, x.to])];
  const lo = Math.min(...ends), hi = Math.max(...ends), T = 34, H = 200, y = (v: number) => T + ((hi - v) / (hi - lo || 1)) * H;
  const n = s.parts.length + 1, col = w / n, bw = Math.min(56, col * 0.5);
  return (
    <>
      <svg width={w} height={T + H + 78} role="group" aria-label={s.answer}>
        <line x1={0} x2={w} y1={y(0)} y2={y(0)} stroke="var(--axis)" strokeDasharray="4 4" />{Math.abs(y(s.total) - y(0)) > 40 && <text x={w - 4} y={y(0) - 6} textAnchor="end" className="pic-m">where it started</text>}
        {s.parts.map((p, i) => {
          const x = col * (i + 0.5), a = y(st[i].from), b = y(st[i].to), d = b > a ? 1 : -1, len = Math.abs(b - a), tip = Math.min(14, len);
          return (
            <g key={p.k} {...touch(p.k, p.say, { sel, pick })}>
              <rect x={col * i} y={0} width={col} height={T + H + 78} fill="transparent" />
              <line x1={x} x2={x + col} y1={b} y2={b} stroke="var(--axis)" />
              {len > 0.5 ? <path fill={updown(p.v)} d={`M${x - bw / 2},${a} H${x + bw / 2} V${b - d * tip} L${x},${b} L${x - bw / 2},${b - d * tip} Z`} /> : <line x1={x - bw / 2} x2={x + bw / 2} y1={b} y2={b} stroke="var(--muted)" strokeWidth={3} />}
              <text x={x} y={Math.min(a, b) - 8} textAnchor="middle" className="pic-n">{signed(p.v)}</text>
              <Words x={x} y={T + H + 40} w={col - 6} t={p.label} />
            </g>
          );
        })}
        <g {...touch("total", `${s.ticker} ended at ${signed(s.total)}.${s.usual != null ? ` A normal day moves it about ${s.usual}%.` : ""}${s.as_big ? ` It moved at least this much on ${s.as_big} before.` : ""}`, { sel, pick })}>
          <rect x={col * (n - 1)} y={0} width={col} height={T + H + 78} fill="transparent" />
          <Orb x={col * (n - 0.5)} y={y(s.total)} r={16} c={updown(s.total)} />
          <text x={col * (n - 0.5)} y={y(s.total) - 24 < 12 ? y(s.total) + 38 : y(s.total) - 24} textAnchor="middle" className="pic-n">{signed(s.total)}</text>
          <Words x={col * (n - 0.5)} y={T + H + 40} w={col - 6} t={`${s.ticker} in total`} />
        </g>
      </svg>
      {s.events.length > 0 && <ol className="pic-events" aria-label="In the same hours">
        {s.events.map((e, i) => <li key={i}><time>{e.time.slice(5)} UTC</time> {safeUrl(e.url) ? <a {...extLink(e.url!)}>{e.text} ↗</a> : e.text}</li>)}
      </ol>}
    </>
  );
}

/** Short text under a mark, on up to three centred lines. */
function Words({ x, y, w, t }: { x: number; y: number; w: number; t: string }) {
  const lines: string[] = [];
  for (const word of t.split(" ")) {
    const l = lines[lines.length - 1];
    if (l != null && textW(`${l} ${word}`) <= w) lines[lines.length - 1] = `${l} ${word}`; else lines.push(word);
  }
  return <text x={x} y={y} textAnchor="middle" className="pic-t">{lines.slice(0, 3).map((l, i) => <tspan key={i} x={x} dy={i ? 14 : 0}>{l}</tspan>)}</text>;
}

const FLOW: Record<string, string> = { sales: "var(--accent)", make: SERIES[3], run: SERIES[6], tax: "#898781", keep: "var(--up)", hole: "var(--down)" };
function Money({ s, w, sel, pick }: P<"money">) {
  const { ins, outs, total } = streams(s), gap = 26, H = 210, k = H / total, T = 24, bar = 12;
  const side = Math.min(150, w * 0.34), X0 = Math.min(110, w * 0.26), X1 = w - side;
  const hOf = (v: number) => Math.max(2, v * k);
  let yi = T, yo = T;
  const A = ins.map((p) => { const y = yi; yi += hOf(p.v) + gap; return { p, y, h: hOf(p.v) }; });
  const B = outs.map((p) => { const y = yo; yo += hOf(p.v) + gap; return { p, y, h: hOf(p.v) }; });
  // every way out is fed from the ways in, in order
  const links: { a: number; b: number; y0: number; y1: number; h: number }[] = [];
  let i = 0, usedA = 0;
  B.forEach((o, b) => { let used = 0; while (used < o.p.v - 1e-6 && i < A.length) { const take = Math.min(o.p.v - used, A[i].p.v - usedA); if (take > 0) links.push({ a: i, b, y0: A[i].y + usedA * k, y1: o.y + used * k, h: Math.max(1.5, take * k) }); used += take; usedA += take; if (usedA >= A[i].p.v - 1e-6) { i++; usedA = 0; } } });
  const mid = (X0 + bar + X1) / 2, tall = Math.max(yi, yo);
  const c = (p: { k: string; label: string }) => (p.label === "Other income" ? SERIES[2] : FLOW[p.k] ?? "var(--muted)");
  return (
    <>
      <svg width={w} height={tall} role="group" aria-label={s.answer}>
        {links.map((l, j) => <path key={j} className={`pic-flow${sel === outs[l.b].k ? " sel" : ""}`} fill={c(outs[l.b])}
          d={`M${X0 + bar},${l.y0} C${mid},${l.y0} ${mid},${l.y1} ${X1},${l.y1} V${l.y1 + l.h} C${mid},${l.y1 + l.h} ${mid},${l.y0 + l.h} ${X0 + bar},${l.y0 + l.h} Z`} />)}
        {A.map(({ p, y, h }) => <g key={p.k} {...touch(`in-${p.k}`, p.say, { sel, pick })}><rect x={0} y={y - 6} width={X0} height={h + 12} fill="transparent" /><rect x={X0} y={y} width={bar} height={h} rx={4} fill={c(p)} />
          <text x={X0 - 8} y={y + h / 2 - 2} textAnchor="end" className="pic-n">{dollars(p.v)}</text><text x={X0 - 8} y={y + h / 2 + 13} textAnchor="end" className="pic-t">{cut(p.k === "sales" ? "of sales" : p.k === "hole" ? "not its own" : "other income", 14)}</text></g>)}
        {B.map(({ p, y, h }) => <g key={p.k} {...touch(p.k, p.say, { sel, pick })}><rect x={X1} y={y - 12} width={side} height={h + 24} fill="transparent" /><rect x={X1} y={y} width={bar} height={h} rx={4} fill={c(p)} />
          <text x={X1 + bar + 8} y={y + h / 2 - 1} className="pic-n">{dollars(p.v)}</text><text x={X1 + bar + 8} y={y + h / 2 + 13} className="pic-t">{cut(p.label, Math.floor((side - bar - 8) / 6.4))}</text></g>)}
      </svg>
      {s.marks.length > 0 && (
        <div className="pic-marks"><span className="pic-t">Profit per share against what analysts expected</span>
          <div>{s.marks.map((m) => { const ok = m.actual > m.est, same = m.actual === m.est; return (
            <span key={m.q} className={`pic-mark ${same ? "" : ok ? "ok" : "bad"}`}><b>{same ? "=" : ok ? "✓" : "✕"}</b> {m.actual.toFixed(2)} <small>expected {m.est.toFixed(2)} · {m.q}</small></span>); })}
            {s.next && <span className="pic-mark"><small>next report</small> {s.next}</span>}</div>
          {s.marks_say && <p className="muted small">{s.marks_say}</p>}
        </div>
      )}
    </>
  );
}

function Deals({ s, w, sel, pick }: P<"deals">) {
  const H = 330, L = 30, R = w - 34, T = 56, B = H - 34;
  const mx = Math.max(10, ...s.dots.map((d) => d.off)) * 1.08, qlo = Math.min(0, ...s.dots.map((d) => d.q));
  const qmin = Math.min(...s.dots.map((d) => d.q)), floor = Math.max(qlo, Math.floor(qmin - 0.6));
  const x = (v: number) => L + (v / mx) * (R - L), y = (q: number) => B - ((q - floor) / (s.q_max - floor || 1)) * (B - T);
  const big = Math.max(1, ...s.dots.map((d) => d.size ?? 0)), r = (d: { size?: number | null }) => 6 + 14 * Math.sqrt((d.size ?? 0) / big);
  const taken: [number, number, number, number][] = s.dots.map((d) => [x(d.off) - r(d), y(d.q) - r(d), x(d.off) + r(d), y(d.q) + r(d)]);
  const names = s.dots.map((d, i) => {                    // a name shows where it fits; the others show when touched
    const tw = textW(d.t, 12), cx = Math.min(w - tw / 2, Math.max(tw / 2, x(d.off)));
    for (const ty of [y(d.q) - r(d) - 6, y(d.q) + r(d) + 14]) {
      const b: [number, number, number, number] = [cx - tw / 2, ty - 11, cx + tw / 2, ty + 3];
      if (ty > 12 && ty < B + 4 && !taken.some((o, j) => j !== i && b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) { taken.push(b); return { cx, ty, show: true }; }
    }
    return { cx, ty: Math.max(12, y(d.q) - r(d) - 6), show: false };
  });
  return (
    <svg width={w} height={H} role="group" aria-label={s.answer}>
      <defs><radialGradient id="pic-gold" cx="1" cy="0" r=".9"><stop offset="0" stopColor="var(--warn)" stopOpacity=".28" /><stop offset="1" stopColor="var(--warn)" stopOpacity="0" /></radialGradient></defs>
      <rect x={L} y={0} width={w - L} height={B} fill="url(#pic-gold)" />
      <line x1={L} x2={w} y1={B} y2={B} stroke="var(--axis)" /><line x1={L} x2={L} y1={0} y2={B} stroke="var(--axis)" />
      <text x={w - 8} y={14} textAnchor="end" className="pic-t">★ healthy and well below its high</text>
      <text x={L} y={H - 12} className="pic-m">at its high</text><text x={w - 4} y={H - 12} textAnchor="end" className="pic-m">{Math.round(mx)}% below its high</text>
      <text transform={`translate(14 ${B}) rotate(-90)`} className="pic-m">few checks passed</text><text transform="translate(14 6) rotate(-90)" textAnchor="end" className="pic-m">many</text>
      {s.dots.map((d, i) => (
        <g key={d.t} {...touch(d.t, d.say, { sel, pick })}>
          <circle cx={x(d.off)} cy={y(d.q)} r={Math.max(14, r(d))} fill="transparent" />
          <Orb x={x(d.off)} y={y(d.q)} r={r(d)} c={i < 3 ? "var(--warn)" : "var(--accent)"} />
          {(names[i].show || sel === d.t) && <text x={names[i].cx} y={names[i].ty} textAnchor="middle" className="pic-n pic-over">{d.t}</text>}
        </g>
      ))}
    </svg>
  );
}

function Tug({ s, sel, pick }: P<"tug" | "market">) {
  const rows = [...s.up, ...[...s.down].reverse()].sort((a, b) => b.v - a.v), max = Math.max(...rows.map((r) => Math.abs(r.v)), 0.01);
  return (
    <div className="tug">
      {s.total != null && <div className="tug-total" style={{ color: updown(s.total) }}><span>{signed(s.total)}</span><small>{s.kind === "tug" ? "your day" : "S&P 500"}</small></div>}
      <div className="tug-ends"><span>◀ pulling down</span><span>pulling up ▶</span></div>
      {rows.map((r) => {
        const t = touch(r.t, r.say, { sel, pick }), len = (Math.abs(r.v) / max) * 50;
        return (
          <div key={r.t} {...t} className={`tug-row ${r.v < 0 ? "neg" : "pos"} ${t.className}`} style={{ color: updown(r.v) }}>
            <span className="tug-name">{r.t}</span>
            <span className="tug-rope"><i style={{ width: `${len}%`, [r.v < 0 ? "right" : "left"]: "50%" }} /></span>
            <span className="tug-v">{signed(r.v, s.unit)}</span>
          </div>
        );
      })}
      {s.kind === "tug" && <p className="pic-m tug-unit">for every $100 you have invested</p>}
      {s.flat.length > 0 && <p className="pic-m tug-unit">not moving: {s.flat.join(", ")}</p>}
    </div>
  );
}

function Hundred({ s, sel, pick }: P<"hundred">) {
  let k = 0;
  const color = s.rows.map((r) => (r.t === "Cash" ? CASH : seriesColor(k++)));
  const coins = s.rows.flatMap((r, i) => Array.from({ length: r.coins }, () => i));
  return (
    <div className="coins">
      <div className="coins-grid" role="img" aria-label={s.answer}>
        {coins.map((i, n) => <span key={n} className={`coin${sel === s.rows[i].t ? " sel" : sel && s.rows.some((r) => r.t === sel) ? " dim" : ""}`}
          style={{ background: color[i], animationDelay: `${n * 6}ms` }} onMouseEnter={() => pick(s.rows[i].t, s.rows[i].say)} onClick={() => pick(s.rows[i].t, s.rows[i].say)} />)}
      </div>
      <div className="coins-list">
        {s.rows.map((r, i) => { const t = touch(r.t, r.say, { sel, pick }); return (
          <div key={r.t} {...t} className={`coins-row ${t.className}`}><i style={{ background: color[i] }} /><b>{r.t}</b><span>{r.w}%</span></div>); })}
        <div className="coins-sec">{s.sectors.map((x) => <span key={x.name}>{x.name} <b>{x.w}%</b></span>)}</div>
        {s.drop && <p className="muted small">{s.drop}</p>}
      </div>
    </div>
  );
}

function Insiders({ s, w, sel, pick }: P<"insiders">) {
  const a = (tilt(s.buy.value, s.sell.value) * 13 * Math.PI) / 180, cx = w / 2, cy = 62, arm = Math.min(190, w / 2 - 74), H = 250;
  const big = Math.max(s.buy.value, s.sell.value, 1), r = (v: number) => (v > 0 ? 9 + 27 * Math.sqrt(v / big) : 0);
  // bought on the left: more buying pulls the left side down
  const L = { x: cx - arm * Math.cos(a), y: cy + arm * Math.sin(a) }, R = { x: cx + arm * Math.cos(a), y: cy - arm * Math.sin(a) };
  const pan = (p: { x: number; y: number }, side: typeof s.buy, id: string, word: string, c: string) => (
    <g {...touch(id, side.say, { sel, pick })}>
      <rect x={p.x - 70} y={p.y} width={140} height={150} fill="transparent" />
      <path d={`M${p.x},${p.y} L${p.x - 48},${p.y + 82} M${p.x},${p.y} L${p.x + 48},${p.y + 82}`} stroke="var(--muted)" fill="none" />
      {side.value > 0 && <Orb x={p.x} y={p.y + 82 - r(side.value)} r={r(side.value)} c={c} />}
      <path d={`M${p.x - 54},${p.y + 82} Q${p.x},${p.y + 108} ${p.x + 54},${p.y + 82} Z`} fill="var(--surface-3)" stroke="var(--muted)" />
      <text x={p.x} y={p.y + 122} textAnchor="middle" className="pic-n">{side.n ? side.shown : "nothing"}</text>
      <text x={p.x} y={p.y + 138} textAnchor="middle" className="pic-t">{word}{side.n ? ` · ${side.people} ${side.people === 1 ? "person" : "people"}` : ""}</text>
    </g>
  );
  return (
    <>
      <svg width={w} height={H} role="group" aria-label={s.answer}>
        <path d={`M${cx},${cy} V${H - 14} M${cx - 46},${H - 14} H${cx + 46}`} stroke="var(--muted)" strokeWidth={4} strokeLinecap="round" />
        <line x1={L.x} y1={L.y} x2={R.x} y2={R.y} stroke="var(--text-2)" strokeWidth={4} strokeLinecap="round" />
        <circle cx={cx} cy={cy} r={8} fill="var(--accent)" stroke="var(--page)" strokeWidth={2} />
        {pan(L, s.buy, "buy", "bought", "var(--up)")}{pan(R, s.sell, "sell", "sold", "var(--warn)")}
      </svg>
      {s.top.length > 0 && <ul className="pic-events" aria-label="The biggest trades">{s.top.map((x, i) => <li key={i}>{x}</li>)}</ul>}
      {s.funds && <p className="muted small pic-pad">{s.funds.say}</p>}
    </>
  );
}

function Clock({ s, w, sel, pick }: P<"clock">) {
  const n = s.slots.length, R = Math.min(170, w * 0.34), r0 = 46, cx = w / 2, cy = R + 44, max = Math.max(...s.slots.flatMap((x) => [x.low, x.chance]), 1);
  const from = Math.PI, span = Math.PI, seg = span / n, pad = Math.min(0.03, seg * 0.12);
  const rad = (v: number) => Math.sqrt(r0 * r0 + (v / max) * (R * R - r0 * r0));                 // the AREA says how many days
  const pt = (a: number, r: number) => `${cx + Math.cos(a) * r},${cy + Math.sin(a) * r}`;
  const wedge = (i: number, r: number) => { const a = from + i * seg + pad, b = from + (i + 1) * seg - pad; return `M${pt(a, r0)} L${pt(a, r)} A${r},${r} 0 0 1 ${pt(b, r)} L${pt(b, r0)} A${r0},${r0} 0 0 0 ${pt(a, r0)} Z`; };
  const inWin = (t: string) => !!s.win && t >= s.win.start && t < s.win.end;
  return (
    <svg width={w} height={cy + 30} role="group" aria-label={s.answer}>
      {s.slots.map((x, i) => { const a = from + (i + 0.5) * seg; return (
        <g key={x.time} {...touch(x.time, x.say, { sel, pick })}>
          <path d={wedge(i, R)} fill="var(--surface-2)" opacity={0.35} />
          <path d={wedge(i, rad(x.low))} fill={inWin(x.time) ? "var(--up)" : "var(--accent)"} opacity={inWin(x.time) || !s.win ? 0.8 : 0.4} />
          <path d={wedge(i, rad(x.chance))} fill="none" stroke="var(--text)" strokeWidth={1.5} strokeDasharray="4 3" />
          <text x={cx + Math.cos(a) * (R + 20)} y={cy + Math.sin(a) * (R + 18) + 4} textAnchor="middle" className="pic-t">{x.time}</text>
        </g>); })}
      <text x={cx} y={cy - 14} textAnchor="middle" className="pic-n">{s.win ? "a hint" : "luck"}</text>
      <text x={cx} y={cy + 1} textAnchor="middle" className="pic-m">{s.days} days</text>
      <text x={cx} y={cy + 24} textAnchor="middle" className="pic-m">filled = where the day's low fell · dashed = pure chance</text>
    </svg>
  );
}

export const DRAW = { race: Race, hill: Hill, push: Push, money: Money, deals: Deals, tug: Tug, market: Tug, hundred: Hundred, insiders: Insiders, clock: Clock };
