// The stock page's yearly row: four small tiles (revenue, net income, EPS, free cash flow) with up to ten years as
// bars, each marked with its source (SEC filings or Yahoo). A tap opens every figure year by year, with the filings.
import { useEffect, useState } from "react";
import { api, getBackend, type FinFigure, type FinKey, type StockFinancials } from "../api";
import { pct, price, tone } from "../format";
import { Modal } from "./Modals";
import { extLink } from "../safe";

const TILES: FinKey[] = ["revenue", "net_income", "eps", "fcf"];
const ALL: FinKey[] = ["revenue", "net_income", "eps", "fcf", "cash", "debt", "shares", "buybacks"];
const count = (v: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(v);
const yearOf = (end: string) => end.slice(0, 4);
const monthYear = (end: string) => new Date(`${end}T12:00:00`).toLocaleDateString(undefined, { month: "short", year: "numeric" });

/** One value as the page shows it: counts as 14.72B, per-share amounts in full, totals compact ($478.8B). */
export function finValue(k: FinKey, f: FinFigure, v: number): string {
  if (k === "shares") return count(v);
  const cur = f.unit.split("/")[0] || "USD";
  return k === "eps" ? price(v, cur) : price(v, cur, true);
}

/** Yearly bars: the newest year in the accent, older years lighter, a loss below the zero line. */
function Bars({ f, k, height = 30 }: { f: FinFigure; k: FinKey; height?: number }) {
  const vs = f.points.map((p) => p.value);
  const hi = Math.max(0, ...vs), lo = Math.min(0, ...vs), span = hi - lo || 1;
  const n = f.points.length, w = 10, gap = 2;
  const zero = (hi / span) * height;
  const first = f.points[0], last = f.points[n - 1];
  return (
    <svg className="fin-bars" viewBox={`0 0 ${n * w} ${height}`} preserveAspectRatio="none" role="img"
         aria-label={`${f.label}, ${yearOf(first.end)} to ${yearOf(last.end)}: ${finValue(k, f, first.value)} to ${finValue(k, f, last.value)}`}>
      {f.points.map((p, i) => {
        const h = Math.max(1, (Math.abs(p.value) / span) * height);
        return (
          <rect key={p.end} x={i * w + gap / 2} width={w - gap} y={p.value >= 0 ? zero - h : zero} height={h} rx={1}
                className={p.value < 0 ? "neg" : i === n - 1 ? "now" : ""}>
            <title>{`${monthYear(p.end)}: ${finValue(k, f, p.value)}`}</title>
          </rect>);
      })}
    </svg>
  );
}

export function YearlyFigures({ ticker }: { ticker: string }) {
  const can = !!getBackend().stockFinancials;
  const [d, setD] = useState<StockFinancials | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<FinKey | null>(null);
  useEffect(() => {
    if (!can) return;
    let live = true;
    setD(null); setFailed(false);
    api.stockFinancials!(ticker).then((x) => { if (live) setD(x); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [ticker, can]);
  if (!can || failed) return null;                         // fail closed: no yearly row rather than a guess
  const tiles = d ? TILES.filter((k) => (d.figures[k]?.points.length ?? 0) > 0) : [];
  if (d && !tiles.length) return null;
  const years = d ? ALL.flatMap((k) => d.figures[k]?.points.map((p) => p.end) ?? []).sort() : [];
  return (
    <div className="an-block">
      <div className="an-head">Yearly{years.length > 0 && <span className="muted small">{yearOf(years[0])}–{yearOf(years[years.length - 1])}</span>}</div>
      {!d ? <div className="skeleton fin-skel" /> : (
        <div className="fin-tiles">
          {tiles.map((k) => {
            const f = d.figures[k]!, last = f.points[f.points.length - 1];
            return (
              <button key={k} className="fin-tile" onClick={() => setOpen(k)} aria-haspopup="dialog"
                      title={f.source === "SEC" ? `As filed: ${last.form ?? "annual report"}, ${last.filed ?? ""}` : "Yahoo Finance"}>
                <span className="fin-top"><span className="muted small">{f.label}</span><span className="fin-src">{f.source}</span></span>
                <b className={last.value < 0 ? "down" : ""}>{finValue(k, f, last.value)}</b>
                <Bars f={f} k={k} />
              </button>);
          })}
        </div>
      )}
      {open && d && <YearlySheet d={d} first={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Every figure year by year (newest first): value, change on the year before, and the filing it came from. */
function YearlySheet({ d, first, onClose }: { d: StockFinancials; first: FinKey; onClose: () => void }) {
  const keys = ALL.filter((k) => d.figures[k]?.points.length);
  const [k, setK] = useState<FinKey>(first);
  const f = d.figures[k]!;
  const rows = f.points.map((p, i) => ({ p, prev: f.points[i - 1] })).reverse();
  return (
    <Modal title={`${d.ticker} by year`} onClose={onClose}>
      <div className="chips fin-chips" role="group" aria-label="Figure">
        {keys.map((x) => <button key={x} className={`chip ${x === k ? "on" : ""}`} aria-pressed={x === k} onClick={() => setK(x)}>{d.figures[x]!.label}</button>)}
      </div>
      <Bars f={f} k={k} height={56} />
      <table className="fin-table">
        <thead><tr><th scope="col">Year ending</th><th scope="col">{f.label}</th><th scope="col">vs year before</th>{f.source === "SEC" && <th scope="col">Filing</th>}</tr></thead>
        <tbody>
          {rows.map(({ p, prev }) => {
            const ch = prev && prev.value > 0 && p.value !== 0 ? p.value / prev.value - 1 : null;
            return (
              <tr key={p.end}>
                <td>{monthYear(p.end)}</td>
                <td className={p.value < 0 ? "down" : ""}>{finValue(k, f, p.value)}</td>
                <td className={tone(ch)}>{ch == null ? "—" : pct(ch, true, 1)}</td>
                {f.source === "SEC" && <td>{p.url ? <a {...extLink(p.url)}>{p.form ?? "Filing"} ↗</a> : p.form ?? ""}</td>}
              </tr>);
          })}
        </tbody>
      </table>
      <p className="muted small">{f.source === "SEC"
        ? `As filed with the SEC (${f.tag.split(":").pop()}); each year from its latest filing.`
        : "Yahoo Finance's yearly figures."}{k === "shares" ? " Diluted average count." : k === "debt" ? " Due after one year." : k === "fcf" ? " Operating cash flow minus capital spending." : ""}</p>
      {d.notes.map((n) => <p key={n} className="muted small">{n}</p>)}
      <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
