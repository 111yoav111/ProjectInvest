// One sector: its index fund (vs the S&P 500), your exposure, the big companies
// in it, a data-only "index or a stock?" comparison, and sector news.
import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type Holding, type SectorDetail, type SectorMember, type StockSeries } from "../api";
import { phoneUi } from "../device";
import { axisDate, money, pct, tipDate, tone } from "../format";
import { QuoteBlock, RangeBar, timeOf } from "./StockPage";
import { extLink } from "../safe";
import { sectorShare, shareNote } from "../sectorShare";

const RANGES = ["1M", "6M", "1Y", "5Y"] as const;

export function SectorPage({ name, holdings, total, base, onBack, onOpenStock, onAsk }: {
  name: string; holdings: Holding[]; total: number; base: string;
  onBack: () => void; onOpenStock: (t: string) => void; onAsk?: (q: string) => void;
}) {
  const [d, setD] = useState<SectorDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.sector(name).then((x) => alive && setD(x)).catch((e) => alive && setErr((e as Error).message));
    return () => { alive = false; };
  }, [name]);

  const { mine, value: mineValue, share, unknown } = sectorShare(holdings, name, total);
  const etf = d?.etf_detail;
  const cur = etf?.currency ?? "USD";

  return (
    <div className="stock-page page-enter">
      <div className="stock-head">
        <button className="btn sm" onClick={onBack} aria-label="Back">← Back</button>
        <div style={{ minWidth: 0 }}>
          <div className="stock-title"><b>{name}</b></div>
          <div className="muted small">{d?.etf ? `Sector index: ${d.etf.ticker} · ${d.etf.name}` : d ? "No standard index fund for this group" : "Loading…"}</div>
        </div>
      </div>
      {err && <div className="err">{err}</div>}

      {/* ---------- the index ---------- */}
      {d?.etf && (
        <div className="card glow">
          <div className="muted small" style={{ marginBottom: 4 }}>{d.etf.ticker} · the sector in one fund</div>
          {etf?.quote ? <QuoteBlock q={etf.quote} cur={cur} /> : <div className="skeleton" style={{ height: 70 }} />}
          {etf?.range_52w && etf.quote && <RangeBar lo={etf.range_52w[0]} hi={etf.range_52w[1]} v={etf.quote.price} cur={cur} />}
        </div>
      )}
      {d?.etf && <CompareCard etf={d.etf.ticker} bench={d.benchmark?.ticker ?? "SPY"} />}

      {/* ---------- your exposure ---------- */}
      <div className="card">
        <h2>Your exposure</h2>
        {mine.length === 0 ? (
          <p className="muted small" style={{ margin: "6px 0 0" }}>You don't hold anything in {name}.</p>
        ) : (
          <>
            <p className="sub" style={{ margin: "4px 0 10px" }}>
              {money(mineValue, base)} · <b>{pct(total ? mineValue / total : null, false, 1)}</b> of your portfolio in {mine.length} holding{mine.length > 1 ? "s" : ""}
              {d?.etf && mine.some((h) => h.ticker === d.etf!.ticker) ? ` (incl. the index fund ${d.etf.ticker})` : ""}
            </p>
            <div className="movers">
              {mine.sort((a, b) => b.value - a.value).map((h) => (
                <button key={h.ticker} className="mover" onClick={() => onOpenStock(h.ticker)}>
                  <span className="tk">{h.ticker}</span>
                  <span className="muted small">{pct(h.weight, false, 1)} {phoneUi() ? "weight" : "of portfolio"}</span>
                  <span className={`r ${tone(h.change_pct)}`}>{pct(h.change_pct)}</span>
                  <span className={`r small ${tone(h.pl_pct)}`}>{h.pl_pct != null ? `${pct(h.pl_pct, true, 0)} total` : ""}</span>
                </button>
              ))}
            </div>
          </>
        )}
        {unknown.length > 0 && <p className="muted small" style={{ margin: "10px 0 0" }}>
          {unknown.length === 1 ? "1 holding has" : `${unknown.length} holdings have`} no sector yet, so your share can be higher: {unknown.join(", ")}.</p>}
      </div>

      {/* ---------- index or a stock? ---------- */}
      {d && d.etf && <IndexOrStock d={d} exposure={share} unknown={unknown} />}

      {/* ---------- companies ---------- */}
      {d && d.members.length > 0 && (
        <div className="card">
          <h2>Big companies in {name}</h2>
          <p className="sub" style={{ margin: "4px 0 10px" }}>Large, well-known names (examples, not the fund's exact holdings), plus yours. Sorted by 1-year return.</p>
          <div className="table-wrap">
            <table className="compact-table">
              <thead><tr><th>Stock</th><th>Today</th><th>3M</th><th>1Y</th><th title="Yearly volatility">Swing</th></tr></thead>
              <tbody>
                {[...d.members].sort((a, b) => (b.ret_1y ?? -9) - (a.ret_1y ?? -9)).map((m) => (
                  <tr key={m.ticker} className="click" onClick={() => onOpenStock(m.ticker)}>
                    <td><div className="tk"><button type="button" className="cell-link" aria-label={`Open ${m.ticker}`}>{m.ticker}</button>{mine.some((h) => h.ticker === m.ticker) && <span className="own">yours</span>}</div>
                      <div className="tk-name">{m.name}</div></td>
                    <td className={tone(m.change_pct)}>{pct(m.change_pct, true, 1)}</td>
                    <td className={tone(m.ret_3m)}>{pct(m.ret_3m, true, 0)}</td>
                    <td className={tone(m.ret_1y)}>{pct(m.ret_1y, true, 0)}</td>
                    <td className="muted">{pct(m.volatility, false, 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {!d && !err && <div className="card"><div className="skeleton" style={{ height: 160 }} /></div>}

      {/* ---------- news ---------- */}
      {d && d.news.length > 0 && (
        <div className="card">
          <h2>{name} news</h2>
          <div className="news">
            {d.news.map((n, i) => (
              <a key={i} {...extLink(n.url)}>
                <div>{n.title}</div>
                <div className="muted small">{[n.publisher, n.time ? timeOf(n.time) : null].filter(Boolean).join(" · ")} ↗</div>
              </a>
            ))}
          </div>
        </div>
      )}

      {onAsk && <button className="btn primary big" onClick={() => onAsk(d?.etf
        ? `Sector check: ${name}. Should I invest through the index fund ${d.etf.ticker} or in specific stocks? Compare them for my portfolio.`
        : `Sector check: ${name}. What matters for this sector now?`)}>
        ✦ Ask the advisor: index or a stock?
      </button>}
      {d && <p className="muted small" style={{ textAlign: "center" }}>Data: {d.source}. Not financial advice.</p>}
    </div>
  );
}

/** Facts only: how the index and single stocks compared. No recommendation. */
function IndexOrStock({ d, exposure, unknown }: { d: SectorDetail; exposure: number; unknown: string[] }) {
  const etf = d.etf_detail;
  const members = d.members.filter((m) => m.ticker !== d.etf?.ticker);
  const withY = members.filter((m) => m.ret_1y != null) as (SectorMember & { ret_1y: number })[];
  const vols = members.map((m) => m.volatility).filter((v): v is number => v != null).sort((a, b) => a - b);
  const medVol = vols.length ? vols[Math.floor(vols.length / 2)] : null;
  const best = withY.reduce<typeof withY[number] | null>((a, m) => (!a || m.ret_1y > a.ret_1y ? m : a), null);
  const worst = withY.reduce<typeof withY[number] | null>((a, m) => (!a || m.ret_1y < a.ret_1y ? m : a), null);
  const e1y = etf?.stats?.ret_1y ?? null;
  const beat = e1y != null ? withY.filter((m) => m.ret_1y > e1y).length : null;
  const b = d.benchmark;
  const rows: { k: string; v: string; t?: string; note: string }[] = [];
  // Within half a percentage point counts as "the same": no fake winner/loser.
  const vsMarket = (sec: number, mkt: number, period: string) => {
    const diff = sec - mkt;
    const tk = d.etf!.ticker;
    return Math.abs(diff) < 0.005
      ? { t: undefined, note: `${tk} did about the same as the S&P 500 over ${period}.` }
      : { t: tone(diff), note: `${tk} ${diff > 0 ? "beat" : "trailed"} the S&P 500 by ${pct(Math.abs(diff), false, 1)} over ${period}.` };
  };
  if (e1y != null && b?.ret_1y != null) rows.push({ k: "Sector vs the market · 1 year", v: `${pct(e1y, true, 0)} vs ${pct(b.ret_1y, true, 0)}`, ...vsMarket(e1y, b.ret_1y, "the year") });
  if (etf?.stats?.ret_3m != null && b?.ret_3m != null) rows.push({ k: "Sector vs the market · 3 months", v: `${pct(etf.stats.ret_3m, true, 0)} vs ${pct(b.ret_3m, true, 0)}`, ...vsMarket(etf.stats.ret_3m, b.ret_3m, "3 months") });
  if (etf?.stats?.volatility != null && medVol != null) rows.push({ k: "How much it swings · yearly", v: `${pct(etf.stats.volatility, false, 0)} vs ${pct(medVol, false, 0)}`,
    note: etf.stats.volatility < medVol * 0.9 ? `Index ${pct(etf.stats.volatility, false, 0)}, typical big stock ${pct(medVol, false, 0)}. ` + "The index moved less than a typical big company in it: spreading across many names smooths the ride." : `Index ${pct(etf.stats.volatility, false, 0)}, typical big stock ${pct(medVol, false, 0)}: about the same swing as one big company here.` });
  if (best && worst) rows.push({ k: "Picking one stock · 1 year", v: `${pct(worst.ret_1y, true, 0)} to ${pct(best.ret_1y, true, 0)}`,
    note: `Worst ${worst.ticker}, best ${best.ticker}: the upside and the risk of choosing one.` });
  if (beat != null && withY.length) rows.push({ k: "Beat the index · 1 year", v: `${beat} of ${withY.length}`, note: beat <= withY.length / 2 ? "Most of the big names did not beat the fund." : "Most of the big names beat the fund." });
  if (exposure > 0) rows.push({ k: "Already in your portfolio", v: pct(exposure, false, 1), t: exposure > 0.3 ? "down" : undefined,
    note: shareNote(exposure, unknown) });
  if (!rows.length) return null;
  return (
    <div className="card">
      <h2>Index or a stock?</h2>
      <p className="sub" style={{ margin: "4px 0 10px" }}>The facts from the data. You decide.</p>
      <div className="facts">
        {rows.map((r) => (
          <div key={r.k} className="fact">
            <div className="fact-head"><span>{r.k}</span><b className={r.t}>{r.v}</b></div>
            <div className="muted small">{r.note}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The sector fund vs the S&P 500, both starting at 0% (same period). */
function CompareCard({ etf, bench }: { etf: string; bench: string }) {
  const [range, setRange] = useState<(typeof RANGES)[number]>("1Y");
  const [a, setA] = useState<StockSeries | null>(null);
  const [b, setB] = useState<StockSeries | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setErr(null);
    Promise.all([api.stockSeries(etf, range), etf === bench ? Promise.resolve(null) : api.stockSeries(bench, range)])
      .then(([x, y]) => { if (alive) { setA(x); setB(y); } })
      .catch((e) => alive && setErr((e as Error).message));
    return () => { alive = false; };
  }, [etf, bench, range]);
  const data = useMemo(() => {
    if (!a || a.range !== range || (b && b.range !== range)) return [];   // never one range's line under another's label
    const day = (t: number) => Math.floor(t / 86400);
    const bMap = new Map((b?.points ?? []).map((p) => [day(p.t), p.p]));
    // both from the first day both have (the same period): a fund younger than the benchmark starts both later
    const first = b ? a.points.findIndex((p) => bMap.has(day(p.t))) : 0;
    if (first < 0) return [];
    const a0 = a.points[first]?.p, b0 = b ? bMap.get(day(a.points[first].t)) : undefined;
    let lastB: number | null = null;
    return a.points.slice(first).map((p) => {
      const bp = bMap.get(day(p.t));
      if (bp != null && b0) lastB = bp / b0 - 1;
      return { t: p.t, s: a0 ? p.p / a0 - 1 : null, m: lastB };
    });
  }, [a, b, range]);
  const last = data[data.length - 1];
  const span = data.length > 1 ? (last.t - data[0].t) / 86400 : 0;   // days shown: picks the axis label
  return (
    <div className="card">
      <div className="card-head">
        <div><h2>{etf} vs the S&P 500</h2>
          {last && <p className="sub" style={{ margin: 0 }}>Over {range}: <span className={tone(last.s)}>{etf} {pct(last.s, true, 1)}</span>
            {last.m != null && <> · <span className={tone(last.m)}>{bench} {pct(last.m, true, 1)}</span></>}</p>}
        </div>
        <div className="seg">{RANGES.map((r) => <button key={r} className={range === r ? "on" : ""} aria-pressed={range === r} onClick={() => setRange(r)}>{r}</button>)}</div>
      </div>
      {err ? <div className="err">{err}</div> : data.length < 2 ? <div className="skeleton" style={{ height: 200 }} /> : (
        <div style={{ height: 200 }}>
          <ResponsiveContainer>
            <LineChart data={data} margin={{ top: 6, right: 6, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tick={{ fill: "var(--muted)", fontSize: 11 }} tickLine={false}
                     axisLine={{ stroke: "var(--axis)" }} minTickGap={50}
                     tickFormatter={(t: number) => axisDate(t * 1000, span)} />
              <YAxis tick={{ fill: "var(--muted)", fontSize: 11 }} tickLine={false} axisLine={false} width={44}
                     tickFormatter={(v: number) => `${Math.round(v * 100)}%`} domain={["auto", "auto"]} />
              <Tooltip cursor={{ stroke: "var(--axis)" }} content={({ active, payload }) => active && payload?.length ? (
                <div className="chart-tip">
                  <div className="t">{tipDate((payload[0].payload as { t: number }).t * 1000)}</div>
                  {payload.map((x) => <div key={String(x.dataKey)} className="v">{x.dataKey === "s" ? etf : bench} {pct(x.value as number, true, 1)}</div>)}
                </div>) : null} />
              <Legend formatter={(v) => (v === "s" ? `${etf} (sector)` : `${bench} (market)`)} wrapperStyle={{ fontSize: 12, color: "var(--text-2)" }} />
              <Line dataKey="s" stroke="#3987e5" strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line dataKey="m" stroke="#a8a79f" strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

