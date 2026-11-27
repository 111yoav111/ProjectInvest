// The widget studio (phone): a home screen with the widget on it, drawn live as you change it. Tap a block on the
// widget to move, resize or remove it; tap a block in the tray to add it; pick a look or your own colors.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Snapshot } from "../api";
import { drawWidget } from "./draw";
import { BLOCKS, cleanConfig, compute, extraSymbols, MARKETS, MAX_BLOCKS, newId, PRESETS, SIZES, SWATCHES, type Block, type BlockKind, type SizeKey, type WidgetConfig, type WidgetData, type WidgetSpec, type WidgetTheme } from "./model";
import { appHides, enableWidget, extraQuotes, specOf, loadConfig, pinWidget, refreshWidget, saveWidget, widgetHere, widgetState, type WidgetState } from "./client";

const ACCENT = () => document.documentElement.dataset.accent ?? "blue";

/** The widget, drawn at its real size in dp (scaled to fit the screen) and sharp on the phone's pixels. */
function Preview({ c, d, size, sel, onPick }: { c: WidgetConfig; d: WidgetData | null; size: SizeKey; sel: string | null; onPick: (id: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null), box = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(330);
  const [hidden, setHidden] = useState(0);
  const items = useRef<{ id: string; x: number; y: number; w: number; h: number }[]>([]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth - 28));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { w, h } = SIZES[size], k = Math.min(1, avail / SIZES.wide.w), dpr = window.devicePixelRatio || 1;
  useEffect(() => {
    const cv = ref.current, g = cv?.getContext("2d");
    if (!cv || !g) return;
    const s = dpr * k;
    cv.width = Math.round(w * s); cv.height = Math.round(h * s);
    const L = drawWidget(g, c, d, cv.width, cv.height, s, sel);
    setHidden(L.hidden);
    items.current = L.items.map((it) => ({ id: c.blocks[it.i].id, x: it.x / dpr, y: it.y / dpr, w: it.w / dpr, h: it.h / dpr }));
  }, [c, d, w, h, k, dpr, sel]);
  const tap = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const hit = items.current.find((it) => x >= it.x - 6 && x <= it.x + it.w + 6 && y >= it.y - 6 && y <= it.y + it.h + 6);
    onPick(hit && hit.id !== sel ? hit.id : null);
  };
  return (
    <div className="ws-home" ref={box}>
      <div className="ws-icons" aria-hidden>{[0, 1, 2, 3].map((i) => <span key={i} />)}</div>
      <canvas ref={ref} className="ws-canvas" style={{ width: w * k, height: h * k }} onClick={tap} aria-label="Widget preview: tap a part to edit it" />
      <div className="ws-icons" aria-hidden>{[0, 1, 2, 3].map((i) => <span key={i} />)}</div>
      {hidden > 0 && <div className="ws-hidden">+{hidden} hidden at {SIZES[size].name}</div>}
    </div>
  );
}

function Swatches({ value, onPick, none }: { value: string | null; onPick: (v: string | null) => void; none?: boolean }) {
  return (
    <div className="ws-swatches">
      {none && <button type="button" className={`ws-sw none ${value == null ? "on" : ""}`} onClick={() => onPick(null)} aria-label="None">∅</button>}
      {SWATCHES.map((s) => <button key={s} type="button" className={`ws-sw ${value === s ? "on" : ""}`} style={{ background: s }} onClick={() => onPick(s)} aria-label={s} />)}
      <label className="ws-sw custom" aria-label="Any color">
        <input type="color" value={value ?? "#3987e5"} onChange={(e) => onPick(e.target.value)} />+
      </label>
    </div>
  );
}

/** A stock block's ticker: saved when typing ends (Enter or leaving the field), not at every letter. */
function TickerField({ b, onChange }: { b: Block; onChange: (b: Block) => void }) {
  const [t, setT] = useState(b.ticker ?? "");
  useEffect(() => setT(b.ticker ?? ""), [b.id, b.ticker]);
  const done = () => { if (t && t !== b.ticker) onChange({ ...b, ticker: t }); };
  return <input className="ws-input" value={t} placeholder="Ticker" maxLength={20} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="done"
                onChange={(e) => setT(e.target.value.toUpperCase().replace(/\s/g, ""))} onBlur={done} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} />;
}

/** What a selected block can do: move, half width, remove, and its own options. */
function BlockTools({ b, i, n, onChange, onMove, onRemove }: { b: Block; i: number; n: number; onChange: (b: Block) => void; onMove: (d: -1 | 1) => void; onRemove: () => void }) {
  const meta = BLOCKS.find((x) => x.kind === b.kind)!;
  return (
    <div className="ws-tools pop-in">
      <div className="ws-tools-row">
        <b>{meta.icon} {meta.name}</b>
        <span className="spacer" />
        <button type="button" className="btn sm" disabled={i === 0} onClick={() => onMove(-1)} aria-label="Move up">↑</button>
        <button type="button" className="btn sm" disabled={i === n - 1} onClick={() => onMove(1)} aria-label="Move down">↓</button>
        <button type="button" className={`btn sm ${b.half ? "primary" : ""}`} onClick={() => onChange({ ...b, half: !b.half })} aria-label="Half width">½</button>
        <button type="button" className="btn sm" onClick={onRemove} aria-label="Remove">✕</button>
      </div>
      {b.kind === "stock" && <TickerField b={b} onChange={onChange} />}
      {b.kind === "label" && (
        <input className="ws-input" value={b.text ?? ""} placeholder="My portfolio" maxLength={40} enterKeyHint="done" onChange={(e) => onChange({ ...b, text: e.target.value })} />
      )}
      {b.kind === "movers" && (
        <div className="seg">{[2, 3, 4].map((k) => <button key={k} type="button" className={(b.n ?? 3) === k ? "on" : ""} onClick={() => onChange({ ...b, n: k })}>{k}</button>)}</div>
      )}
      {b.kind === "markets" && (
        <div className="ws-chips">
          {MARKETS.map((m) => {
            const on = (b.symbols ?? []).includes(m.s), full = (b.symbols ?? []).length >= 3;
            return <button key={m.s} type="button" className={`chip ${on ? "on" : ""}`} disabled={!on && full}
                           onClick={() => onChange({ ...b, symbols: on ? (b.symbols ?? []).filter((x) => x !== m.s) : [...(b.symbols ?? []), m.s] })}>{m.name}</button>;
          })}
        </div>
      )}
    </div>
  );
}

export function WidgetStudio({ snap, onBack }: { snap: Snapshot; onBack: () => void }) {
  const [c, setC] = useState<WidgetConfig | null>(null);
  const [st, setSt] = useState<WidgetState | null>(null);
  const [size, setSize] = useState<SizeKey>("wide");
  const [sel, setSel] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [appHide, setAppHide] = useState(false);
  const native = widgetHere();
  useEffect(() => { appHides().then(setAppHide); }, []);
  useEffect(() => {
    loadConfig(ACCENT()).then(setC);
    widgetState().then((s) => { setSt(s); if (s?.enabled) void refreshWidget(); });
  }, []);
  // the stocks and markets the blocks show beyond the holdings: their prices, read by the app
  const [xq, setXq] = useState<WidgetSpec["xq"]>({});
  const extraKey = c ? extraSymbols(c).join(",") : "";
  useEffect(() => {
    if (!extraKey) return;
    let live = true;
    extraQuotes(extraKey.split(",")).then((q) => { if (live) setXq(q ?? {}); });
    return () => { live = false; };
  }, [extraKey]);
  // the widget's own numbers when fresh (they have the day's line), else the ones on screen
  const data = useMemo<WidgetData | null>(() => {
    if (!c) return null;
    const own = st?.data, mine = compute({ ...specOf(snap, c), xq }, {}, Date.now());
    if (own && Date.now() - own.at < 3 * 3600_000) return { ...mine, line: own.line.length > 2 ? own.line : mine.line, quotes: { ...mine.quotes, ...own.quotes } };
    return mine;
  }, [c, st, snap, xq]);
  // saved a moment after the last change
  const timer = useRef<number | undefined>(undefined);
  const update = useCallback((next: WidgetConfig) => {
    const clean = cleanConfig(next, ACCENT());
    setC(clean);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      saveWidget(clean, snap).then((s) => { if (s) setSt(s); setSaved(true); window.setTimeout(() => setSaved(false), 1200); });
    }, 350);
  }, [snap]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // a new stock or market needs its quote: ask the widget for fresh numbers, then show them
  useEffect(() => {
    if (!st?.enabled) return;
    const id = window.setInterval(() => { widgetState().then((s) => s && setSt(s)); }, 5000);
    return () => window.clearInterval(id);
  }, [st?.enabled]);
  if (!c) return <div className="skeleton" style={{ height: 320 }} />;

  const theme = (t: Partial<WidgetTheme>) => update({ ...c, theme: { ...c.theme, ...t } });
  const add = (kind: BlockKind) => {
    const b: Block = { id: newId(), kind, ...(kind === "stock" ? { ticker: snap.holdings[0]?.ticker ?? "AAPL" } : {}),
      ...(kind === "markets" ? { symbols: ["^GSPC", "^IXIC"] } : {}), ...(kind === "movers" ? { n: 3 } : {}), ...(kind === "label" ? { text: "" } : {}) };
    update({ ...c, blocks: [...c.blocks, b] }); setSel(b.id);
  };
  const si = c.blocks.findIndex((b) => b.id === sel), sb = si >= 0 ? c.blocks[si] : null;
  const move = (d: -1 | 1) => {
    const bs = [...c.blocks], j = si + d;
    [bs[si], bs[j]] = [bs[j], bs[si]];
    update({ ...c, blocks: bs });
  };
  const surprise = () => {
    const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
    const a = pick(SWATCHES), b = Math.random() < 0.6 ? pick(SWATCHES.filter((x) => x !== a)) : null;
    const lum = (hex: string) => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11; };
    // the text color for both ends of the gradient (their average brightness)
    theme({ bg: a, bg2: b, glow: null, alpha: 1, radius: pick([12, 18, 24, 30]), ink: (lum(a) + (b ? lum(b) : lum(a))) / 2 < 150 ? "light" : "dark" });
  };
  const turn = async (on: boolean) => {
    if (!on && st?.count && !window.confirm("Turn the widget off? It leaves your home screen.")) return;
    const s = await enableWidget(on);
    if (s) setSt(s);
    if (on) { await saveWidget(c, snap); setNote(s?.canPin ? null : "Long-press your home screen › Widgets › ProjectInvest"); }
  };
  const pin = async () => {
    const r = await pinWidget();
    if (r) setSt(r.state);
    if (!r?.ok) setNote("Long-press your home screen › Widgets › ProjectInvest");
  };

  return (
    <div className="stack widget-studio">
      <div className="ws-head">
        <button type="button" className="btn sm ghost" onClick={onBack} aria-label="Back">←</button>
        <h2>Widget studio</h2>
        <span className="spacer" />
        {saved && <span className="ws-saved" aria-live="polite">✓</span>}
        {native && (
          <label className="switch" title="Home-screen widget">
            <input type="checkbox" role="switch" aria-label="Home-screen widget" checked={!!st?.enabled} onChange={(e) => turn(e.target.checked)} /><span />
          </label>
        )}
      </div>

      <Preview c={appHide ? { ...c, hide: true } : c} d={data} size={size} sel={sel} onPick={setSel} />

      <div className="ws-row">
        <div className="seg">{(Object.keys(SIZES) as SizeKey[]).map((k) => <button key={k} type="button" className={size === k ? "on" : ""} onClick={() => setSize(k)}>{SIZES[k].name}</button>)}</div>
        <span className="spacer" />
        {native && st?.enabled && st.count === 0 && <button type="button" className="btn sm primary" onClick={pin}>＋ Home screen</button>}
        {native && st?.enabled && st.count > 0 && <span className="muted small">On your home screen ✓</span>}
      </div>
      {note && <div className="note" onClick={() => setNote(null)}>{note}</div>}
      {appHide && <span className="chip" style={{ alignSelf: "flex-start" }}>••• hidden, like the app</span>}

      {sb ? (
        <BlockTools b={sb} i={si} n={c.blocks.length} onMove={move}
                    onChange={(b) => update({ ...c, blocks: c.blocks.map((x) => (x.id === b.id ? b : x)) })}
                    onRemove={() => { update({ ...c, blocks: c.blocks.filter((x) => x.id !== sb.id) }); setSel(null); }} />
      ) : (
        <div className="ws-tray" role="list" aria-label="Add to the widget">
          {BLOCKS.map((b) => (
            <button key={b.kind} type="button" className="ws-tile" role="listitem" disabled={c.blocks.length >= MAX_BLOCKS} onClick={() => add(b.kind)}>
              <span className="ws-tile-ico">{b.icon}</span><span>{b.name}</span>
            </button>
          ))}
        </div>
      )}

      <div className="card">
        <div className="ws-presets">
          {PRESETS.map((p) => {
            const t = p.theme(ACCENT());
            return (
              <button key={p.name} type="button" className="ws-preset" onClick={() => theme(t)}>
                <span style={{ background: t.bg2 ? `linear-gradient(135deg, ${t.bg}, ${t.bg2})` : t.glow ? `radial-gradient(circle at 0 0, ${t.glow}, ${t.bg} 70%)` : t.bg, opacity: Math.max(0.5, t.alpha) }} />
                {p.name}
              </button>
            );
          })}
          <button type="button" className="ws-preset" onClick={surprise}><span className="dice">?</span>Surprise</button>
        </div>
        <div className="ws-label">Color</div>
        <Swatches value={c.theme.bg} onPick={(v) => theme({ bg: v ?? c.theme.bg })} />
        <div className="ws-label">Blend into</div>
        <Swatches value={c.theme.bg2} none onPick={(v) => theme({ bg2: v })} />
        <div className="ws-label">Glow</div>
        <Swatches value={c.theme.glow} none onPick={(v) => theme({ glow: v })} />
        <div className="ws-sliders">
          <label>◐<input type="range" min={0.15} max={1} step={0.05} value={c.theme.alpha} onChange={(e) => theme({ alpha: Number(e.target.value) })} aria-label="Opacity" /></label>
          <label>▢<input type="range" min={0} max={32} step={2} value={c.theme.radius} onChange={(e) => theme({ radius: Number(e.target.value) })} aria-label="Corners" /></label>
        </div>
        <div className="ws-row">
          <div className="seg">
            <button type="button" className={c.theme.ink === "light" ? "on" : ""} onClick={() => theme({ ink: "light" })}>Aa light</button>
            <button type="button" className={c.theme.ink === "dark" ? "on" : ""} onClick={() => theme({ ink: "dark" })}>Aa dark</button>
          </div>
          <span className="spacer" />
          <button type="button" className={`chip ${c.hide ? "on" : ""}`} onClick={() => update({ ...c, hide: !c.hide })}>{c.hide ? "•••  hidden" : "$  shown"}</button>
        </div>
      </div>
    </div>
  );
}
