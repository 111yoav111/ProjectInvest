// The portfolio, opened from the dashboard's total or donut: a big donut of what you hold and, for a chosen range,
// what moved it (each holding's gain, split into price and currency where that applies; trades are not gains).
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import { api, type Attribution, type Snapshot } from "../api";
import { CASH, money, pct, seriesColor, shortDay, signedMoney, signedShort, tone } from "../format";
import { calmMotion } from "../viewNav";
import { DividendsCard } from "../components/DividendsCard";
import { FilingsCard } from "../components/FilingsCard";
import { RiskCard } from "../components/RiskCard";

const RANGES = [["1D", "1D"], ["1W", "5D"], ["1M", "1M"], ["YTD", "YTD"], ["1Y", "1Y"], ["MAX", "MAX"]] as const;
let lastRange = "1M";                                       // kept while the app runs: coming back shows the same range
const cache = new Map<string, { at: number; a: Attribution }>();
const FRESH_MS = 60_000;

export function PortfolioPage({ snap, onBack, onOpenStock }: { snap: Snapshot; onBack: () => void; onOpenStock: (t: string) => void }) {
  const cur = snap.base_currency;
  const [range, setRange] = useState(lastRange);
  // What the answer depends on: another currency or changed holdings must never show the old figures.
  const what = `${cur}|${snap.holdings.map((h) => `${h.ticker}:${h.shares}:${h.avg_cost ?? ""}`).join(",")}|${snap.sales?.length ?? 0}:${snap.sales_pl ?? ""}`;
  const [a, setA] = useState<Attribution | null>(() => cache.get(`${lastRange}|${what}`)?.a ?? null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hot, setHot] = useState<string | null>(null);      // hovered (PC)
  const [pick, setPick] = useState<string | null>(null);    // tapped: highlights the slice and the row together
  const head = useRef<HTMLHeadingElement>(null);
  const shown = useRef(what);
  const calm = useMemo(calmMotion, []);

  useEffect(() => {
    lastRange = range;
    const key = `${range}|${what}`;
    const hit = cache.get(key);
    if (hit) setA(hit.a);
    else if (shown.current !== what) setA(null);            // the same holdings, another range: the old one stays while it loads
    shown.current = what;
    if (hit && Date.now() - hit.at < FRESH_MS) { setLoading(false); setErr(null); return; }   // (a range left mid-load must not stay "loading")
    let alive = true;
    setLoading(true);
    api.attribution!(range)
      .then((r) => { if (cache.size > 24) cache.clear(); cache.set(key, { at: Date.now(), a: r }); if (alive) { setA(r); setErr(null); } })
      .catch((e) => alive && setErr(String((e as Error).message || e)))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [range, what, snap.as_of]);                               // new prices: asked again, at most once a minute (FRESH_MS)

  // Colors follow the holding, in the same stable order as the dashboard's donut (when it was added).
  const colorOf = useMemo(() => {
    const stable = [...snap.holdings].sort((x, y) => (x.first_date ?? "").localeCompare(y.first_date ?? "") || x.ticker.localeCompare(y.ticker));
    return new Map(stable.map((h, i) => [h.ticker, seriesColor(i)]));
  }, [snap.holdings]);
  const slices = useMemo(() => [
    ...snap.holdings.filter((h) => h.value > 0).map((h) => ({ key: h.ticker, value: h.value, color: colorOf.get(h.ticker)! })),
    ...(snap.cash_value > 0 ? [{ key: "Cash", value: snap.cash_value, color: CASH }] : []),
  ], [snap.holdings, snap.cash_value, colorOf]);

  const rows = a?.exact ? a.rows : [];
  const byTicker = new Map(rows.map((r) => [r.ticker, r]));
  const maxAbs = Math.max(1e-9, ...rows.map((r) => Math.abs(r.gain)));
  const focus = hot ?? pick;
  const focusH = snap.holdings.find((h) => h.ticker === focus) ?? null;
  const focusRow = focus ? byTicker.get(focus) : undefined;
  const choose = (t: string) => { if (t === "Cash") return; if (pick === t) onOpenStock(t); else setPick(t); };
  // A range reaching back before your first record starts there: say so, so "1Y" showing three weeks is not a puzzle.
  const wantDays: Record<string, number> = { "1W": 7, "1M": 30, "1Y": 365 };
  const wantFrom = range === "YTD" ? `${new Date().getFullYear()}-01-01`
    : wantDays[range] ? new Date(Date.now() - wantDays[range] * 864e5).toISOString().slice(0, 10) : null;
  const late = !!(a?.from && wantFrom && (Date.parse(a.from) - Date.parse(wantFrom)) / 864e5 > 7);
  const since = !a ? "" : range === "1D" ? "since the last close"
    : a.from ? `since ${shortDay(a.from, true)}${late || range === "MAX" ? ", your first record" : ""}` : "";

  useEffect(() => { head.current?.focus({ preventScroll: true }); }, []);

  return (
    <div className="pf-page">
      <div className="pf-top">
        <button className="btn sm" onClick={onBack} aria-label="Back">← Back</button>
        <h1 ref={head} tabIndex={-1} className="pf-title">Portfolio</h1>
        <div className="seg pf-ranges" role="group" aria-label="Time range">
          {RANGES.map(([r, l]) => (
            <button key={r} type="button" className={range === r ? "on" : ""} aria-pressed={range === r} onClick={() => { setPick(null); setRange(r); }}>{l}</button>
          ))}
        </div>
      </div>

      <section className="pf-hero" aria-live="polite">
        <div className="pf-value">{money(snap.total_value, cur)}</div>
        <div className={`pf-change ${loading ? "busy" : ""}`}>
          {a?.exact && a.gain != null ? (
            <>
              <b className={tone(a.gain)}>{signedMoney(a.gain, cur)}</b>
              {a.pct != null && <span className={tone(a.gain)}>{pct(a.pct)}</span>}
              <span className="muted">{since}</span>
              {a.flows != null && Math.abs(a.flows) >= 0.5 && (
                <span className="muted" title="Money put in or taken out by trades in this range: not a gain or a loss">
                  {a.flows > 0 ? "added" : "taken out"} {money(Math.abs(a.flows), cur)}</span>
              )}
            </>
          ) : <span className="muted">{a && !loading ? "Not available for this range" : " "}</span>}
        </div>
      </section>

      {err && <div className="err">{err}</div>}

      <div className="pf-grid">
        <div className="pf-donut" role="img"
             aria-label={`Allocation: ${slices.slice(0, 8).map((s) => `${s.key} ${pct(s.value / (snap.total_value || 1), false, 0)}`).join(", ")}${slices.length > 8 ? `, and ${slices.length - 8} more` : ""}`}>
          <ResponsiveContainer>
            <PieChart accessibilityLayer={false} tabIndex={-1}>
              <Pie data={slices} dataKey="value" nameKey="key" innerRadius="70%" outerRadius="94%" startAngle={90} endAngle={-270}
                   paddingAngle={slices.length > 1 ? 1.4 : 0} cornerRadius={5} stroke="var(--page)" strokeWidth={2} rootTabIndex={-1}
                   isAnimationActive={!calm} animationBegin={60} animationDuration={900} animationEasing="ease-out"
                   onMouseEnter={(_, i) => setHot(slices[i]?.key ?? null)} onMouseLeave={() => setHot(null)}
                   onClick={(_, i) => { const k = slices[i]?.key; if (k) choose(k); }} style={{ cursor: "pointer" }}>
                {slices.map((s) => <Cell key={s.key} fill={s.color} opacity={focus && focus !== s.key ? 0.28 : 1} />)}
              </Pie>
              {focus && (            /* the chosen slice, lifted a little */
                <Pie data={slices} dataKey="value" innerRadius="67%" outerRadius="99%" startAngle={90} endAngle={-270}
                     paddingAngle={slices.length > 1 ? 1.4 : 0} cornerRadius={6} isAnimationActive={false} rootTabIndex={-1}
                     stroke="none" style={{ pointerEvents: "none" }}>
                  {slices.map((s) => <Cell key={s.key} fill={s.key === focus ? s.color : "transparent"} />)}
                </Pie>
              )}
            </PieChart>
          </ResponsiveContainer>
          <div className="pf-center" aria-hidden>
            {focusH ? (
              <>
                <div className="pf-c-label">{focusH.ticker}</div>
                <div className="pf-c-big">{money(focusH.value, cur, true)}</div>
                <div className="muted small">{pct(focusH.weight, false, 1)}</div>
                {focusRow && <div className={`pf-c-move ${tone(focusRow.gain)}`}>{signedShort(focusRow.gain, cur)}</div>}
              </>
            ) : focus === "Cash" ? (
              <>
                <div className="pf-c-label">Cash</div>
                <div className="pf-c-big">{money(snap.cash_value, cur, true)}</div>
              </>
            ) : (
              <>
                <div className="pf-c-label">{snap.holdings.length} holding{snap.holdings.length === 1 ? "" : "s"}</div>
                <div className="pf-c-big">{money(snap.invested_value, cur, true)}</div>
                {snap.cash_value > 0 && <div className="muted small">+ {money(snap.cash_value, cur, true)} cash</div>}
              </>
            )}
          </div>
        </div>

        <div className="pf-moves">
          {!a && !err ? (
            <div className="pf-list">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 40 }} />)}</div>
          ) : rows.length > 0 ? (
            <ol className={`pf-list ${loading ? "busy" : ""}`} aria-label="What moved it">
              {rows.map((r, i) => {
                const held = colorOf.get(r.ticker);
                const w = (Math.abs(r.gain) / maxAbs) * 50;
                const subs = [
                  r.fx != null ? `price ${signedShort(r.price, cur)} · FX ${signedShort(r.fx, cur)}` : null,
                  Math.abs(r.flow) >= 0.5 ? `${r.flow > 0 ? "bought" : "sold"} ${signedShort(Math.abs(r.flow), cur).replace(/^\+/, "")}` : null,
                ].filter(Boolean).join(" · ");
                return (
                  <li key={`${range}:${r.ticker}`} style={{ "--i": i } as CSSProperties}
                      className={`pf-row ${focus === r.ticker ? "hot" : ""} ${focus && focus !== r.ticker ? "dim" : ""}`}
                      onMouseEnter={() => setHot(r.ticker)} onMouseLeave={() => setHot(null)}>
                    <button type="button" className="pf-pick" onClick={() => choose(r.ticker)}
                            aria-pressed={pick === r.ticker}
                            aria-label={`${r.ticker}: ${signedMoney(r.gain, cur)}${r.pct != null ? `, ${pct(r.pct)}` : ""}${subs ? `, ${subs}` : ""}`}>
                      <span className={`sw ${held ? "" : "gone"}`} style={held ? { background: held } : undefined} />
                      <span className="pf-tk"><b>{r.ticker}</b>{subs && <small>{subs}</small>}</span>
                      <span className="pf-bar" aria-hidden><i className={r.gain >= 0 ? "up" : "down"} style={{ "--w": `${w}%` } as CSSProperties} /></span>
                      <span className={`pf-amt ${tone(r.gain)}`}>{signedShort(r.gain, cur)}</span>
                      <span className="pf-pct muted">{r.pct != null ? pct(r.pct, true, 1) : ""}</span>
                    </button>
                    <button type="button" className="pf-open" onClick={() => onOpenStock(r.ticker)} aria-label={`Open ${r.ticker}`} title={`Open ${r.ticker}`}>›</button>
                  </li>
                );
              })}
            </ol>
          ) : a ? (
            <p className="muted small pf-none">{!snap.holdings.length && !a.missing.length ? "Nothing held yet."
              : a.exact ? "Nothing moved in this range." : "Can't split this range exactly, so nothing is shown."}</p>
          ) : null}
          {a && a.missing.length > 0 && <p className="muted small pf-none">No prices: {a.missing.join(", ")}</p>}
          {a?.exact && a.to && range !== "1D" && <p className="muted small pf-asof">Daily closes to {shortDay(a.to, true)} · excludes cash</p>}
        </div>
      </div>

      <RiskCard snap={snap} onOpenStock={onOpenStock} />
      <DividendsCard snap={snap} onOpenStock={onOpenStock} />
      <FilingsCard snap={snap} onOpenStock={onOpenStock} />
    </div>
  );
}
