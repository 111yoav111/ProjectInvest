// Planets (PC): a sector pulled out of its planet. Charts first: the sector against the S&P 500, its members' moves,
// where they sit from bearish to bullish, the next earnings days, and a few headlines. Little text.
import { useEffect, useMemo, useState } from "react";
import { Bar, BarChart, Cell, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type SectorDetail } from "../api";
import { shortDay } from "../format";
import table from "../sectors.json";
import type { Member, Series } from "./data";
import { capText, lean } from "./data";
import { sectorIndex } from "./layout";

const pct = (v: number | null | undefined) => (v == null ? "–" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);

export function SectorView({ name, members, series, mine, onOpenStock, onPick }: {
  name: string; members: Member[]; series: Series | null; mine: Set<string>;
  onOpenStock: (t: string) => void; onPick: (t: string) => void;
}) {
  const idx = useMemo(() => (series ? sectorIndex(series, members) : []), [series, members]);
  const last = [...idx].reverse().find((p) => p.sector != null);
  const moves = useMemo(() => {
    if (!series) return [];
    const r = members.map((m) => {
      const cs = series.c[m.t] ?? [];
      const f = cs.find((v) => v != null), l = [...cs].reverse().find((v) => v != null);
      return { t: m.t, v: f && l ? +((l / f - 1) * 100).toFixed(1) : null };
    }).filter((x): x is { t: string; v: number } => x.v != null).sort((a, b) => b.v - a.v);
    return r.length > 12 ? [...r.slice(0, 6), ...r.slice(-6)] : r;
  }, [series, members]);
  const scored = members.filter((m) => m.score != null);
  const events = members.filter((m) => m.earn).sort((a, b) => (a.earn! < b.earn! ? -1 : 1));
  const cap = members.reduce((a, m) => a + (m.cap ?? 0), 0);
  const known = name in (table as { sectors: Record<string, unknown> }).sectors;
  const [news, setNews] = useState<SectorDetail["news"] | null>(known ? null : []);
  useEffect(() => {
    if (!known) return;
    let alive = true;
    api.sector(name).then((d) => alive && setNews(d.news.slice(0, 4))).catch(() => alive && setNews([]));
    return () => { alive = false; };
  }, [name, known]);

  return (
    <div className="pl-sv">
      <header className="pl-sv-head">
        <h2>{name}</h2>
        <span className="muted">{members.length} stocks{cap ? ` · ${capText(cap)}` : ""}</span>
        {last && <span className="pl-pill"><b className={(last.sector ?? 0) >= (last.bench ?? 0) ? "up" : "down"}>{pct(last.sector)}</b> vs S&P 500 {pct(last.bench)}</span>}
      </header>

      {idx.length > 1 && (
        <figure className="pl-fig" aria-label={`${name} against the S&P 500`}>
          <figcaption>vs S&P 500 · {shortDay(idx[0].d)} – {shortDay(idx[idx.length - 1].d)}</figcaption>
          <ResponsiveContainer width="100%" height={170}>
            <LineChart data={idx} margin={{ top: 6, right: 8, bottom: 0, left: -18 }}>
              <XAxis dataKey="d" tickFormatter={(d: string) => shortDay(d)} minTickGap={40} tick={{ fill: "var(--muted)", fontSize: 11 }} stroke="var(--axis)" />
              <YAxis tickFormatter={(v: number) => `${v}%`} tick={{ fill: "var(--muted)", fontSize: 11 }} stroke="var(--axis)" width={52} />
              <Tooltip contentStyle={{ background: "var(--surface-2)", border: "1px solid var(--border)" }} labelFormatter={(d) => shortDay(String(d))}
                       formatter={(v) => pct(Number(v))} />
              <Line dataKey="bench" name="S&P 500" stroke="#898781" dot={false} strokeWidth={1.5} strokeDasharray="4 3" isAnimationActive={false} />
              <Line dataKey="sector" name={name} stroke="#9085e9" dot={false} strokeWidth={2.2} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </figure>
      )}

      {moves.length > 0 && (
        <figure className="pl-fig" aria-label="Biggest moves in the sector">
          <figcaption>Biggest moves · same window</figcaption>
          <ResponsiveContainer width="100%" height={Math.max(120, moves.length * 18)}>
            <BarChart data={moves} layout="vertical" margin={{ top: 0, right: 30, bottom: 0, left: 4 }}>
              <XAxis type="number" hide />
              <YAxis type="category" dataKey="t" width={64} interval={0} tick={{ fill: "var(--text-2)", fontSize: 11 }} stroke="none" />
              <Tooltip cursor={{ fill: "rgba(255,255,255,.04)" }} contentStyle={{ background: "var(--surface-2)", border: "1px solid var(--border)" }} formatter={(v) => pct(Number(v))} />
              <Bar dataKey="v" isAnimationActive={false} onClick={(d) => { const t = (d as { t?: string }).t; if (t) onPick(t); }} cursor="pointer">
                {moves.map((m) => <Cell key={m.t} fill={m.v >= 0 ? "var(--up)" : "var(--down)"} opacity={mine.has(m.t) ? 1 : 0.75} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </figure>
      )}

      {scored.length > 0 && (
        <figure className="pl-fig" aria-label="Where the sector's stocks sit from bearish to bullish">
          <figcaption>Bearish ← → Bullish</figcaption>
          <svg className="pl-strip" viewBox="-110 -16 220 32" role="img">
            <line x1={-100} x2={100} y1={0} y2={0} />
            <line x1={0} x2={0} y1={-12} y2={12} className="mid" />
            {scored.map((m, i) => (
              <circle key={m.t} cx={m.score! * 100} cy={((i * 7) % 5 - 2) * 4} r={mine.has(m.t) ? 3.4 : 2.6} className={mine.has(m.t) ? "mine" : ""}
                      onClick={() => onPick(m.t)}><title>{`${m.t}: ${lean(m.score)}`}</title></circle>
            ))}
          </svg>
        </figure>
      )}

      {events.length > 0 && (
        <figure className="pl-fig" aria-label="Earnings in the next three weeks">
          <figcaption>Earnings · next 3 weeks</figcaption>
          <ul className="pl-events">
            {events.slice(0, 12).map((m) => <li key={m.t}><span className="pl-date">{shortDay(m.earn)}</span><button type="button" className="risk-tk" onClick={() => onOpenStock(m.t)}>{m.t}</button></li>)}
            {events.length > 12 && <li className="muted small">+{events.length - 12} more</li>}
          </ul>
        </figure>
      )}

      {news === null ? <span className="skeleton" style={{ height: 60, display: "block" }} /> : news.length > 0 && (
        <ul className="pl-news">
          {news.map((h) => <li key={h.url}><a href={h.url} target="_blank" rel="noreferrer noopener">{h.title}</a>{h.publisher && <span className="muted small"> · {h.publisher}</span>}</li>)}
        </ul>
      )}
    </div>
  );
}
