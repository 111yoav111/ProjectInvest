// Planets (PC): what a link means, opened from a line between two stocks or two sectors (or a "Moves with" row).
// Charts first: both price lines, then how often they moved together against a coin flip, the days they moved together
// most (to match with news), the likely reason and what it means for the user. Numbers by code; the AI only on request.
import { useMemo } from "react";
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { shortDay } from "../format";
import type { Member, PlanetData } from "./data";
import { together } from "./data";
import { bridges, drivers, meaning, relation, sectorGroup, sectorReason, stockReason } from "./relate";

export type Rel = { kind: "stocks" | "sectors"; a: string; b: string; r: number };
const pct = (v: number | null | undefined, d = 1) => (v == null ? "–" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`);
const COL = ["#9085e9", "#e8b04a"];

export function RelationView({ rel, data, by, mine, onBack, onRel, onOpenStock, onOpenSector, onAsk }: {
  rel: Rel; data: PlanetData; by: Map<string, Member>; mine: Set<string>; onBack: () => void; onRel: (r: Rel) => void;
  onOpenStock: (t: string) => void; onOpenSector: (s: string) => void; onAsk?: (q: string) => void;
}) {
  const stocks = rel.kind === "stocks";
  const A = by.get(rel.a), B = by.get(rel.b);
  const res = useMemo(() => {
    if (!data.series) return null;
    const g = (x: string) => (stocks ? { name: x, members: [{ t: x, w: 1 }] } : sectorGroup(x, data.members));
    return relation(data.series, g(rel.a), g(rel.b), data.members.map((m) => m.t));
  }, [data, rel, stocks]);
  const ties = useMemo(() => (stocks ? [] : bridges(data.links, by, rel.a, rel.b)), [data.links, by, rel, stocks]);
  const reason = stocks ? (A && B ? stockReason(A, B) : "") : sectorReason();
  const ownA = stocks ? mine.has(rel.a) : false, ownB = stocks ? mine.has(rel.b) : false;
  const days = res?.top.map((t) => `${shortDay(t.d)} (${rel.a} ${pct(t.a)}, ${rel.b} ${pct(t.b)})`).join("; ") ?? "";
  const q = stocks
    ? `On my Planets map ${rel.a} (${A?.n}, ${A?.s}) and ${rel.b} (${B?.n}, ${B?.s}) are linked: their daily moves beyond the market correlate r ${rel.r} over a year`
      + `${res?.share != null ? `, same direction on ${Math.round(res.share * 100)}% of days in 6 months` : ""}. Days they moved together most: ${days || "none"}.`
      + " In 4 short lines: what ties these two businesses (customers, costs, suppliers, themes), what likely happened on those days, and what it means for someone holding both. Sources if you cite news."
    : `On my Planets map the ${rel.a} and ${rel.b} sectors are linked: their average daily moves beyond the market correlate r ${rel.r} over a year.`
      + ` Stocks that tie them: ${ties.map(([x, y, r]) => `${x}-${y} (r ${r})`).join(", ") || "none listed"}. Days they moved together most: ${days || "none"}.`
      + " In 4 short lines: why these two sectors trade together (shared drivers, customers, rates, the economy), what likely happened on those days, and what it means for a portfolio holding both.";

  return (
    <div className="pl-card pl-rel">
      <button type="button" className="btn sm ghost pl-back" onClick={onBack}>‹ Back</button>
      <div className="pl-card-h"><b>{rel.a} <span className="muted">↔</span> {rel.b}</b>
        <span className="pl-pill">{together(rel.r)} · r {rel.r.toFixed(2)}</span></div>
      <p className="small pl-rel-what">They tend to beat or trail the market on the same days (r over a year: 1 = always in step, 0 = no tie).</p>

      {res && res.lines.length > 1 && (
        <figure className="pl-fig" aria-label={`${rel.a} and ${rel.b} over 6 months`}>
          <figcaption><span style={{ color: COL[0] }}>━ {rel.a} {pct(res.ret.a)}</span>{"  "}<span style={{ color: COL[1] }}>━ {rel.b} {pct(res.ret.b)}</span> · 6 months</figcaption>
          <ResponsiveContainer width="100%" height={130}>
            <LineChart data={res.lines} margin={{ top: 4, right: 6, bottom: 0, left: -18 }}>
              <XAxis dataKey="d" tickFormatter={(d: string) => shortDay(d)} minTickGap={40} tick={{ fill: "var(--muted)", fontSize: 10 }} stroke="var(--axis)" />
              <YAxis tickFormatter={(v: number) => `${v}%`} tick={{ fill: "var(--muted)", fontSize: 10 }} stroke="var(--axis)" width={46} />
              <Tooltip contentStyle={{ background: "var(--surface-2)", border: "1px solid var(--border)" }} labelFormatter={(d) => shortDay(String(d))} formatter={(v) => pct(Number(v))} />
              <Line dataKey="a" name={rel.a} stroke={COL[0]} dot={false} strokeWidth={2} isAnimationActive={false} />
              <Line dataKey="b" name={rel.b} stroke={COL[1]} dot={false} strokeWidth={2} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </figure>
      )}

      {res?.share != null && (
        <div className="pl-rel-stat">
          <span className="pl-meter" aria-hidden="true"><i style={{ width: `${res.share * 100}%` }} /><b style={{ left: "50%" }} /></span>
          <span className="small">Same direction beyond the market on <b>{res.same} of {res.days}</b> days ({Math.round(res.share * 100)}%); unrelated stocks: about 50%.</span>
        </div>
      )}

      <h4>Likely why</h4>
      {!stocks && <ul className="pl-rel-drivers small">
        {[rel.a, rel.b].map((s, i) => <li key={s}><b style={{ color: COL[i] }}>{s}</b> <span className="muted">moves on</span> {drivers(s)}</li>)}
      </ul>}
      <p className="small">{reason}</p>
      {ties.length > 0 && (
        <p className="small">Stocks that tie them: {ties.map(([x, y, r], i) => (
          <span key={`${x}${y}`}>{i ? ", " : ""}<button type="button" className="risk-tk" onClick={() => onRel({ kind: "stocks", a: x, b: y, r })}>{x}–{y}</button> <span className="muted">({together(r)})</span></span>
        ))}</p>
      )}

      {res && res.top.length > 0 && (
        <>
          <h4>When they moved together most <span className="muted small">(look these days up in the news)</span></h4>
          <ul className="pl-rel-days">
            {res.top.map((t) => (
              <li key={t.d}><span className="pl-date">{shortDay(t.d, true)}</span>
                <span style={{ color: COL[0] }} title={rel.a}>{pct(t.a)}</span>
                <span style={{ color: COL[1] }} title={rel.b}>{pct(t.b)}</span></li>
            ))}
          </ul>
          <p className="muted small"><span style={{ color: COL[0] }}>{rel.a}</span> · <span style={{ color: COL[1] }}>{rel.b}</span>, beyond the planet's average that day.</p>
        </>
      )}

      <h4>What it means</h4>
      <p className="small">{stocks ? meaning(rel.r, ownA, ownB, rel.a, rel.b)
        : "A portfolio heavy in both leans on the same drivers twice; a fall in one has often come with a fall in the other."} Not a reason to buy or sell.</p>

      <div className="pl-actions">
        {stocks ? <>
          <button type="button" className="btn sm" onClick={() => onOpenStock(rel.a)}>Open {rel.a}</button>
          <button type="button" className="btn sm" onClick={() => onOpenStock(rel.b)}>Open {rel.b}</button>
        </> : <>
          <button type="button" className="btn sm" onClick={() => onOpenSector(rel.a)}>{rel.a}</button>
          <button type="button" className="btn sm" onClick={() => onOpenSector(rel.b)}>{rel.b}</button>
        </>}
        {onAsk && <button type="button" className="btn sm ghost" onClick={() => onAsk(q)} title="A short AI explanation of this link (opens the advisor)">Ask AI why ›</button>}
      </div>
    </div>
  );
}
