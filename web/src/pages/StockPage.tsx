// One stock: price (incl. pre-market / after-hours), chart, your position,
// key numbers and news. Opened by tapping a holding (pie, legend, list) or a watchlist row.
import { memo, useEffect, useId, useMemo, useState } from "react";
import { Area, AreaChart, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, getBackend, ServerBackend, STOCK_RANGES, type PriceAlert, type ChartMark, type ChartMarks, type Holding, type StockCalendar, type StockDetail, type StockInsiders, type StockSeries, type ThesisCheck, type ThesisCondition, type ThesisInfo } from "../api";
import { confirmDeleteHolding, HoldingModal, Modal, TradesModal } from "../components/Modals";
import { axisDate, dayYear, localDay, money, paidPrice, pct, price, seriesChange, SESSION_NAME, shares, signedMoney, signedPrice, tipDate, tone, shortDay, withPrice } from "../format";
import { RangePicker } from "../components/RangePicker";
import { LevelsForm, LevelsText } from "../components/PriceLevels";
import { FamousFunds } from "../components/FamousFunds";
import { YearlyFigures } from "../components/YearlyFigures";
import { extLink } from "../safe";
import { GovContractsCard, LobbyingCard } from "../components/Influence";

const SESSION = SESSION_NAME;
const STATE = { open: "Market open", pre: "Pre-market", post: "After hours", night: "Night session", closed: "Market closed", "24h": "Trades 24/7" } as const;

export const timeOf = (t: number | null | undefined) =>
  t ? new Date(t * 1000).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" }) : "";

export function StockPage({ ticker, holding, base, onBack, onChanged, onAsk, onTiming, poll = 0 }: {
  ticker: string; holding: Holding | null; base: string; poll?: number;      // poll: counts the portfolio's refreshes
  onBack: () => void; onChanged: () => void; onAsk?: (question: string) => void; onTiming?: (ticker: string) => void;
}) {
  const [d, setD] = useState<StockDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [range, setRange] = useState<string>("1D");
  const [hover, setHover] = useState<Hover | null>(null);         // the point under the finger / mouse on the chart
  useEffect(() => setHover(null), [range, ticker]);
  // Optional chart markers (PC only): off by default, remembered per browser.
  const canMark = getBackend() instanceof ServerBackend;
  const intraday = range === "1D" || range === "5D";
  const [show, setShow] = useState<{ officials: boolean; insiders: boolean }>(() => {
    try { return { officials: false, insiders: false, ...JSON.parse(localStorage.getItem("pi_chart_marks") ?? "{}") }; } catch { return { officials: false, insiders: false }; }
  });
  const toggle = (g: "officials" | "insiders") => setShow((v) => {
    const n = { ...v, [g]: !v[g] };
    try { localStorage.setItem("pi_chart_marks", JSON.stringify(n)); } catch { /* private mode */ }
    return n;
  });
  const [marks, setMarks] = useState<ChartMarks | null>(null);
  const [merr, setMerr] = useState<string | null>(null);
  const wantMarks = canMark && (show.officials || show.insiders);
  useEffect(() => {
    if (!wantMarks) return;
    let alive = true, timer = 0;
    setMarks(null); setMerr(null);
    const tick = () => (getBackend() as ServerBackend).insidersMarks(ticker).then((r) => {
      if (!alive) return;
      setMarks(r); setMerr(r.gaps[0] ?? null);
      if (r.partial) timer = window.setTimeout(tick, 4000);            // reports still being read: marks keep arriving
    }).catch((e) => { if (alive) setMerr((e as Error).message); });
    tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [ticker, wantMarks]);
  const shown = useMemo(() => (!wantMarks || intraday ? [] : (marks?.marks ?? []).filter((m) => show[m.group])), [marks, show, wantMarks, intraday]);
  const [series, setSeries] = useState<StockSeries | null>(null);
  const [serr, setSerr] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [trades, setTrades] = useState(false);
  const [info, setInfo] = useState(false);
  const [watched, setWatched] = useState<boolean | null>(null);     // null = not known yet
  const [alert, setAlert] = useState<PriceAlert | null>(null);
  const [levelsOpen, setLevelsOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    api.watchlist().then((w) => alive && setWatched(w.some((x) => x.ticker === ticker))).catch(() => undefined);
    api.priceAlerts!().then((l) => alive && setAlert(l.find((a) => a.ticker === ticker) ?? null)).catch(() => undefined);
    return () => { alive = false; };
  }, [ticker]);
  async function toggleWatch() {
    const next = !watched;
    setWatched(next);
    try { await (next ? api.watch(ticker) : api.unwatch(ticker)); } catch { setWatched(!next); }
  }

  useEffect(() => {
    let alive = true;
    setD(null); setErr(null);
    api.stock(ticker).then((x) => alive && setD(x)).catch((e) => alive && setErr((e as Error).message));
    return () => { alive = false; };
  }, [ticker]);

  useEffect(() => {
    let alive = true;
    setSerr(null);
    api.stockSeries(ticker, range).then((x) => alive && setSeries(x)).catch((e) => alive && setSerr((e as Error).message));
    return () => { alive = false; };
  }, [ticker, range]);

  // A stock not held is not in the portfolio's refresh: its price is asked for on the same beat (one small request).
  useEffect(() => {
    if (!poll || holding || document.hidden) return;
    let alive = true;
    api.livePrices!([ticker]).then((r) => { if (alive) setD((x) => (x?.quote ? { ...x, quote: withPrice(x.quote, r[ticker]?.price) } : x)); }).catch(() => undefined);
    return () => { alive = false; };
  }, [poll]); // eslint-disable-line react-hooks/exhaustive-deps

  // Prefer the live quote from the portfolio (same refresh cycle as the dashboard).
  const q = holding
    ? { price: holding.price, change_pct: holding.change_pct, prev_close: holding.prev_close, market_state: holding.market_state ?? d?.quote?.market_state,
        market_time: holding.market_time ?? d?.quote?.market_time,
        ext: holding.ext_price != null && holding.ext_session
          ? { session: holding.ext_session, price: holding.ext_price, change_pct: holding.ext_change_pct ?? 0, time: d?.quote?.ext?.time ?? holding.ext_time ?? 0,
              source: d?.quote?.ext?.source, estimate: d?.quote?.ext?.estimate }
          : d?.quote?.ext ?? null }
    : d?.quote ?? null;
  const cur = d?.currency ?? holding?.currency ?? "USD";
  const open = !q?.market_state || q.market_state === "open" || q.market_state === "24h";

  async function remove() {
    if (!(await confirmDeleteHolding(ticker))) return;
    await api.deleteHolding(ticker);
    onChanged();
    onBack();
  }

  return (
    <div className="stock-page">
      <div className="stock-head">
        <button className="btn sm" onClick={onBack} aria-label="Back">← Back</button>
        <div style={{ minWidth: 0 }}>
          <div className="stock-title"><b>{ticker}</b> <span className="muted">{d?.name ?? holding?.name ?? ""}</span>
            {d && (d.about || d.profile) && <button className="info-btn" onClick={() => setInfo(true)} aria-label={`About ${ticker}`}>i</button>}</div>
          <div className="muted small">{[d?.exchange, d?.sector ?? holding?.sector, d?.industry].filter(Boolean).join(" · ")}</div>
        </div>
        {watched !== null && !holding && (
          <button className={`btn sm watch-btn ${watched ? "on" : ""}`} onClick={toggleWatch} aria-pressed={watched}>{watched ? "★ Watching" : "☆ Watch"}</button>
        )}
        {getBackend().setPriceAlert && (
          <button className="btn sm" onClick={() => setLevelsOpen((v) => !v)} aria-expanded={levelsOpen} title="Tell me when the price is under or over a level">
            Price alert{alert && (alert.below != null || alert.above != null) ? " ✓" : ""}</button>
        )}
      </div>
      {(levelsOpen || alert) && (
        <div className="stock-levels">
          {!levelsOpen && <><LevelsText a={alert} now={d?.quote?.price ?? holding?.price} currency={d?.currency ?? holding?.currency ?? "USD"} /></>}
          {levelsOpen && <LevelsForm ticker={ticker} a={alert} currency={d?.currency ?? holding?.currency ?? "USD"} onSaved={(a) => setAlert(a)} onClose={() => setLevelsOpen(false)} />}
        </div>
      )}
      {err && !d && !holding ? (
        <div className="card empty">
          <h2>No data for {ticker}</h2>
          <p>{err}</p>
          <p className="muted small">Check the symbol (London: VOD.L, Tel Aviv: .TA, crypto: BTC-USD), or search by company name.</p>
          <button className="btn primary" onClick={() => { window.location.hash = "#/search"; }}>Search</button>
        </div>
      ) : <>
      {err && <div className="err">{err}</div>}
      {d?.gaps?.length ? <div className="note">{d.gaps.join(" ")}</div> : null}

      {/* ---------- price ---------- */}
      <div className="card glow">
        {q ? (
          <QuoteBlock q={q} cur={cur} extNote={holding?.ext_change != null ? ` · your position ${signedMoney(holding.ext_change, base)}` : ""} />
        ) : !err && <div className="skeleton" style={{ height: holding?.ext_session ? 208 : 97 }} />}  {/* the quote's height (with the after-hours box when the portfolio says it is on): no jump */}
      </div>

      {/* ---------- chart ---------- */}
      <div className="card">
        <div className="chart-top">
          <RangePicker ranges={STOCK_RANGES} value={range} onChange={setRange} />
          {series && series.range === range && <ChartReadout s={series} range={range} hover={hover} />}
          {canMark && (
            <button className="btn sm full-chart-btn" onClick={() => { window.location.hash = `#/chart/${encodeURIComponent(ticker)}`; }}
                    title="Open the full chart: candles, indicators, drawings, compare">
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden><path d="M4 19V5M4 19h16M7 15l4-5 3 3 5-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
              Full chart
            </button>
          )}
        </div>
        {serr ? <div className="err">{serr}</div> : <PriceChart s={series && series.range === range ? series : null} range={range} marks={shown} onHover={setHover} />}
        {canMark && (
          <div className="chart-marks">
            <span className="muted small">Show on the chart:</span>
            {(["officials", "insiders"] as const).map((g) => (
              <button key={g} className={`chip ${show[g] ? "on" : ""}`} aria-pressed={show[g]} onClick={() => toggle(g)}
                      title={g === "officials" ? "Trades by members of Congress and executive-branch officials (this year and last)" : "Open-market buys and sells by the company's own officers and directors"}>
                {g === "officials" ? "Officials' trades" : "Company insiders' trades"}
                {show[g] && marks ? <span className="muted"> {marks.marks.filter((m) => m.group === g).length}</span> : null}
              </button>))}
            {(show.officials || show.insiders) && (intraday
              ? <span className="muted small">Pick 1M or longer to see them.</span>
              : <span className="muted small"><span className="up">▲</span> bought · <span className="down">▼</span> sold · filled = officials, outline = insiders · placed on the trade day; hover for who and when it was reported{marks?.partial ? " · still reading reports…" : ""}</span>)}
            {merr && <span className="muted small">{merr}</span>}
          </div>
        )}
      </div>

      {getBackend().insidersSummary && <InsidersBox ticker={ticker} />}

      {/* ---------- your position ---------- */}
      {holding && (
        <div className="card">
          <h2>Your position</h2>
          <div className="kv">
            <KV k="Value" v={money(holding.value, base)} />
            <KV k="Weight" v={pct(holding.weight, false, 1)} />
            <KV k="Shares" v={shares(holding.shares)} />
            <KV k="Avg cost" v={paidPrice(holding.avg_cost, holding.currency)} />
            <KV k={open ? "Today" : "Last session"} v={`${signedMoney(holding.day_change, base)} ${holding.day_change_pct != null ? `(${pct(holding.day_change_pct)})` : ""}`} t={tone(holding.day_change)} />
            {holding.ext_change != null && <KV k={SESSION[holding.ext_session ?? "post"]} v={signedMoney(holding.ext_change, base)} t={tone(holding.ext_change)} />}
            <KV k="Total P/L" v={`${signedMoney(holding.pl, base)} ${holding.pl_pct != null ? `(${pct(holding.pl_pct)})` : ""}`} t={tone(holding.pl)} />
            <KV k="Since" v={shortDay(holding.first_date, true) || "—"} />
          </div>
          <div className="row" style={{ marginTop: 12, flexWrap: "wrap" }}>
            <button className="btn" onClick={() => setEditing(true)}>Edit</button>
            <button className="btn" onClick={() => setTrades(true)}>Trades</button>
            <button className="btn danger" onClick={remove}>Remove</button>
          </div>
        </div>
      )}

      {holding && getBackend().thesis && <ThesisPanel ticker={ticker} />}

      {/* ---------- key numbers ---------- */}
      {d && (
        <div className="card">
          <h2>Key numbers</h2>
          <CalendarTiles ticker={ticker} cur={cur} />
          <div className="kv">
            {d.day?.low != null && d.day?.high != null && <KV k="Day range" v={`${price(d.day.low, cur)} – ${price(d.day.high, cur)}`} />}
            {d.day?.volume != null && <KV k="Volume" v={compact(d.day.volume)} />}
            {d.stats && <>
              <KV k="1 month" v={pct(d.stats.ret_1m, true, 1)} t={tone(d.stats.ret_1m)} />
              <KV k="3 months" v={pct(d.stats.ret_3m, true, 1)} t={tone(d.stats.ret_3m)} />
              <KV k="1 year" v={pct(d.stats.ret_1y, true, 1)} t={tone(d.stats.ret_1y)} />
              <KV k="From 52w high" v={pct(d.stats.off_high, true, 1)} t={tone(d.stats.off_high)} />
              <KV k="Volatility (yearly)" v={pct(d.stats.volatility, false, 0)} />
            </>}
            {d.fundamentals && <>
              {d.fundamentals.market_cap && <KV k="Market cap" v={price(1, cur).replace(/[\d.,]+/, d.fundamentals.market_cap)} />}
              {d.fundamentals.pe_ttm != null && <KV k="P/E" v={d.fundamentals.pe_ttm.toFixed(1)} />}
              {d.fundamentals.pe_fwd != null && <KV k="Forward P/E" v={d.fundamentals.pe_fwd.toFixed(1)} />}
              {d.fundamentals.dividend_yield_pct != null && <KV k="Dividend yield" v={`${d.fundamentals.dividend_yield_pct.toFixed(2)}%`} />}
              {d.fundamentals.beta != null && <KV k="Beta" v={d.fundamentals.beta.toFixed(2)} />}
            </>}
            {d.analysts?.target_mean != null && (
              <KV k={`Analyst target${d.analysts.n ? ` (${d.analysts.n})` : ""}`}
                  v={`${price(d.analysts.target_mean, cur)} ${d.analysts.upside_pct != null ? `(${pct(d.analysts.upside_pct, true, 0)})` : ""}`} />
            )}
          </div>
          {d.range_52w && q && <RangeBar lo={d.range_52w[0]} hi={d.range_52w[1]} v={q.price} cur={cur} />}
          <FamousFunds ticker={ticker} />
          {d.fundamentals?.about && <p className="small muted" style={{ marginTop: 12 }}>{d.fundamentals.about}</p>}
        </div>
      )}

      {d && <Analysis d={d} cur={cur} />}

      {/* ---------- news ---------- */}
      {d && d.news.length > 0 && (
        <div className="card">
          <h2>Latest news</h2>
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

      {d && d.kind === "stock" && d.name && d.name !== ticker && <>
        <GovContractsCard ticker={ticker} name={d.name} />
        <LobbyingCard ticker={ticker} name={d.name} />
      </>}

      {onTiming && (
        <button className="btn big" onClick={() => onTiming(ticker)}>◷ Time of day: when is {ticker} usually at its low?</button>
      )}
      {onAsk && (
        <button className="btn primary big" onClick={() => onAsk(`Full scan: ${ticker}`)}>
          ✦ Ask the advisor about {ticker}
        </button>
      )}
      {d && <p className="muted small" style={{ textAlign: "center" }}>Data: {d.source}. Not financial advice.</p>}

      </>}
      {info && d && <AboutSheet d={d} onClose={() => setInfo(false)} />}
      {editing && holding && <HoldingModal base={base} edit={holding} onClose={() => setEditing(false)} onSaved={onChanged} />}
      {trades && holding && <TradesModal holding={holding} onClose={() => setTrades(false)} onChanged={onChanged} />}
    </div>
  );
}

/** ⓘ: what the company does + basic profile. */
function AboutSheet({ d, onClose }: { d: StockDetail; onClose: () => void }) {
  const p = d.profile;
  return (
    <Modal title={`About ${d.name}`} onClose={onClose}>
      <div className="muted small" style={{ marginBottom: 10 }}>{[d.ticker, d.exchange, d.sector, d.industry].filter(Boolean).join(" · ")}</div>
      {d.about ? <p className="about-text">{d.about.summary}</p> : <p className="muted">No description available.</p>}
      {p && (p.country || p.employees || p.website) && (
        <div className="kv" style={{ marginTop: 6 }}>
          {p.country && <KV k="Country" v={p.country} />}
          {p.employees != null && <KV k="Employees" v={p.employees.toLocaleString()} />}
          {p.website && /^https?:\/\//.test(p.website) && <div className="kv-item"><div className="muted small">Website</div>
            <a {...extLink(p.website)}>{p.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")} ↗</a></div>}
        </div>
      )}
      {d.about?.url && <p className="small muted" style={{ marginTop: 12 }}>Source: <a {...extLink(d.about.url)}>{d.about.source} ↗</a></p>}
      <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  );
}

const RSI_NOTE = (r: number) => (r >= 70 ? "high: rose fast recently" : r <= 30 ? "low: fell fast recently" : "neutral");
const TREND = { up: "Uptrend", down: "Downtrend", mixed: "Mixed" } as const;
const TREND_NOTE = { up: "price above its 50-day average, which is above the 200-day", down: "price below its 50-day average, which is below the 200-day", mixed: "the averages disagree" } as const;

/** Facts for analysis: trend, analysts (when available), financial health. No opinion. */
function Analysis({ d, cur }: { d: StockDetail; cur: string }) {
  const t = d.technicals, a = d.analysts, f = d.fundamentals;
  const mix = a?.mix;
  const total = mix ? mix.strong_buy + mix.buy + mix.hold + mix.sell + mix.strong_sell : 0;
  const hasHealth = f && [f.rev_growth, f.op_margin, f.net_margin, f.debt_to_equity, f.free_cash_flow].some((x) => x != null);
  if (!t && !mix && !hasHealth && !getBackend().stockFinancials) return null;
  return (
    <div className="card">
      <h2>Analysis</h2>
      {t && t.trend && (
        <div className="an-block">
          <div className="an-head">Trend <b className={t.trend === "up" ? "up" : t.trend === "down" ? "down" : ""}>{TREND[t.trend]}</b></div>
          <div className="muted small">{TREND_NOTE[t.trend]}</div>
          <div className="kv">
            <KV k="vs 50-day average" v={`${pct(t.vs_sma50, true, 1)}${t.sma50 ? ` (${price(t.sma50, cur)})` : ""}`} t={tone(t.vs_sma50)} />
            <KV k="vs 200-day average" v={`${pct(t.vs_sma200, true, 1)}${t.sma200 ? ` (${price(t.sma200, cur)})` : ""}`} t={tone(t.vs_sma200)} />
            {t.rsi14 != null && <KV k="RSI (14 days)" v={`${Math.round(t.rsi14)} · ${RSI_NOTE(t.rsi14)}`} />}
          </div>
        </div>
      )}
      {mix && total > 0 && (
        <div className="an-block">
          <div className="an-head">Analysts <b>{total} ratings{a?.rating ? ` · ${a.rating.replace("_", " ")}` : ""}</b></div>
          <div className="mix-bar" role="img" aria-label="Analyst ratings">
            {([["strong_buy", "#1c5cab", "Strong buy"], ["buy", "#5598e7", "Buy"], ["hold", "#5f5e5a", "Hold"], ["sell", "#e66767", "Sell"], ["strong_sell", "#b52f2f", "Strong sell"]] as const)
              .filter(([k]) => mix[k] > 0).map(([k, c, l]) => (
                <div key={k} style={{ flex: mix[k], background: c }} title={`${l}: ${mix[k]}`} />))}
          </div>
          <div className="mix-legend small muted">
            <span>Buy {mix.strong_buy + mix.buy}</span><span>Hold {mix.hold}</span><span>Sell {mix.sell + mix.strong_sell}</span>
          </div>
          {a?.target_mean != null && <div className="kv"><KV k="Average target" v={`${price(a.target_mean, cur)} (${pct(a.upside_pct, true, 0)})`} t={tone(a.upside_pct)} /></div>}
          {a?.recent && a.recent.length > 0 && (
            <div className="recent small">
              {a.recent.map((r, i) => <div key={i}><span className="muted">{r.date}</span> {r.firm}: {r.action === "up" ? "upgrade" : r.action === "down" ? "downgrade" : r.action === "init" ? "new coverage" : "reiterated"}{r.grade ? ` → ${r.grade}` : ""}</div>)}
            </div>
          )}
        </div>
      )}
      {!mix && d.kind === "stock" && <p className="muted small" style={{ marginTop: 10 }}>Analyst ratings didn't load this time; reopen the page to try again.</p>}
      {hasHealth && (
        <div className="an-block">
          <div className="an-head">Financial health</div>
          <div className="kv">
            {f!.rev_growth != null && <KV k="Revenue growth (y/y)" v={pct(f!.rev_growth, true, 1)} t={tone(f!.rev_growth)} />}
            {f!.op_margin != null && <KV k="Operating margin" v={pct(f!.op_margin, false, 1)} t={f!.op_margin < 0 ? "down" : undefined} />}
            {f!.net_margin != null && <KV k="Net margin" v={pct(f!.net_margin, false, 1)} t={f!.net_margin < 0 ? "down" : undefined} />}
            {f!.debt_to_equity != null && <KV k="Debt / equity" v={`${Math.round(f!.debt_to_equity)}%`} />}
            {f!.free_cash_flow && <KV k="Free cash flow" v={`${cur} ${f!.free_cash_flow}`} />}
          </div>
        </div>
      )}
      <YearlyFigures ticker={d.ticker} />
    </div>
  );
}

type Q = NonNullable<StockDetail["quote"]>;
/** Price, change, market status and a clearly labeled pre-market / after-hours box. */
export function QuoteBlock({ q, cur, extNote = "" }: { q: Q; cur: string; extNote?: string }) {
  const open = !q.market_state || q.market_state === "open" || q.market_state === "24h";
  return (
    <>
      <div className="stock-price">{price(q.price, cur)}</div>
      <div className={tone(q.change_pct)} style={{ fontSize: 15 }}>
        {pct(q.change_pct)}{q.prev_close ? ` (${signedPrice(q.price - q.prev_close, cur)})` : ""}{" "}
        <span className="muted">{open ? "today" : "last session"}</span>
      </div>
      {q.market_state && (
        <div className="market-line"><span className={`dot-live ${open ? "" : "stale"}`} />
          {STATE[q.market_state]}{!open && q.market_time ? ` · last close ${timeOf(q.market_time)}` : ""}</div>
      )}
      {q.ext && (
        <div className={`ext-box ${tone(q.ext.change_pct)}`}>
          <div className="ext-label">{SESSION[q.ext.session]}{q.ext.time ? ` · ${timeOf(q.ext.time)}` : ""}{q.ext.source ? ` · via ${q.ext.source}${q.ext.estimate ? " (estimate)" : ""}` : ""}</div>
          <div className="ext-row">
            <span className="ext-price">{price(q.ext.price, cur)}</span>
            <span>{pct(q.ext.change_pct)} ({signedPrice(q.ext.price - q.price, cur)})</span>
          </div>
          <div className="muted small">vs the last close {price(q.price, cur)}{extNote}</div>
        </div>
      )}
    </>
  );
}

export function KV({ k, v, t }: { k: string; v: string; t?: string }) {
  return <div className="kv-item"><div className="muted small">{k}</div><div className={t}>{v}</div></div>;
}

/** The next earnings day and the dividend, as two small tiles (loaded after the page: it never waits for them). */
function CalendarTiles({ ticker, cur }: { ticker: string; cur: string }) {
  const [c, setC] = useState<StockCalendar | null>(null);
  useEffect(() => {
    let live = true;
    setC(null);
    api.stockCalendar(ticker).then((x) => { if (live) setC(x); }).catch(() => undefined);
    return () => { live = false; };
  }, [ticker]);
  const e = c?.earnings, dv = c?.dividends;
  if (!e?.next && !dv) return null;
  return (
    <div className="cal-tiles">
      {e?.next && (
        <div className="cal-tile" title={e.last ? `Last: ${dayYear(e.last)}` : undefined}>
          <span className="muted small">Earnings</span>
          <b>{dayYear(e.next)}</b>
          <span className="muted small">{e.in_days === 0 ? "today" : e.in_days === 1 ? "tomorrow" : `in ${e.in_days} days`}</span>
        </div>)}
      {dv && (
        <div className="cal-tile">
          <span className="muted small">Dividend{dv.yield_pct != null ? ` · ${dv.yield_pct.toFixed(2)}%` : ""}</span>
          <b>{dv.rate != null ? `${price(dv.rate, cur)}/yr` : dv.last ? price(dv.last.amount, cur) : "—"}</b>
          <span className="muted small">{dv.ex_date ? `ex ${dayYear(dv.ex_date)}` : dv.last?.date ? `last ${dayYear(dv.last.date)}` : ""}
            {dv.pay_date ? ` · ${dv.pay_date > localDay() ? "pays" : "paid"} ${dayYear(dv.pay_date)}` : ""}</span>
        </div>)}
    </div>
  );
}

export function compact(n: number) {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

/** Where today's price sits between the 52-week low and high. */
export function RangeBar({ lo, hi, v, cur }: { lo: number; hi: number; v: number; cur: string }) {
  const p = hi > lo ? Math.min(1, Math.max(0, (v - lo) / (hi - lo))) : 0.5;
  return (
    <div style={{ marginTop: 14 }}>
      <div className="muted small" style={{ marginBottom: 6 }}>52-week range</div>
      <div className="range-bar"><div className="range-fill" style={{ width: `${p * 100}%` }} /><div className="range-dot" style={{ left: `${p * 100}%` }} /></div>
      <div className="row small muted" style={{ justifyContent: "space-between", marginTop: 4 }}>
        <span style={{ flex: "none" }}>{price(lo, cur)}</span><span style={{ flex: "none" }}>{price(hi, cur)}</span>
      </div>
    </div>
  );
}

const usdShort = (v: number) => v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}K` : `$${Math.round(v)}`;
/** "Officials bought · 2 trades · A, B · $16K–$65K · reported 2026-03-20 (18 days later)" */
function markText(m: ChartMark): string {
  const amt = m.min <= 0 ? "" : m.group === "insiders" || m.max <= m.min ? ` · ${m.open_ended ? "over " : ""}${usdShort(m.min)}` : ` · ${usdShort(m.min)}–${usdShort(m.max)}${m.open_ended ? "+" : ""}`;
  const days = m.reported ? Math.round((Date.parse(m.reported) - Date.parse(m.date)) / 864e5) : null;
  const rep = m.reported ? ` · reported ${m.reported}${days != null && days >= 0 ? ` (${days} days later)` : ""}` : "";
  const who = m.who.join(", ") + (m.n > m.who.length ? "…" : "");
  return `${m.n > 1 ? `${m.n} trades · ` : ""}${who}${amt}${rep}`;
}

type Row = { t: number; reg: number | null; ext: number | null; p: number; marks?: ChartMark[] };
type Hover = { t: number; p: number };

/**
 * Above the chart: the change over the range shown; while a point is touched or hovered, that point instead: its
 * date, price and change since the range began ("16 Jun 2026 · $382.81 · +157.18% +$233.96").
 */
function ChartReadout({ s, range, hover }: { s: StockSeries; range: string; hover: Hover | null }) {
  const reg = s.points.filter((x) => !x.ext);
  const base = range === "1D" && s.prev_close ? s.prev_close : reg[0]?.p;
  if (!hover || !base) {
    const c = seriesChange(s);
    return c == null ? null : <span className="range-change"><b className={tone(c)}>{pct(c)}</b> <span className="muted small">{range}</span></span>;
  }
  const d = hover.p - base, intraday = s.points.length > 1 && s.points[1].t - s.points[0].t < 43200;
  return (
    <span className="range-change hovering" aria-live="polite">
      <span className="muted small">{tipDate(hover.t * 1000, intraday)}</span>
      <b>{price(hover.p, s.currency)}</b>
      <span className={tone(d)}>{pct(d / base)} {signedPrice(d, s.currency)}</span>
    </span>
  );
}
/** Triangle marker: up = bought (below the line), down = sold (above it); filled = officials, outline = insiders. */
function MarkShape({ cx, cy, side, group, n }: { cx?: number; cy?: number; side: "buy" | "sell"; group: string; n: number }) {
  if (cx == null || cy == null) return null;
  const r = Math.min(7, 4 + Math.log2(Math.max(1, n))), col = side === "buy" ? "#0ca30c" : "#e66767";
  const y = side === "buy" ? cy + 11 : cy - 11, d = side === "buy" ? -1 : 1;      // tip points at the line
  const pts = `${cx},${y + d * r} ${cx - r},${y - d * r * 0.8} ${cx + r},${y - d * r * 0.8}`;
  return <polygon points={pts} fill={group === "officials" ? col : "var(--surface)"} stroke={col} strokeWidth={1.5} opacity={0.95} />;
}

const NO_MARKS: ChartMark[] = [];
// memo: moving over the chart updates the page (the readout), never this chart itself
export const PriceChart = memo(function PriceChart({ s, range, marks = NO_MARKS, onHover }: { s: StockSeries | null; range: string; marks?: ChartMark[];
                                                                 onHover?: (h: Hover | null) => void }) {
  const data = useMemo(() => {
    const rows: Row[] = (s?.points ?? []).map((x) => ({ t: x.t, reg: x.ext ? null : x.p, ext: x.ext ? x.p : null as number | null, p: x.p }));
    // Bridge regular and extended-hours segments so the line is continuous.
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].ext != null && rows[i - 1].reg != null) rows[i - 1].ext = rows[i - 1].reg;
      if (rows[i].reg != null && rows[i - 1].ext != null && rows[i - 1].reg == null) rows[i].ext = rows[i].reg;
    }
    // Put each mark on the nearest bar (weekly bars on 5Y gather a week's trades), if it is inside the range.
    if (marks.length && rows.length > 1) {
      const step = (rows[rows.length - 1].t - rows[0].t) / (rows.length - 1);
      for (const m of marks) {
        const t = Date.parse(`${m.date}T16:00:00Z`) / 1000;
        if (!Number.isFinite(t) || t < rows[0].t - step || t > rows[rows.length - 1].t + step) continue;
        let lo = 0, hi = rows.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid].t < t) lo = mid + 1; else hi = mid; }
        const i = lo > 0 && Math.abs(rows[lo - 1].t - t) <= Math.abs(rows[lo].t - t) ? lo - 1 : lo;
        (rows[i].marks ??= []).push(m);
      }
    }
    return rows;
  }, [s, marks]);
  const dots = useMemo(() => data.flatMap((r) => {
    if (!r.marks) return [];
    const by = new Map<string, { t: number; p: number; side: "buy" | "sell"; group: string; n: number }>();
    for (const m of r.marks) {
      const k = `${m.group}|${m.side}`, d = by.get(k);
      if (d) d.n += m.n; else by.set(k, { t: r.t, p: r.p, side: m.side, group: m.group, n: m.n });
    }
    return [...by.values()];
  }), [data]);
  if (!s) return <div className="skeleton" style={{ height: 220 }} />;
  if (data.length < 2) return <div className="muted small" style={{ height: 220 }}>No chart data for this range.</div>;
  const first = s.prev_close ?? data[0].p;
  const last = data[data.length - 1].p;
  const color = last >= first ? "#0ca30c" : "#e66767";
  // Labels follow the time actually shown ("Nov 2025", never "Nov 25"); bars closer than a day are intraday.
  const span = data.length > 1 ? (data[data.length - 1].t - data[0].t) / 86400 : 0;
  const intraday = data.length > 1 && (data[1].t - data[0].t) < 86400 / 2;
  const fmt = (t: number) => axisDate(t * 1000, span);
  // the range's high and low, labelled small at their points (regular session only)
  let hi: Row | null = null, lo: Row | null = null;
  for (const r of data) if (r.reg != null) { if (!hi || r.p > hi.p) hi = r; if (!lo || r.p < lo.p) lo = r; }
  const tag = (v: number) => (Math.abs(v) >= 1000 ? v.toFixed(0) : v.toFixed(2));
  // A price that moved 20x or more over the range (a collapse, reverse splits) would leave everything after the move
  // as a flat line at the bottom: such a range is drawn on a log scale, with ticks at 1, 2, 5 x 10^n, and says so.
  let pmin = Infinity, pmax = -Infinity;
  for (const r of data) if (r.p > 0) { pmin = Math.min(pmin, r.p); pmax = Math.max(pmax, r.p); }
  const log = pmin > 0 && pmax / pmin >= 20;
  const logTicks: number[] = [];
  if (log) for (let e = Math.floor(Math.log10(pmin)); e <= Math.ceil(Math.log10(pmax)); e++)
    for (const m of [1, 2, 5]) { const v = m * 10 ** e; if (v >= pmin * 0.8 && v <= pmax * 1.25) logTicks.push(v); }
  const pick = (st: unknown) => {
    const x = st as { activeTooltipIndex?: number | string | null; activeLabel?: number | string } | null;
    const i = x?.activeTooltipIndex != null ? Number(x.activeTooltipIndex) : -1;
    const r = i >= 0 && i < data.length ? data[i] : data.find((d) => d.t === Number(x?.activeLabel));
    onHover?.(r ? { t: r.t, p: r.p } : null);
  };
  return (
    <>
    <div style={{ height: 220 }}>
      <ResponsiveContainer>
        <AreaChart data={data} margin={{ top: 18, right: 4, bottom: 4, left: 0 }} onMouseMove={pick} onMouseLeave={() => onHover?.(null)}
                   onTouchMove={pick} onTouchEnd={() => onHover?.(null)}>
          <defs>
            <linearGradient id="sp" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.16} /><stop offset="100%" stopColor={color} stopOpacity={0.01} />
            </linearGradient>
          </defs>
          <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickFormatter={fmt} tick={{ fill: "var(--muted)", fontSize: 11 }}
                 tickLine={false} axisLine={{ stroke: "var(--axis)" }} minTickGap={50} scale="time" />
          <YAxis domain={log ? [pmin * 0.8, pmax * 1.25] : ["auto", "auto"]} scale={log ? "log" : "auto"} ticks={log ? logTicks : undefined}
                 allowDataOverflow={log} tick={{ fill: "var(--muted)", fontSize: 11 }} tickLine={false} axisLine={false} width={56}
                 tickFormatter={(v: number) => (Math.abs(v) >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : v >= 1 ? String(+v.toFixed(2)) : v.toFixed(2))} />
          {/* where the range began (1D: the previous close), dotted */}
          <ReferenceLine y={first} stroke="var(--muted)" strokeOpacity={0.6} strokeDasharray="2 4" />
          {hi && lo && hi !== lo && <>
            <ReferenceDot x={hi.t} y={hi.p} r={0} label={{ value: tag(hi.p), position: "top", fill: "var(--text-2)", fontSize: 11 }} />
            <ReferenceDot x={lo.t} y={lo.p} r={0} label={{ value: tag(lo.p), position: "bottom", fill: "var(--text-2)", fontSize: 11 }} />
          </>}
          {/* the point's numbers are above the chart: the box only explains insider / official marks */}
          <Tooltip cursor={{ stroke: "var(--text-2)", strokeWidth: 1 }} content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const row = payload[0].payload as Row;
            if (!row.marks?.length) return null;
            return (
              <div className="chart-tip">
                <div className="t">{tipDate(row.t * 1000, intraday)}{!intraday && data.length > 1 && data[1].t - data[0].t > 5 * 86400 ? <span className="muted"> (week)</span> : null}
                  {row.reg == null && range === "1D" ? " · extended hours" : ""}</div>
                <div className="v">{price(row.p, s.currency)}</div>
                {row.marks?.slice(0, 6).map((m, i) => (
                  <div key={i} className="mark-line"><b className={m.side === "buy" ? "up" : "down"}>{m.group === "officials" ? "Officials" : "Insiders"} {m.side === "buy" ? "bought" : "sold"}</b> · {markText(m)}</div>))}
                {row.marks && row.marks.length > 6 && <div className="mark-line muted">and {row.marks.length - 6} more</div>}
              </div>
            );
          }} />
          <Area type="monotone" dataKey="reg" stroke={color} strokeWidth={2} fill="url(#sp)" dot={false} connectNulls={false} isAnimationActive={false}
                baseValue={log ? "dataMin" : undefined}
                activeDot={{ r: 4.5, fill: color, stroke: "var(--page)", strokeWidth: 2 }} />
          <Area type="monotone" dataKey="ext" stroke={color} strokeOpacity={0.45} strokeWidth={2} fill="none" dot={false} connectNulls={false} isAnimationActive={false} />
          {dots.map((d) => <ReferenceDot key={`${d.t}${d.group}${d.side}`} x={d.t} y={d.p} ifOverflow="extendDomain"
            shape={(p: { cx?: number; cy?: number }) => <MarkShape cx={p.cx} cy={p.cy} side={d.side} group={d.group} n={d.n} />} />)}
        </AreaChart>
      </ResponsiveContainer>
    </div>
    {range === "1D" && <div className="muted small" style={{ marginTop: 6 }}>Faded line = pre-market / after hours · dashed = previous close</div>}
    {log && <div className="muted small" style={{ marginTop: 6 }}>Log scale · the price moved {Math.round(pmax / pmin).toLocaleString("en-US")}x in this range (adjusted for splits)</div>}
    </>
  );
});

// ---------------------------------------------------------------- insiders & officials on this stock (PC server, and the phone itself)
const compactUsd = (v: number) => v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}K` : `$${Math.round(v)}`;

function SideBar({ label, w, unit }: { label: string; w: StockInsiders["insiders"]["d90"]; unit: string }) {
  const total = w.buys + w.sells;
  return (
    <div className="ib-row">
      <span className="muted small">{label}</span>
      {total === 0 ? <span className="muted small">no buys or sells</span> : (
        <>
          <span className="ib-bar"><i className="b" style={{ width: `${(w.buys / total) * 100}%` }} /><i className="s" style={{ width: `${(w.sells / total) * 100}%` }} /></span>
          <span className="small"><span className="up">{w.buys} buys</span>{w.buy_amount > 0 ? <span className="muted"> {unit}{compactUsd(w.buy_amount)}</span> : null}
            {" · "}<span className="down">{w.sells} sells</span>{w.sell_amount > 0 ? <span className="muted"> {unit}{compactUsd(w.sell_amount)}</span> : null}</span>
        </>)}
    </div>
  );
}

function InsidersBox({ ticker }: { ticker: string }) {
  const [d, setD] = useState<StockInsiders | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let alive = true, timer = 0;
    setD(null); setErr(false);
    const tick = () => getBackend().insidersSummary!(ticker).then((r) => {
      if (!alive) return;
      setD(r);
      if (r.partial) timer = window.setTimeout(tick, 4000);            // reports still being read: keep filling in
    }).catch(() => { if (alive) setErr(true); });
    tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [ticker]);
  if (err) return null;
  const w12 = d?.insiders.d365;
  const noInsiders = !!d && !w12?.buys && !w12?.sells && d.gaps.some((g) => /^(Company insiders|Insider trades)\b.*did not load/.test(g));
  return (
    <div className="card">
      <div className="card-head">
        <div><h2>Insiders & officials</h2>
          <p className="sub" style={{ margin: 0 }}>Who with inside knowledge or political power bought or sold {ticker}{d?.partial ? " · still reading reports…" : ""}</p></div>
        <a className="btn sm" href={`#/insiders/company/${encodeURIComponent(ticker)}`}>See all</a>
      </div>
      {!d ? <div className="skeleton" style={{ height: 120 }} /> : (
        <>
          <div className="ib-cols">
            <div>
              <h3 className="small" style={{ margin: "0 0 4px" }}>Company insiders <span className="muted" style={{ fontWeight: 400 }}>open-market trades only</span></h3>
              {noInsiders ? <p className="small muted" style={{ margin: "0 0 6px" }}>Company insiders did not load this time, so nothing is known here.</p> : <>
                <p className="small" style={{ margin: "0 0 6px" }}>{d.insiders.line}</p>
                <SideBar label="90 days" w={d.insiders.d90} unit="" />
                <SideBar label="12 months" w={d.insiders.d365} unit="" />
              </>}
            </div>
            <div>
              <h3 className="small" style={{ margin: "0 0 4px" }}>Officials <span className="muted" style={{ fontWeight: 400 }}>Congress and executive branch</span></h3>
              <p className="small" style={{ margin: "0 0 6px" }}>{d.officials.line}</p>
              <SideBar label="90 days" w={d.officials.d90} unit="at least " />
              <SideBar label="12 months" w={d.officials.d365} unit="at least " />
            </div>
          </div>
          {d.notable.length > 0 && (
            <>
              <h3 className="small" style={{ margin: "14px 0 4px" }}>Worth a look</h3>
              <div className="table-wrap"><table className="compact-table ib-table">
                <tbody>{d.notable.map((n, i) => (
                  <tr key={i}>
                    <td className="small">{n.n > 1 && n.first !== n.date ? `${shortDay(n.first)} to ${shortDay(n.date, true)}` : shortDay(n.date, true)}</td>
                    <td><b>{n.who}</b> <span className="muted small">{n.group === "official" ? n.role : (n.role ?? "").replace("Chief Executive Officer", "CEO").replace("Chief Financial Officer", "CFO").replace("Chief Operating Officer", "COO")}</span></td>
                    <td><span className={`side ${n.side}`}>{n.side === "buy" ? "bought" : "sold"}</span>{n.n > 1 ? <span className="muted small"> ×{n.n}</span> : null}</td>
                    <td className="small">{!n.amount ? "" : n.group === "official" && n.amount_max && n.amount_max > n.amount ? `${compactUsd(n.amount)}–${compactUsd(n.amount_max)}${n.open_ended ? "+" : ""}` : n.group === "official" ? `over ${compactUsd(n.amount)}` : compactUsd(n.amount)}</td>
                    <td className="muted small">{[n.owner ? `${n.owner}'s account` : "", n.planned ? "pre-planned" : "", n.reported ? `reported ${n.reported}` : "", n.late_days ? `${n.late_days} days late` : ""].filter(Boolean).join(" · ")}</td>
                    <td>{n.source ? <a {...extLink(n.source)} title="The filing" aria-label="Open the filing">↗</a> : null}</td>
                  </tr>))}</tbody>
              </table></div>
            </>
          )}
          <p className="muted small" style={{ margin: "10px 0 0" }}>{d.how_to_read}{d.gaps.length ? ` ${d.gaps.join(" ")}` : ""}</p>
        </>
      )}
    </div>
  );
}

/** Thesis tracker (PC server and phone; a backend without it hides this): why the user owns it, and 2-4 conditions tested by
 *  code. A failed one says "thesis condition failed": what to do is the user's call. */
function ThesisPanel({ ticker }: { ticker: string }) {
  const b = getBackend();
  const [info, setInfo] = useState<ThesisInfo | null>(null);
  const [chk, setChk] = useState<ThesisCheck | null>(null);
  const [edit, setEdit] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = () => b.thesis!(ticker).then((x) => {
    setInfo(x);
    setErr(null);
    if (x.thesis?.conditions.length) b.thesisCheck!(ticker).then(setChk).catch(() => setChk(null));
  }).catch((e) => setErr((e as Error).message));
  useEffect(() => { setInfo(null); setChk(null); setEdit(false); setErr(null); load(); }, [ticker]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!info) return err ? <div className="card thesis"><div className="card-head"><h2>Thesis</h2></div><div className="err">{err}</div></div> : null;
  const t = info.thesis;
  if (edit) return <ThesisEdit info={info} onDone={(saved) => { setEdit(false); if (saved) { setChk(null); load(); } }} />;
  return (
    <div className="card thesis">
      <div className="card-head"><h2>Thesis</h2>
        <button type="button" className="btn sm ghost" onClick={() => setEdit(true)}>{t ? "Edit" : "Write it"}</button></div>
      {err && <div className="err">{err}</div>}
      {!t ? <p className="muted small">Why you own {ticker}, and 2–4 conditions the app checks for you.</p> : <>
        {t.why && <p className="thesis-why">{t.why}</p>}
        {info.review_due && (
          <div className="note thesis-review">{info.review_due} review due: does the reason still hold?
            <button type="button" className="btn sm" onClick={() => b.thesisReviewed!(ticker).then(load).catch((e) => setErr((e as Error).message))}>Reviewed</button></div>
        )}
        <ul className="thesis-conds">
          {t.conditions.map((c, i) => {
            const r = chk?.conditions?.[i];
            const st = r?.status;
            return (
              <li key={i} className={st ?? ""}>
                <span className="thesis-dot" aria-hidden>{st === "holds" ? "✓" : st === "failed" ? "!" : "·"}</span>
                <span>{r?.text ?? condText(c, info)}</span>
                <span className="muted small">{[!chk ? "checking…" : st === "failed" ? "thesis condition failed" : st === "unknown" ? "not available" : "",
                  r?.value != null ? `now ${+r.value.toFixed(2)}${r.as_of ? `, ${r.as_of}` : ""}` : ""].filter(Boolean).join(" · ")}</span>
              </li>
            );
          })}
        </ul>
      </>}
    </div>
  );
}

const condText = (c: ThesisCondition, info: ThesisInfo) => {
  const m = info.metrics.find((x) => x.id === c.metric);
  return `${m?.label ?? c.metric} ${c.op} ${c.value}${m?.unit ?? ""}`;
};

function ThesisEdit({ info, onDone }: { info: ThesisInfo; onDone: (saved: boolean) => void }) {
  const f = useId();
  const [why, setWhy] = useState(info.thesis?.why || info.buy_note || "");
  const [conds, setConds] = useState<{ metric: string; op: ">" | "<"; value: string }[]>(
    (info.thesis?.conditions ?? []).map((c) => ({ ...c, value: String(c.value) })));
  const [err, setErr] = useState<string | null>(null);
  const set = (i: number, p: Partial<(typeof conds)[number]>) => setConds(conds.map((c, j) => (j === i ? { ...c, ...p } : c)));
  async function save() {
    const out = conds.map((c) => ({ metric: c.metric, op: c.op, value: Number(c.value.replace(",", ".")) }));
    if (out.some((c) => !isFinite(c.value) || conds.find((x) => x.value.trim() === ""))) return setErr("Each condition needs a number.");
    try { await getBackend().saveThesis!(info.ticker, { why, conditions: out }); onDone(true); } catch (e) { setErr((e as Error).message); }
  }
  return (
    <form className="card thesis" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <h2>Thesis</h2>
      {err && <div className="err" role="alert">{err}</div>}
      <div className="field"><label htmlFor={`${f}-why`}>Why I own it</label>
        <textarea id={`${f}-why`} name="why" rows={2} maxLength={2000} value={why} onChange={(e) => setWhy(e.target.value)} /></div>
      <fieldset className="thesis-edit">
        <legend className="small muted">Conditions that must stay true (up to 4)</legend>
        {conds.map((c, i) => (
          <div key={i} className="thesis-row">
            <select aria-label="Metric" value={c.metric} onChange={(e) => set(i, { metric: e.target.value })}>
              {info.metrics.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
            <select aria-label="Above or below" value={c.op} onChange={(e) => set(i, { op: e.target.value as ">" | "<" })}>
              <option value=">">above</option><option value="<">below</option></select>
            <input aria-label="Value" inputMode="decimal" autoComplete="off" value={c.value} onChange={(e) => set(i, { value: e.target.value })} />
            <button type="button" className="btn sm ghost danger" aria-label="Remove condition" onClick={() => setConds(conds.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
        {conds.length < 4 && <button type="button" className="btn sm" onClick={() => setConds([...conds, { metric: "revenue_growth", op: ">", value: "" }])}>+ Condition</button>}
      </fieldset>
      <div className="modal-foot">
        <button type="button" className="btn ghost" onClick={() => onDone(false)}>Cancel</button>
        <button type="submit" className="btn primary">Save</button>
      </div>
    </form>
  );
}
