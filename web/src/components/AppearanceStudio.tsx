// The appearance studio (PC and phone): the whole app changes as you pick, the sample card shows it up close, and
// "Default" brings back the app exactly as designed. Saved on this device.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ACCENTS, applyLook, cleanLook, DEFAULT_LOOK, isDefault, loadLook, PRESETS, saveLook, type Cards, type Look } from "../appearance";

function Sample() {
  return (
    <div className="look-sample" aria-hidden>
      <div className="card">
        <div className="muted small">Portfolio</div>
        <div className="look-big">$48,210</div>
        <div><span className="up">+$612 · +1.29%</span> <span className="muted small">today</span></div>
        <div className="look-bars" style={{ marginTop: 10 }}>{[40, 55, 48, 70, 62, 85, 78].map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}</div>
      </div>
      <div className="card">
        <div className="look-row" style={{ marginTop: 0, justifyContent: "space-between" }}>
          <b>NVDA</b><span className="up">+3.10%</span>
        </div>
        <div className="look-row" style={{ justifyContent: "space-between" }}>
          <b>TSLA</b><span className="down">-2.04%</span>
        </div>
        <div className="look-row">
          <span className="chip on">1Y</span><span className="chip">5Y</span>
          <span className="spacer" style={{ flex: 1 }} />
          <button type="button" className="btn primary sm" tabIndex={-1}>Buy</button>
        </div>
      </div>
    </div>
  );
}

export function AppearanceStudio({ onClose }: { onClose: () => void }) {
  const [l, setL] = useState<Look | null>(null);
  const start = useRef<Look | null>(null);
  const cancelRef = useRef<() => void>(() => onClose());
  useEffect(() => { loadLook().then((x) => { start.current = x; setL(x); }); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") cancelRef.current(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  if (!l) return null;
  // every change shows on the whole app at once
  const set = (p: Partial<Look>) => { const n = cleanLook({ ...l, ...p }); setL(n); applyLook(n); };
  const cancel = () => { if (start.current) applyLook(start.current); onClose(); };
  cancelRef.current = cancel;
  const done = async () => { await saveLook(l); onClose(); };
  const preset = PRESETS.find((p) => p.id === l.preset);
  const accentNow = l.accent ?? preset?.accent ?? getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();

  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
      <div className="modal look-studio" role="dialog" aria-modal="true" aria-label="Appearance">
        <div className="look-row" style={{ marginTop: 0 }}>
          <h3 style={{ margin: 0 }}>Appearance</h3>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn sm" disabled={isDefault(l)} onClick={() => { setL({ ...DEFAULT_LOOK }); applyLook(DEFAULT_LOOK); }}>Default</button>
        </div>
        <div className="look-grid" style={{ marginTop: 12 }}>
          <div>
            <div className="look-presets">
              {PRESETS.map((p) => (
                <button key={p.id} type="button" className={`look-preset ${l.preset === p.id ? "on" : ""}`} aria-pressed={l.preset === p.id}
                        onClick={() => set({ preset: p.id, accent: null, page: null })}>
                  <span style={{ background: p.pal ? `linear-gradient(135deg, ${p.pal.surface} 55%, ${p.accent} 55%)`
                    : "linear-gradient(135deg, #1a1a19 55%, #3987e5 55%)" }} />{p.name}
                </button>
              ))}
            </div>
            <div className="look-label">Accent</div>
            <div className="look-swatches">
              {ACCENTS.map((c) => <button key={c} type="button" className={`look-sw ${accentNow === c ? "on" : ""}`} style={{ background: c }}
                                          aria-label={`Accent ${c}`} onClick={() => set({ accent: c })} />)}
              <label className="look-sw" aria-label="Any accent colour">+<input type="color" value={accentNow || "#3987e5"} onChange={(e) => set({ accent: e.target.value })} /></label>
            </div>
            <div className="look-label">Background</div>
            <div className="look-swatches">
              <button type="button" className={`look-sw ${l.page == null ? "on" : ""}`} aria-label="The preset's background" onClick={() => set({ page: null })}>∅</button>
              {["#0a0a0c", "#000000", "#0d1220", "#101512", "#16101a", "#1a1a19"].map((c) => (
                <button key={c} type="button" className={`look-sw ${l.page === c ? "on" : ""}`} style={{ background: c }} aria-label={`Background ${c}`} onClick={() => set({ page: c })} />))}
              <label className="look-sw" aria-label="Any background colour">+<input type="color" value={l.page ?? "#0a0a0c"} onChange={(e) => set({ page: e.target.value })} /></label>
            </div>
            <div className="look-label">Glow · corners · text</div>
            <div className="look-row"><span className="muted small" style={{ width: 52 }}>Glow</span>
              <input type="range" min={0} max={1.5} step={0.1} value={l.glow} onChange={(e) => set({ glow: Number(e.target.value) })} aria-label="Glow" /></div>
            <div className="look-row"><span className="muted small" style={{ width: 52 }}>Corners</span>
              <input type="range" min={2} max={28} step={1} value={l.radius} onChange={(e) => set({ radius: Number(e.target.value) })} aria-label="Corners" /></div>
            <div className="look-row"><span className="muted small" style={{ width: 52 }}>Text</span>
              <input type="range" min={12} max={18} step={1} value={l.text} onChange={(e) => set({ text: Number(e.target.value) })} aria-label="Text size" /></div>
            <div className="look-label">Cards</div>
            <div className="seg">{(["glass", "solid", "outline"] as Cards[]).map((c) => (
              <button key={c} type="button" className={l.cards === c ? "on" : ""} onClick={() => set({ cards: c })}>{c[0].toUpperCase() + c.slice(1)}</button>))}</div>
            <div className="look-row" style={{ marginTop: 12 }}>
              <button type="button" className={`chip ${l.compact ? "on" : ""}`} aria-pressed={l.compact} onClick={() => set({ compact: !l.compact })}>Compact</button>
              <button type="button" className={`chip ${l.safeColors ? "on" : ""}`} aria-pressed={l.safeColors} onClick={() => set({ safeColors: !l.safeColors })}
                      title="Blue for up, orange for down (easier with red-green colour blindness)">Blue / orange</button>
              <button type="button" className={`chip ${l.motion ? "on" : ""}`} aria-pressed={l.motion} onClick={() => set({ motion: !l.motion })}>Motion</button>
            </div>
          </div>
          <Sample />
        </div>
        <div className="modal-foot" style={{ marginTop: 16 }}>
          <button type="button" className="btn" onClick={cancel}>Cancel</button>
          <button type="button" className="btn primary" onClick={done}>Done</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
