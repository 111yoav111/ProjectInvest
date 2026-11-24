// The weekly recap studio (phone): the card itself, live, with what it shows, its look and its moment around it.
import { useEffect, useRef, useState } from "react";
import type { Snapshot } from "../api";
import { SWATCHES } from "../widget/model";
import { gather, getWeekly, setWeekly } from "./client";
import { defaultPrefs, LOOKS, SECTIONS, lastDue, nextDue, weekOf, type Look, type Recap, type WeeklyPrefs } from "./model";
import { WeeklyCard, WeeklyPopup } from "./WeeklyCard";

const DAYS = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const accentHex = () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#3987e5";
/** A made-up week, so the card has something to show before the real one loads. */
function sample(base: string): Recap {
  const w = weekOf(Date.now()), v = [1000, 1012, 1006, 1019, 1031, 1044];
  return { ...w, base, start: 1000, end: 1044, change: 44, pct: 4.4, points: v.map((value, i) => ({ date: `${i}`, value })), days: [1, -1, 1, 1, 1],
    best: { t: "ABC", pct: 8.2 }, worst: { t: "XYZ", pct: -3.1 }, market: 1.6, ahead: [{ t: "DEF", date: w.to }], alerts: { n: 4, top: "Big news" } };
}

const defaultAll = { ...defaultPrefs(), sections: defaultPrefs().sections.map((s) => ({ ...s, on: true })) };

export function WeeklyStudio({ snap, onBack, onOpenStock }: { snap: Snapshot; onBack: () => void; onOpenStock: (t: string) => void }) {
  const [p, setP] = useState<WeeklyPrefs | null>(null);
  const [r, setR] = useState<Recap>(() => sample(snap.base_currency));
  const [real, setReal] = useState(false);
  const [show, setShow] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const snapRef = useRef(snap);
  snapRef.current = snap;
  useEffect(() => { getWeekly().then(setP); }, []);
  // the real last week (all parts, so turning one on shows it at once): once per day and hour, never per tap or price
  const day = p?.day, hour = p?.hour;
  useEffect(() => {
    if (day == null || hour == null) return;
    let live = true;
    const t = window.setTimeout(() => {
      const all = { ...defaultAll, day, hour };
      gather(snapRef.current, all, lastDue(Date.now(), day, hour)).then((x) => { if (live && x.points.length > 1) { setR(x); setReal(true); } }).catch(() => undefined);
    }, 600);
    return () => { live = false; window.clearTimeout(t); };
  }, [day, hour]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (!p) return <div className="skeleton" style={{ height: 320 }} />;

  const update = (n: WeeklyPrefs) => {
    setP(n);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { setWeekly(n).then(setP); }, 300);
  };
  const look = (l: Partial<Look>) => update({ ...p, look: { ...p.look, ...l } });
  const moveSec = (i: number, d: -1 | 1) => {
    const s = [...p.sections], j = i + d;
    if (j < 0 || j >= s.length) return;
    [s[i], s[j]] = [s[j], s[i]];
    update({ ...p, sections: s });
  };
  /** Android asks once for notifications; refused: the bell stays off (the card still comes). */
  const ask = async () => { const { allow } = await import("../notify/client"); return allow().catch(() => false); };
  const allow = async (on: boolean) => {
    const notify = on && p.notify ? await ask() : p.notify;
    update({ ...p, on, notify });
  };
  const bell = async () => update({ ...p, notify: !p.notify && (await ask()) });
  const next = new Date(nextDue(Date.now(), p.day, p.hour)).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

  return (
    <div className="stack weekly-studio">
      <div className="ws-head">
        <button type="button" className="btn sm ghost" onClick={onBack} aria-label="Back">←</button>
        <h2>Weekly recap</h2>
        <span className="spacer" />
        <label className="switch" title="Weekly recap"><input type="checkbox" checked={p.on} onChange={(e) => allow(e.target.checked)} /><span /></label>
      </div>

      <div className={`wk-stage ${p.on ? "" : "off"}`}>
        <WeeklyCard r={r} p={p} onOpenStock={onOpenStock} />
        {!real && <span className="wk-sample">sample</span>}
      </div>

      <div className="card">
        <div className="wk-days" role="group" aria-label="Day">
          {DAYS.map((d, i) => <button key={i} type="button" className={p.day === i ? "on" : ""} aria-label={DAY_NAMES[i]} aria-pressed={p.day === i}
                                       onClick={() => update({ ...p, day: i })}>{d}</button>)}
        </div>
        <div className="ws-sliders">
          <label>◷<input type="range" min={0} max={23} step={1} value={p.hour} onChange={(e) => update({ ...p, hour: Number(e.target.value) })} aria-label="Hour" />
            <b className="wk-hour">{String(p.hour).padStart(2, "0")}:00</b></label>
        </div>
        <div className="ws-row">
          <button type="button" className={`chip ${p.notify ? "on" : ""}`} aria-pressed={p.notify} aria-label="Notify me when it is ready" onClick={bell}>{p.notify ? "🔔" : "🔕"}</button>
          {p.on && <span className="muted small">Next: {next}, {String(p.hour).padStart(2, "0")}:00</span>}
          <span className="spacer" />
          <button type="button" className="btn sm" onClick={() => setShow(true)}>▶ Preview</button>
        </div>
      </div>

      <div className="wk-secs">
        {p.sections.map((s, i) => {
          const m = SECTIONS.find((x) => x.k === s.k)!;
          return (
            <div key={s.k} className={`wk-sec ${s.on ? "on" : ""}`}>
              <button type="button" className="wk-sec-main" aria-pressed={s.on} onClick={() => update({ ...p, sections: p.sections.map((x) => (x.k === s.k ? { ...x, on: !x.on } : x)) })}>
                <span className="ws-tile-ico">{m.icon}</span>{m.name}
              </button>
              <button type="button" className="btn sm ghost" disabled={i === 0} onClick={() => moveSec(i, -1)} aria-label="Move up">↑</button>
              <button type="button" className="btn sm ghost" disabled={i === p.sections.length - 1} onClick={() => moveSec(i, 1)} aria-label="Move down">↓</button>
            </div>
          );
        })}
      </div>

      <div className="card">
        <div className="ws-presets">
          {LOOKS.map((l) => {
            const t = l.look(accentHex());
            return (
              <button key={l.name} type="button" className="ws-preset" onClick={() => look(t)}>
                <span style={{ background: t.bg2 ? `linear-gradient(150deg, ${t.bg}, ${t.bg2})` : t.bg }} />{l.name}
              </button>
            );
          })}
        </div>
        <div className="ws-label">Color</div>
        <div className="ws-swatches">
          {SWATCHES.map((s) => <button key={s} type="button" className={`ws-sw ${p.look.bg === s ? "on" : ""}`} style={{ background: s }} onClick={() => look({ bg: s })} aria-label={s} />)}
          <label className="ws-sw custom" aria-label="Any color"><input type="color" value={p.look.bg} onChange={(e) => look({ bg: e.target.value })} />🎨</label>
        </div>
        <div className="ws-label">Blend into</div>
        <div className="ws-swatches">
          <button type="button" className={`ws-sw none ${p.look.bg2 == null ? "on" : ""}`} onClick={() => look({ bg2: null })} aria-label="None">∅</button>
          {SWATCHES.map((s) => <button key={s} type="button" className={`ws-sw ${p.look.bg2 === s ? "on" : ""}`} style={{ background: s }} onClick={() => look({ bg2: s })} aria-label={s} />)}
          <label className="ws-sw custom" aria-label="Any color"><input type="color" value={p.look.bg2 ?? "#3987e5"} onChange={(e) => look({ bg2: e.target.value })} />🎨</label>
        </div>
        <div className="ws-row" style={{ marginTop: 12 }}>
          <div className="seg">
            {(["area", "line", "bars"] as const).map((c) => <button key={c} type="button" className={p.look.chart === c ? "on" : ""} onClick={() => look({ chart: c })}>{c === "area" ? "◭" : c === "line" ? "〰" : "▮▯"}</button>)}
          </div>
          <span className="spacer" />
          <div className="seg">
            <button type="button" className={p.look.ink === "light" ? "on" : ""} onClick={() => look({ ink: "light" })}>Aa light</button>
            <button type="button" className={p.look.ink === "dark" ? "on" : ""} onClick={() => look({ ink: "dark" })}>Aa dark</button>
          </div>
        </div>
      </div>
      {show && <WeeklyPopup r={r} p={p} onClose={() => setShow(false)} onOpenStock={onOpenStock} />}
    </div>
  );
}
