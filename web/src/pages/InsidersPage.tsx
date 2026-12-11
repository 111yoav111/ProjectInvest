// Insiders (PC): who with power or inside knowledge bought or sold what, from official disclosures.
// Officials: US House trade reports (read live from the Clerk), UK MPs' declared shareholdings.
// Companies: officials who traded the stock, the company's own insiders, the biggest holders.
// Every row links to its official source. The AI deep check runs the advisor on the same data.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, getBackend, ServerBackend, type FilingLink, type InsidersCompany, type InsidersEu, type FeedStatus, type InsidersExecutive, type InsidersOverview, type InsidersStatus,
  type InsidersPerson, type Mep, type OfficialTrade, type UkAnswer, type UkHolding } from "../api";
import { TickerInput } from "../components/Modals";
import { Investor, Investors, PersonPie, Whales } from "./InsidersWhales";
import { findInvestors } from "../famousInvestors";
import { num, pct, tone } from "../format";
import { extLink } from "../safe";

type View = { kind: "officials" | "companies" | "uk" | "executive" | "eu" | "whales" | "investors" } | { kind: "person"; name: string } | { kind: "company"; ticker: string }
  | { kind: "investor"; cik: number };
/** Whale alerts and big investors need the SEC reader (the PC server; the phone when it has one). */
const hasSec = () => !!getBackend().insidersWhales;
const srv = () => api;                                   // the PC server, or the phone's own reader
const onPhone = () => getBackend().kind === "phone";    // the phone reads a window of recent months and has no AI
const THIS_YEAR = new Date().getFullYear();
const YEARS = Array.from({ length: 6 }, (_, i) => THIS_YEAR - i);
let chosenYear = THIS_YEAR;              // survives moving between Insiders routes (member, company, back)

const usd = (v: number | null | undefined, compact = true) => v == null ? "—"
  : compact && Math.abs(v) >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : compact && Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(1)}M`
  : compact && Math.abs(v) >= 1e3 ? `$${Math.round(v / 1e3)}K` : `$${num(Math.round(v))}`;
const range = (t: OfficialTrade) => t.amount_min && t.amount_max ? `${usd(t.amount_min)}–${usd(t.amount_max)}` : t.amount_min ? usd(t.amount_min) : t.amount;
const gap = (t: OfficialTrade) => { const d = Math.round((Date.parse(t.notified) - Date.parse(t.date)) / 864e5); return t.date_suspect || !Number.isFinite(d) || d < 0 ? "" : `${d} d`; };
/** A filed day as written ("2026-03-14") in a <time> element; only a real YYYY-MM-DD gets the machine-readable datetime. */
const Day = ({ d, text = d }: { d: string; text?: string }) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? <time dateTime={d}>{text}</time> : <>{text}</>);
const viaText = (v: string) => (v.includes("AI") ? "read by AI" : "via open dataset");
const viaTitle = (v: string) => (v.includes("AI") ? "A scanned report: the AI read its pages; every row was checked, unclear rows were left out. Check the PDF."
  : "A report this app cannot read itself (a scan, or the Senate site refused this network): this row comes from kadoa's open dataset of the same official filings.");
const side = (tx: string) => tx === "buy" ? "buy" : tx.startsWith("sell") ? "sell" : "other";

/** Parse "#/insiders/person/Nancy%20Pelosi" etc. */
export function insidersRoute(path: string): View {
  const [, kind, ...rest] = path.split("/");
  let arg = rest.join("/");
  try { arg = decodeURIComponent(arg); } catch { /* a stray "%": keep the raw text */ }
  if (kind === "person" && arg) return { kind: "person", name: arg };
  if (kind === "company" && arg) return { kind: "company", ticker: arg.toUpperCase() };
  if (kind === "investor" && /^\d+$/.test(arg)) return { kind: "investor", cik: Number(arg) };
  if (kind === "companies" || kind === "uk" || kind === "executive" || kind === "eu" || kind === "whales" || kind === "investors") return { kind };
  return { kind: "officials" };
}

type Ask = ((q: string) => void) | undefined;
export function InsidersPage({ path, onAsk }: { path: string; onAsk?: (q: string) => void }) {
  const view = insidersRoute(path);
  const [status, setStatus] = useState<InsidersStatus | null>(null);
  useEffect(() => {                         // starts reading the sources early, and keeps the source chips honest
    let alive = true, timer = 0;
    const tick = () => srv().insidersStatus(THIS_YEAR).then((r) => { if (alive) { setStatus(r); timer = window.setTimeout(tick, hiddenWait(r.partial ? 1500 : 60000)); } })
      .catch(() => { if (alive) timer = window.setTimeout(tick, 15000); });
    tick();
    const stop = onShown(() => { if (alive) { window.clearTimeout(timer); timer = window.setTimeout(tick, 0); } });
    return () => { alive = false; window.clearTimeout(timer); stop(); };
  }, []);
  // The page remounts on every route change (App keys <main> by the address): keep the chosen year here.
  const [year, setYearState] = useState(chosenYear);
  const setYear = (y: number) => { chosenYear = y; setYearState(y); };
  const go = (p: string) => { window.location.hash = `#/insiders${p}`; };
  const openPerson = (n: string) => {
    // a famous investor's full name ("Warren Buffett") opens their fund; a surname alone may also be an official's
    // (Steve Cohen is both), so it opens the officials' page, which offers the investor at the top
    const inv = hasSec() && n.trim().split(/\s+/).length >= 2 ? findInvestors(n) : [];
    go(inv.length === 1 && !inv[0].official ? `/investor/${inv[0].cik}` : `/person/${encodeURIComponent(n)}`);
  };
  const openCompany = (t: string) => go(`/company/${encodeURIComponent(t.toUpperCase())}`);
  const section = view.kind === "person" || view.kind === "officials" ? "officials" : view.kind === "company" ? "companies"
    : view.kind === "investor" ? "investors" : view.kind;

  return (
    <div className="stack insiders">
      <div className="card">
        <div className="card-head">
          <div>
            <h2>Insiders & officials</h2>
            <p className="sub" style={{ margin: 0 }}>{onPhone() ? "What politicians, senior officials and company insiders bought and sold, read on this phone from their disclosures." : "What politicians, company insiders and the biggest funds bought and sold, from their official disclosures."}</p>
          </div>
          <div className="seg">
            {hasSec() && <button className={section === "whales" ? "on" : ""} aria-pressed={section === "whales"} onClick={() => go("/whales")}>Whales</button>}
            <button className={section === "officials" ? "on" : ""} aria-pressed={section === "officials"} onClick={() => go("")}>Officials</button>
            <button className={section === "companies" ? "on" : ""} aria-pressed={section === "companies"} onClick={() => go("/companies")}>Companies</button>
            {hasSec() && <button className={section === "investors" ? "on" : ""} aria-pressed={section === "investors"} onClick={() => go("/investors")}>Funds</button>}
            <button className={section === "executive" ? "on" : ""} aria-pressed={section === "executive"} onClick={() => go("/executive")}>Executive</button>
            <button className={section === "uk" ? "on" : ""} aria-pressed={section === "uk"} onClick={() => go("/uk")}>UK MPs</button>
            <button className={section === "eu" ? "on" : ""} aria-pressed={section === "eu"} onClick={() => go("/eu")}>EU</button>
          </div>
        </div>
        <Search onPerson={openPerson} onCompany={openCompany} />
        <Sources status={status} />
      </div>

      {view.kind === "officials" && <Officials year={year} setYear={setYear} onPerson={openPerson} onCompany={openCompany} />}
      {view.kind === "person" && <Person name={view.name} year={year} setYear={setYear} onCompany={openCompany} onAsk={onAsk} onBack={() => go("")} />}
      {view.kind === "companies" && <Companies onCompany={openCompany} />}
      {view.kind === "company" && <Company ticker={view.ticker} year={year} onPerson={openPerson} onAsk={onAsk} onBack={() => go("/companies")} />}
      {view.kind === "uk" && <Uk onCompany={openCompany} />}
      {view.kind === "executive" && <Executive onCompany={openCompany} onAsk={onAsk} />}
      {view.kind === "eu" && <Eu onAsk={onAsk} />}
      {view.kind === "whales" && <Whales onCompany={openCompany} />}
      {view.kind === "investors" && <Investors onInvestor={(c) => go(`/investor/${c}`)} />}
      {view.kind === "investor" && <Investor cik={view.cik} onBack={() => go("/investors")} />}
    </div>
  );
}

// ---------------------------------------------------------------- shared bits
function Search({ onPerson, onCompany }: { onPerson: (n: string) => void; onCompany: (t: string) => void }) {
  const [who, setWho] = useState("");
  const [sym, setSym] = useState("");
  return (
    <div className="ins-search">
      <form onSubmit={(e) => { e.preventDefault(); if (who.trim().length >= 2) onPerson(who.trim()); }}>
        <input value={who} onChange={(e) => setWho(e.target.value)} placeholder="A person: Pelosi, Khanna, Buffett, Burry…" aria-label="Search a person" />
      </form>
      <TickerInput value={sym} onChange={setSym} onPick={(t) => { setSym(""); onCompany(t); }} />
    </div>
  );
}

const SOURCES: [string, string, "live" | "ai" | "ask"][] = [
  ["US House", "Every trade report since 2013, read live from the Clerk of the House", "live"],
  ["US Senate", "Off until you accept the Senate site's terms in Settings > Data sources; then read live with the House", "ask"],
  ["US President & executive", "OGE Form 278-T trade reports posted by the Office of Government Ethics, read live; scanned ones are linked", "live"],
  ["Company insiders", "Officers' and directors' Form 4 trades: straight from the SEC once you add a contact in Settings > Data sources, otherwise Yahoo Finance's list", "live"],
  ["Big funds", "Latest 13F / fund holdings of each stock", "live"],
  ["UK MPs", "Declared shareholdings from the UK Parliament register (holdings, not trades)", "live"],
  ["EU Parliament", "MEPs from the Parliament's open data; their declared holdings and outside work, as written in the declaration", "live"],
];
const PHONE_SOURCES = ["US House", "US President & executive", "Company insiders", "Big funds", "UK MPs", "EU Parliament"];
function Sources({ status }: { status: InsidersStatus | null }) {
  const sen = status?.progress.find((f) => f.source === "Senate");
  if (onPhone()) return <div className="ins-sources">{SOURCES.filter(([n]) => PHONE_SOURCES.includes(n)).map(([n, why]) => <span key={n} className="src-chip live" title={why}>● {n}</span>)}</div>;
  return (
    <div className="ins-sources">
      {SOURCES.map(([n, why, s0]) => {
        let s: string = s0, tip = why;
        if (n === "US Senate" && status?.senate_enabled) {
          if (sen?.state === "error") { s = "bad"; tip = sen.error ?? "The Senate site did not answer"; }
          else { s = "live"; tip = sen?.state === "loading" ? `Reading Senate reports: ${sen.done} of ${sen.total || "…"}` : "Senate reports are read live with the House"; }
        }
        return <span key={n} className={`src-chip ${s}`} title={tip}>{s === "live" ? "●" : s === "bad" ? "!" : "○"} {n}</span>;
      })}
    </div>
  );
}

/** While the page is hidden (another tab, a minimized window) the quick re-reads slow down to every 15 s... */
function hiddenWait(ms: number): number { return document.hidden ? Math.max(ms, 15000) : ms; }
/** ...and catch up at once when it is shown again. Returns the unsubscribe. */
function onShown(fn: () => void): () => void {
  const h = () => { if (!document.hidden) fn(); };
  document.addEventListener("visibilitychange", h);
  return () => document.removeEventListener("visibilitychange", h);
}

/** Loads a view and keeps it up to date: every second while reports are still being read (rows appear as they
 *  arrive), then every 3 minutes so newly filed reports show up without a reload. */
function useLoad<T extends { partial?: boolean }>(fn: () => Promise<T>, deps: unknown[], again = 0): { data: T | null; err: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const shown = useRef("");
  useEffect(() => {
    let alive = true, timer = 0;
    const key = JSON.stringify(deps);
    if (shown.current !== key) { shown.current = key; setData(null); }      // a new subject clears the page; "again" only re-asks
    setErr(null);
    const tick = async () => {
      try {
        const r = await fn();
        if (!alive) return;
        setData(r); setErr(null);
        // while reports arrive: every second; while the AI reads a scan: every 5 s; otherwise every 3 minutes
        timer = window.setTimeout(tick, hiddenWait(r.partial ? 1000 : (r as { ai_reading?: boolean }).ai_reading ? 5000 : 180000));
      } catch (e) { if (alive) { setErr((e as Error).message); timer = window.setTimeout(tick, 15000); } }
    };
    tick();
    const stop = onShown(() => { if (alive) { window.clearTimeout(timer); timer = window.setTimeout(tick, 0); } });
    return () => { alive = false; window.clearTimeout(timer); stop(); };
  }, [...deps, again]); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, err };
}

/** What is still being read. Rows already read are on the page; this only says how far along each source is. */
function Progress({ st, empty }: { st: FeedStatus[] | undefined; empty?: boolean }) {
  const busy = (st ?? []).filter((f) => f.state === "loading"), bad = (st ?? []).filter((f) => f.error);
  if (!busy.length && !bad.length) return null;
  return (
    <div className="card ins-progress">
      {busy.map((f) => (
        <div key={f.source} className="ins-progress-row">
          <span className="small"><b>{f.source}</b> {f.total ? `${f.done} of ${f.total} reports read` : "getting the list of reports…"}</span>
          <div className="progress"><span style={{ width: `${f.total ? Math.round((f.done / f.total) * 100) : 4}%` }} /></div>
        </div>))}
      {busy.length > 0 && <p className="muted small" style={{ margin: "6px 0 0" }}>{empty ? "The first trades appear in a few seconds." : "Showing what has been read so far, newest reports first. The page fills in as the rest arrives."}</p>}
      {bad.map((f) => <p key={f.source} className="small muted" style={{ margin: busy.length ? "6px 0 0" : 0, fontFamily: "inherit" }}>{f.error}</p>)}
    </div>
  );
}

function Tiles({ items }: { items: [string, ReactNode, string?][] }) {
  return <div className="ins-tiles">{items.map(([l, v, t]) => <div key={l} className="tile"><div className="label">{l}</div><div className={`value ${t ?? ""}`}>{v}</div></div>)}</div>;
}

function TradesTable({ rows, onPerson, onCompany, showName = true, limit = 60, reportedFirst = false }: {
  rows: OfficialTrade[]; onPerson?: (n: string) => void; onCompany?: (t: string) => void; showName?: boolean; limit?: number; reportedFirst?: boolean;
}) {
  const [n, setN] = useState(limit);
  if (!rows.length) return <p className="muted small">No trades.</p>;
  if (onPhone()) return (
    <>
      <div className="trade-list">
        {rows.slice(0, n).map((t, i) => (
          <div key={i} className="trade-item">
            <div className="l1">
              <span className={`side ${side(t.tx)}`}>{t.tx}</span>
              {t.ticker && onCompany ? <button className="link tk" onClick={() => onCompany(t.ticker!)}>{t.ticker}</button> : <span className="tk">{t.ticker ?? t.asset.slice(0, 28)}</span>}
              <span className="amt">{range(t)}</span>
              <a {...extLink(t.source)} aria-label="The official filing">↗</a>
            </div>
            {t.via && <div className="via small">{viaText(t.via)}</div>}
            <div className="l2 muted small">
              {showName && <><button className="link" onClick={() => onPerson?.(t.name)}>{t.name}</button> {t.district} · </>}
              {t.date_suspect ? <span className="late">{t.date} ?</span> : t.date}{gap(t) ? ` · reported ${gap(t)} later` : ` · reported ${t.notified}`}
              {t.owner && t.owner !== "self" ? ` · ${t.owner}` : ""}{t.type !== "stock" ? ` · ${t.type}` : ""}
              {t.late_days ? <span className="late"> · {t.late_days} days late</span> : t.late_notice ? <span className="late"> · late</span> : null}
            </div>
          </div>))}
      </div>
      {rows.length > n && <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setN(n + 60)}>Show more ({rows.length - n} left)</button>}
    </>
  );
  return (
    <>
      <div className="table-wrap ins-scroll" tabIndex={0} role="region" aria-label="Trades">
        <table className="compact-table ins-table">
          <thead><tr><th>{reportedFirst ? "Traded (reported)" : "Traded"}</th>{showName && <th>Member</th>}<th>Stock</th><th>Buy / sell</th><th>Amount</th><th>Whose</th><th>{reportedFirst ? "Reported after" : "Reported"}</th><th /></tr></thead>
          <tbody>
            {rows.slice(0, n).map((t, i) => (
              <tr key={i}>
                <td>{t.date_suspect ? <span className="late" title={`As filed. A trade cannot be after its report (${t.notified}): the date in the filing is probably mistyped.`}>{t.date} ?</span> : <Day d={t.date} />}
                  {reportedFirst && <span className="muted small"> (<Day d={t.notified} text={t.notified.slice(5)} />)</span>}</td>
                {showName && <td><button className="link" onClick={() => onPerson?.(t.name)}>{t.name}</button> <span className="muted small">{t.district}</span></td>}
                <td className="ins-asset">{t.ticker && onCompany ? <button className="link tk" onClick={() => onCompany(t.ticker!)}>{t.ticker}</button> : <span className="tk">{t.ticker ?? ""}</span>}
                  <span className="muted small"> {t.asset.replace(/\s*\([A-Z.\-]+\)\s*$/, "").slice(0, 46)}</span>{t.type !== "stock" ? <span className="muted small"> · {t.type}</span> : null}</td>
                <td><span className={`side ${side(t.tx)}`}>{t.tx}</span></td>
                <td>{range(t)}</td>
                <td className="muted small">{t.owner === "self" ? "" : t.owner}</td>
                <td className="small">{reportedFirst ? gap(t) : <Day d={t.notified} />}{t.late_days ? <span className="late" title="The STOCK Act gives 45 days"> {t.late_days} days late</span>
                  : t.late_notice ? <span className="late" title="Reported more than 30 days after the official was told of the trade"> late</span> : null}</td>
                <td><a {...extLink(t.source)} title="The official filing (PDF)">filing ↗</a>
                  {t.via && <div className="via small" title={viaTitle(t.via)}>{viaText(t.via)}</div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > n && <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setN(n + 100)}>Show more ({rows.length - n} left)</button>}
    </>
  );
}

function YearPick({ year, setYear }: { year: number; setYear: (y: number) => void }) {
  if (onPhone()) return null;                 // the phone reads the latest months, not a calendar year
  return <select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year" style={{ width: "auto" }}>{YEARS.map((y) => <option key={y}>{y}</option>)}</select>;
}

// ---------------------------------------------------------------- officials dashboard
const STOCKLIKE = ["stock", "option", "ETF"];
function SignalList({ title, hint, rows, cls, onCompany }: { title: string; hint: string; rows: InsidersOverview["signals"]["bought_by_several"]; cls: string; onCompany: (t: string) => void }) {
  return (
    <div>
      <h3 className="small" style={{ margin: "0 0 2px" }}>{title}</h3>
      <p className="muted small" style={{ margin: "0 0 6px" }}>{hint}</p>
      {rows.length === 0 ? <p className="muted small">None in this window.</p> : rows.slice(0, 6).map((r) => (
        <button key={r.ticker} className="ins-signal" onClick={() => onCompany(r.ticker)} title={r.names.join(", ")}>
          <span className="tk">{r.ticker}</span>
          <span className="small"><b className={cls}>{r.people} members</b>{r.other_side ? <span className="muted"> · {r.other_side} on the other side</span> : null}</span>
          <span className="muted small">{r.names.slice(0, 3).join(", ")}{r.names.length > 3 ? "…" : ""} · last {r.last}</span>
        </button>))}
    </div>
  );
}

function Officials({ year, setYear, onPerson, onCompany }: { year: number; setYear: (y: number) => void; onPerson: (n: string) => void; onCompany: (t: string) => void }) {
  const [again, setAgain] = useState(0);
  const { data: o, err } = useLoad<InsidersOverview>(() => srv().insidersOverview(year), [year], again);
  const [only, setOnly] = useState<"all" | "buy" | "sell">("all");
  const [stocks, setStocks] = useState(true);
  const latest = useMemo(() => (o?.latest ?? []).filter((t) => (only === "all" || side(t.tx) === only) && (!stocks || STOCKLIKE.includes(t.type))), [o, only, stocks]);
  const has = !!o && o.totals.trades > 0;
  const w = o?.window, [more, setMore] = useState(false);
  const period = w ? `the last ${w.months} months` : String(year);
  return (
    <>
      <div className="card ins-bar">
        <span className="muted small">{o?.chambers?.includes("Senate") ? "US House and Senate" : "US House of Representatives"}{w ? ` · last ${w.months} months` : " · year"}</span> <YearPick year={year} setYear={setYear} />
        {w && w.months < w.max && <button className="btn sm" disabled={more || !!o?.partial} title="Reads older reports too. It takes longer and uses more data."
          onClick={() => { setMore(true); void api.insidersMore!().finally(() => { setMore(false); setAgain((n) => n + 1); }); }}>{o?.partial ? "Reading…" : `Load ${w.step} more months`}</button>}
        {o && <span className="muted small">{o.read} of {o.filings - o.scanned_paper.length} reports read{o.scanned_paper.length ? `, ${o.scanned_paper.length} scanned on paper${o.scanned_filled ? ` (${o.scanned_filled} filled in from the open dataset or the AI)` : " (linked, not read)"}` : ""}{o.senate_via_dataset ? " · Senate via the open dataset" : ""}{o.failed.length ? `, ${o.failed.length} failed to download` : ""}
          {o.newest_report ? ` · newest report filed ${o.newest_report}` : ""}{!o.partial && o.loaded_at ? ` · checked ${new Date(o.loaded_at * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}` : ""}</span>}
      </div>
      {err && <div className="err">{err}</div>}
      {!o && !err && <div className="skeleton" style={{ height: 120 }} />}
      <Progress st={o?.progress} empty={!has} />
      {has && o && (
        <>
          <Tiles items={[["Trades reported in " + period, num(o.totals.trades)], ["Members trading", o.totals.members], ["Buys", num(o.totals.buys), "up"],
            ["Sells", num(o.totals.sells), "down"], ["Reported late (over 45 days)", o.totals.late]]} />
          {/* the latest reports first: the newest news, then what stands out and the largest trades */}
          <div className="card">
            <div className="card-head">
              <div><h2>Just reported</h2><p className="sub" style={{ margin: 0 }}>Newest reports first: this is the order they became public. The law gives members 45 days to report a trade, so the trade itself is older.</p></div>
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <label className="check small" style={{ margin: 0 }} title="Hide bonds, funds, treasuries and other non-stock assets"><input type="checkbox" checked={stocks} onChange={(e) => setStocks(e.target.checked)} /> Stocks only</label>
                <div className="seg">{(["all", "buy", "sell"] as const).map((k) => <button key={k} className={only === k ? "on" : ""} aria-pressed={only === k} onClick={() => setOnly(k)}>{k === "all" ? "All" : k === "buy" ? "Buys" : "Sells"}</button>)}</div>
              </div>
            </div>
            <TradesTable rows={latest} onPerson={onPerson} onCompany={onCompany} limit={40} reportedFirst />
          </div>
          <div className="card">
            <h2>What stands out</h2>
            <p className="sub">Stocks traded in the last {o.signals.window_days} days. Several members making the same move says more than one trade does; it is still not proof of anything.</p>
            <div className="grid grid-2">
              <SignalList title="Bought by several members" hint="Different members who bought the same stock." rows={o.signals.bought_by_several} cls="up" onCompany={onCompany} />
              <SignalList title="Sold by several members" hint="Different members who sold the same stock." rows={o.signals.sold_by_several} cls="down" onCompany={onCompany} />
            </div>
            {o.signals.largest.length > 0 && <>
              <h3 className="small" style={{ margin: "14px 0 4px" }}>Largest stock trades of {period}</h3>
              <TradesTable rows={o.signals.largest} onPerson={onPerson} onCompany={onCompany} limit={6} />
            </>}
          </div>
          <div className="grid grid-2">
            <div className="card">
              <h2>Most active members</h2>
              <p className="sub">By number of trades reported in {period}{w ? "" : " (a report can cover trades from late in the year before)"}. Amounts are filed as ranges, so “at least” is the sum of the lower ends.</p>
              <div className="table-wrap">
                <table className="compact-table">
                  <thead><tr><th>Member</th><th>Trades</th><th>Buys</th><th>Sells</th><th className="wide-only">At least</th><th className="wide-only">Most traded</th></tr></thead>
                  <tbody>{o.members.slice(0, 25).map((m) => (
                    <tr key={m.name + m.district} className="click" onClick={() => onPerson(m.name)}>
                      <td><button type="button" className="cell-link" aria-label={`Open ${m.name}'s trades`}><b>{m.name}</b></button> <span className="muted small">{m.district}</span></td><td>{m.trades}</td>
                      <td className="up">{m.buys}</td><td className="down">{m.sells}</td><td className="wide-only">{usd(m.min_total)}</td>
                      <td className="small wide-only">{m.tickers.slice(0, 4).join(" · ")}</td>
                    </tr>))}</tbody>
                </table>
              </div>
            </div>
            <div className="card">
              <h2>Most traded stocks</h2>
              <p className="sub">How many trades were buys and how many sells, and by how many members.</p>
              <div className="ins-bars">{o.stocks.slice(0, 18).map((s) => {
                const max = Math.max(...o.stocks.slice(0, 18).map((x) => x.buys + x.sells));
                return (
                  <button key={s.ticker} className="ins-barrow" onClick={() => onCompany(s.ticker)} title={s.name}>
                    <span className="tk">{s.ticker}</span>
                    <span className="bar"><i className="b" style={{ width: `${(s.buys / max) * 100}%` }} /><i className="s" style={{ width: `${(s.sells / max) * 100}%` }} /></span>
                    <span className="small"><span className="up">{s.buys}</span> / <span className="down">{s.sells}</span> · {s.people} members</span>
                  </button>);
              })}</div>
            </div>
          </div>
          <ScannedCard rows={o.scanned_paper} ai={!!o.ai_available} title="Scanned paper reports" />
          {o.totals.amended_duplicates_removed > 0 && <p className="muted small">{o.totals.amended_duplicates_removed} trades that an amended report listed again are counted once.</p>}
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- one person
function Person({ name, year, setYear, onCompany, onAsk, onBack }: {
  name: string; year: number; setYear: (y: number) => void; onCompany: (t: string) => void; onAsk: Ask; onBack: () => void;
}) {
  const { data: p, err } = useLoad<InsidersPerson>(() => srv().insidersPerson(name, year), [name, year]);
  const buys = p?.trades.filter((t) => side(t.tx) === "buy").length ?? 0, sells = p?.trades.filter((t) => side(t.tx) === "sell").length ?? 0;
  return (
    <>
      <div className="card ins-bar">
        <button className="btn sm" onClick={onBack}>← All officials</button>
        <h2 style={{ margin: 0 }}>{p?.matches.length === 1 ? p.matches[0] : name}</h2>
        {!onPhone() && <span className="muted small">year</span>} <YearPick year={year} setYear={setYear} />
        {onAsk && <button className="btn primary sm" style={{ marginLeft: "auto" }}
                onClick={() => onAsk(`Insider & official deep check: ${p?.matches[0] ?? name}. All their disclosed trades (every year available), what stood out, timing against news and their committee work, and whether anything was reported late.`)}>
          ✦ Deep check with AI</button>}
      </div>
      {hasSec() && findInvestors(name).slice(0, 3).map((f) => (
        <a key={f.cik} className="card investor-hint" href={`#/insiders/investor/${f.cik}`}>
          <span>Famous investor: <b>{f.person}</b> <span className="muted">· {f.fund}</span></span><span className="muted small">their fund's holdings ›</span>
        </a>))}
      {err && <div className="err">{err}</div>}
      <Progress st={p?.progress} empty={!p?.matches.length} />
      {p && (p.matches.length === 0 ? (p.partial ? null :
        <div className="card empty"><h2>No trades for “{name}” {onPhone() ? "in the months read so far" : `in ${year}`}</h2><p>{onPhone() ? "Searched the House and executive-branch reports the phone has read. Try part of the last name, load more months on the Officials page, or the EU tab." : "Searched the House (and the Senate if it is on in Settings) and the executive branch. Try another year, part of the last name, the EU tab, or the AI deep check."}</p></div>
      ) : (
        <>
          {p.matches.length > 1 && <div className="note">Matches {p.matches.join(", ")}. Type more of the name to narrow it.</div>}
          <Tiles items={[[onPhone() ? "Trades in the months read" : "Trades reported in " + year, p.trades.length], ["Buys", buys, "up"], ["Sells", sells, "down"],
            ["Reported late", p.trades.filter((t) => t.late_days).length], ["Scanned paper reports", p.scanned_paper.length]]} />
          <div className="grid grid-2">
            <PersonPie trades={p.trades} onCompany={onCompany} />
            <div className="card">
              <h2>By stock</h2>
              <div className="table-wrap"><table className="compact-table">
                <thead><tr><th>Stock</th><th>Buys</th><th>Sells</th><th>At least</th></tr></thead>
                <tbody>{p.by_stock.slice(0, 30).map((b) => (
                  <tr key={b.stock} className={/^[A-Z.\-]{1,7}$/.test(b.stock) ? "click" : ""} onClick={() => /^[A-Z.\-]{1,7}$/.test(b.stock) && onCompany(b.stock)}>
                    <td className="tk">{/^[A-Z.\-]{1,7}$/.test(b.stock) ? <button type="button" className="cell-link" aria-label={`Open ${b.stock}`}>{b.stock}</button> : b.stock}</td><td className="up">{b.buys}</td><td className="down">{b.sells}</td><td>{usd(b.min_total)}</td></tr>))}</tbody>
              </table></div>
            </div>
          </div>
          <div>
            <div className="card">
              <h2>Good to know</h2>
              <ul className="small" style={{ color: "var(--text-2)", lineHeight: 1.6, paddingLeft: 18, margin: 0 }}>
                <li>Amounts are filed as ranges ($1,001–$15,000, …); “at least” adds the lower ends.</li>
                <li>“Spouse” and “joint” trades are in accounts the member reports but may not run.</li>
                <li>Trades must be reported within 45 days; late ones are marked.</li>
                {p.scanned_paper.length > 0 && <li>{p.scanned_paper.length} report(s) were filed on paper and can only be read as the scanned PDF: {p.scanned_paper.slice(0, 3).map((s, i) => <a key={i} {...extLink(s.source)}> {s.filed} ↗</a>)}</li>}
              </ul>
            </div>
          </div>
          <div className="card"><h2>{onPhone() ? "All trades in the months read" : `All trades reported in ${year}`}</h2><TradesTable rows={p.trades} onCompany={onCompany} showName={p.matches.length > 1} limit={80} /></div>
        </>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- companies
function Companies({ onCompany }: { onCompany: (t: string) => void }) {
  const [list, setList] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const read = () => { setFailed(false); srv().insidersDefaults().then((d) => setList(d.companies)).catch(() => { setList([]); setFailed(true); }); };
  useEffect(read, []);
  return (
    <div className="card">
      <h2>Big companies</h2>
      <p className="sub">Pick one, or search any company above: officials who traded it, its own executives' buys and sells, and the funds that own it.</p>
      {failed && <p className="err">Could not load the list. <button type="button" className="btn sm" onClick={read}>Try again</button></p>}
      <div className="ins-companies">{list.map((t) => <button key={t} className="ins-co" onClick={() => onCompany(t)}><b>{t}</b></button>)}</div>
    </div>
  );
}

function Company({ ticker, year, onPerson, onAsk, onBack }: { ticker: string; year: number; onPerson: (n: string) => void; onAsk: Ask; onBack: () => void }) {
  const [c, setC] = useState<InsidersCompany | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [decisions, setDecisions] = useState(true);
  useEffect(() => {
    let alive = true, timer = 0;
    setC(null); setErr(null);
    let full = false;                       // the insiders and holders have arrived (they take a web request)
    const tick = () => srv().insidersCompany(ticker, year).then((r) => {
      if (!alive) return;
      full = true;
      setC(r);
      if (r.officials.loading?.length || r.uk_loading) timer = window.setTimeout(tick, 3000);          // reports still being read: keep filling in
      setErr(null);
    }).catch((e) => { if (alive) { setErr((e as Error).message); timer = window.setTimeout(tick, 15000); } });   // try again: the server may be busy
    // First what is already in memory (the officials), at once; the full answer replaces it when it arrives.
    srv().insidersCompany(ticker, year, true).then((r) => { if (alive && !full) setC(r); }).catch(() => undefined);
    tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [ticker, year]);
  const ins = (c?.insider_trades ?? []).filter((r) => !decisions || r.kind === "buy" || r.kind === "sell");
  const s = c?.insider_summary;
  const ob = c?.officials.trades.filter((t) => side(t.tx) === "buy").length ?? 0, os = c?.officials.trades.filter((t) => side(t.tx) === "sell").length ?? 0;
  return (
    <>
      <div className="card ins-bar">
        <button className="btn sm" onClick={onBack}>← Companies</button>
        <h2 style={{ margin: 0 }}>{ticker} <span className="muted" style={{ fontWeight: 400 }}>{c?.name ?? ""}</span></h2>
        <a className="small" href={`#/stock/${ticker}`}>stock page ↗</a>
        {onAsk && <button className="btn primary sm" style={{ marginLeft: "auto" }}
                onClick={() => onAsk(`Insider & official deep check: ${ticker}. Who with power or inside knowledge bought or sold it (US House and Senate, executive branch, other countries' officials, company insiders, big funds), when, how much, and what it may mean.`)}>
          ✦ Deep check with AI</button>}
      </div>
      {err && <div className="err">{err}</div>}
      {!c && !err && <div className="skeleton" style={{ height: 220 }} />}
      {c && (
        <>
          {c.gaps.length > 0 && <div className="note">{c.gaps.join(" ")}</div>}
          <Tiles items={[["Officials' buys", ob, "up"], ["Officials' sells", os, "down"],
            ["Insider buys (open market)", s ? `${s.buys} · ${usd(s.buy_value)}` : "—", "up"], ["Insider sells", s ? `${s.sells} · ${usd(s.sell_value)}` : "—", "down"],
            ["Held by institutions", c.ownership?.institutions_pct != null ? pct(c.ownership.institutions_pct, false, 1) : "—"]]} />
          <div className="card">
            <h2>Officials who traded {ticker}</h2>
            <p className="sub">Congress and the executive branch, {onPhone() ? "in the months read so far" : c.officials.years.join(" and ")}{c.officials.loading?.length ? ` · still reading: ${c.officials.loading.map((l) => `${l.source} ${l.done}/${l.total || "…"}`).join(", ")} (showing what has arrived)` : ""}.</p>
            {c.officials.people.length > 0 && (
              <div className="chips" style={{ marginBottom: 10 }}>{c.officials.people.slice(0, 16).map((p) => (
                <button key={p.name} className="chip" onClick={() => onPerson(p.name)}>{p.name} <span className="up">{p.buys}</span>/<span className="down">{p.sells}</span></button>))}</div>
            )}
            <TradesTable rows={c.officials.trades} onPerson={onPerson} limit={25} />
            {c.uk.length > 0 && <><h2 style={{ marginTop: 16 }}>UK MPs holding it</h2><UkTable rows={c.uk} /></>}
          </div>
          <div className="ins-company-cols">
            <div className="card">
              <div className="card-head">
                <div><h2>Company insiders</h2><p className="sub" style={{ margin: 0 }}>Officers, directors and 10% owners (SEC Form 4){s?.from ? ` since ${s.from}` : ""} · {c?.insider_source ?? "Yahoo Finance"}.</p></div>
                <label className="check small" style={{ margin: 0 }}><input type="checkbox" checked={decisions} onChange={(e) => setDecisions(e.target.checked)} /> Buys and sells only</label>
              </div>
              <p className="muted small" style={{ marginTop: 0 }}>Awards, option exercises, gifts and tax withholding are pay or paperwork; buys and sells on the open market are the decisions.</p>
              {c.insiders_pending ? <div className="skeleton" style={{ height: 90 }} /> : ins.length === 0 ? <p className="muted small">None in this period.</p> : (
                <div className="table-wrap"><table className="compact-table">
                  <thead><tr><th>Date</th><th>Insider</th><th className="wide-only">Role</th><th>What</th><th className="wide-only">Shares</th><th>Value</th></tr></thead>
                  <tbody>{ins.slice(0, 40).map((r, i) => (
                    <tr key={i} title={r.text ?? ""}><td>{r.date}</td><td>{r.name}{onPhone() && r.role ? <div className="muted small">{r.role}</div> : null}</td><td className="small wide-only">{(r.role ?? "").replace("Chief Executive Officer", "CEO").replace("Chief Financial Officer", "CFO").replace("Chief Operating Officer", "COO").replace("Chief Technology Officer", "CTO")}</td>
                      <td><span className={`side ${r.kind === "buy" ? "buy" : r.kind === "sell" ? "sell" : "other"}`}>{r.kind}</span>{r.planned_10b5_1 && <span className="muted small" title="Made under a pre-arranged 10b5-1 trading plan: scheduled in advance, a weaker signal"> plan</span>}</td>
                      <td className="wide-only">{r.shares != null ? num(r.shares) : "—"}</td><td>{usd(r.value)}{r.source && <> <a {...extLink(r.source)} title="The Form 4 filing">↗</a></>}</td></tr>))}</tbody>
                </table></div>
              )}
              <p className="small" style={{ marginBottom: 0 }}><a {...extLink(c.sources.sec)}>SEC filings ↗</a> · <a {...extLink(c.sources.insiders)}>Yahoo ↗</a></p>
            </div>
            <div className="card">
              <h2>Biggest holders</h2>
              <p className="sub">Latest reported positions (13F for institutions, N-PORT for funds), and the change since their previous report.</p>
              <Holders title="Institutions" rows={c.institutions} />
              <Holders title="Funds" rows={c.funds} />
            </div>
          </div>
        </>
      )}
    </>
  );
}

function Holders({ title, rows }: { title: string; rows: InsidersCompany["institutions"] }) {
  if (!rows.length) return null;
  return (
    <>
      <h3 className="small muted" style={{ margin: "10px 0 4px" }}>{title}</h3>
      <div className="table-wrap"><table className="compact-table">
        <thead><tr><th>Holder</th><th>Owns</th><th>Value</th><th>Change</th><th>Reported</th></tr></thead>
        <tbody>{rows.slice(0, 10).map((h) => (
          <tr key={h.holder}><td>{h.holder}</td><td>{h.pct != null ? pct(h.pct, false, 2) : "—"}</td><td>{usd(h.value)}</td>
            <td className={h.change_pct == null ? "" : tone(h.change_pct)}>{h.change_pct != null ? pct(h.change_pct, true, 1) : "—"}</td>
            <td className="muted small">{h.reported}</td></tr>))}</tbody>
      </table></div>
    </>
  );
}

// ---------------------------------------------------------------- UK
function UkTable({ rows }: { rows: UkHolding[] }) {
  return (
    <div className="table-wrap"><table className="compact-table">
      <thead><tr><th>MP</th><th>Party</th><th>Company</th><th>Held since</th><th>For</th><th /></tr></thead>
      <tbody>{rows.map((h, i) => (
        <tr key={i}><td><b>{h.name}</b> <span className="muted small">{h.constituency}</span></td><td className="small">{h.party}</td>
          <td className="ins-uk-co" title={[h.company, h.business].filter(Boolean).join(" · ")}>{h.company.length > 60 ? `${h.company.slice(0, 58)}…` : h.company}{h.business ? <span className="muted small"> · {h.business.length > 44 ? `${h.business.slice(0, 42)}…` : h.business}</span> : null}</td>
          <td className="small">{h.since ?? "—"}{h.ended ? ` → ${h.ended}` : ""}</td><td className="muted small">{h.held_for ?? ""}</td>
          <td><a {...extLink(h.source)}>register ↗</a></td></tr>))}</tbody>
    </table></div>
  );
}

function Uk({ onCompany }: { onCompany: (t: string) => void }) {
  const [d, setD] = useState<UkAnswer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {                         // the register arrives a page at a time: show each as it comes
    let alive = true, timer = 0;
    const tick = () => srv().insidersUk().then((r) => { if (!alive) return; setD(r); setErr(r.error ?? null); if (r.partial) timer = window.setTimeout(tick, 1500); })
      .catch((e) => { if (alive) setErr((e as Error).message); });
    tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);
  const rows = (d?.holdings ?? []).filter((h) => !q || `${h.name} ${h.company} ${h.party}`.toLowerCase().includes(q.toLowerCase()));
  void onCompany;
  return (
    <div className="card">
      <div className="card-head">
        <div><h2>UK MPs' shareholdings</h2><p className="sub" style={{ margin: 0 }}>{d?.note ?? "From the UK Parliament register of members' financial interests."}</p></div>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter: name, party, company" style={{ maxWidth: 260 }} />
      </div>
      {err && <div className="err">{err}</div>}
      {d?.partial && <p className="muted small">Reading the register: {d.progress?.total ? `${d.progress.done} of ${d.progress.total} pages` : "starting…"} · showing what has arrived.</p>}
      {!d && !err ? <div className="skeleton" style={{ height: 200 }} /> : <UkTable rows={rows} />}
    </div>
  );
}

// ---------------------------------------------------------------- US executive branch
function Executive({ onCompany, onAsk }: { onCompany: (t: string) => void; onAsk: Ask }) {
  const { data: e, err } = useLoad<InsidersExecutive>(() => srv().insidersExecutive(), []);
  const [who, setWho] = useState<string | null>(null);
  const rows = useMemo(() => (e?.trades ?? []).filter((t) => !who || t.name === who), [e, who]);
  return (
    <>
      {err && <div className="err">{err}</div>}
      {!e && !err && <div className="skeleton" style={{ height: 120 }} />}
      <Progress st={e?.progress} empty={!e?.totals.trades} />
      {e && e.totals.trades > 0 && (
        <>
          <Tiles items={[["Trades", num(e.totals.trades)], ["Officials", e.totals.people], ["Buys", e.totals.buys, "up"],
            ["Sells", e.totals.sells, "down"], ["Reported late", e.totals.late]]} />
          <div className="card">
            <div className="card-head">
              <div><h2>Who traded</h2><p className="sub" style={{ margin: 0 }}>{e.note}</p></div>
              {onAsk && <button className="btn sm" onClick={() => onAsk("Insider & official deep check: the US President and executive branch. Who traded what recently (OGE 278-T), anything timed close to their agency's decisions, and what it may mean.")}>✦ Deep check with AI</button>}
            </div>
            <div className="table-wrap"><table className="compact-table">
              <thead><tr><th>Official</th><th>Title</th><th>Trades</th><th>Buys</th><th>Sells</th><th>Last</th></tr></thead>
              <tbody>{e.people.slice(0, 30).map((p) => (
                <tr key={p.name}><td><button className="link" onClick={() => setWho(who === p.name ? null : p.name)}>{p.name}</button></td>
                  <td className="small">{p.title}{p.agency ? <span className="muted"> · {p.agency}</span> : null}</td>
                  <td>{p.trades}</td><td>{p.buys}</td><td>{p.sells}</td><td className="small">{p.last}</td></tr>))}</tbody>
            </table></div>
          </div>
          <div className="card">
            <div className="card-head"><h2>{who ? `${who}'s trades` : "Just posted"}</h2>{who && <button className="btn sm" onClick={() => setWho(null)}>Everyone</button>}</div>
            <TradesTable rows={rows} onCompany={onCompany} onPerson={(n) => setWho(n)} />
          </div>
          <ScannedCard rows={e.scanned} ai={!!e.ai_available} title="Scanned reports (the President's, and others)" />
          {e.partial_reports.length > 0 && (
            <div className="card">
              <h2>Rows that could not be read</h2>
              <ul className="small">
                {e.partial_reports.map((s, i) => <li key={`p${i}`}>{s.name}, filed {s.filed}: {s.unread_rows} row(s) could not be read. <a {...extLink(s.source)}>PDF ↗</a></li>)}
              </ul>
            </div>
          )}
          {e.on_request.length > 0 && <p className="muted small">{e.filings - e.posted} other reports from this period are released only on request (OGE Form 201).</p>}
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- scanned reports
/** Reports that are only images. Filled in from the open dataset when it has them; on the PC the AI can read
 *  the others on request (the phone has no AI). */
function ScannedCard({ rows, ai, title }: { rows: FilingLink[]; ai: boolean; title: string }) {
  const [asked, setAsked] = useState<Record<string, string>>({});
  if (!rows.length) return null;
  const open = rows.filter((r) => !r.filled);
  const read = async (url: string) => {
    setAsked((a) => ({ ...a, [url]: "reading" }));
    try { await (getBackend() as ServerBackend).insidersAiRead(url); }
    catch (e) { setAsked((a) => ({ ...a, [url]: (e as Error).message })); }
  };
  return (
    <div className="card">
      <h2>{title}</h2>
      <p className="sub">{rows.length - open.length} of {rows.length} filled in{rows.length - open.length ? " from kadoa's open dataset or the AI (rows are marked)" : ""}.
        {open.length ? (ai && !onPhone() ? " The others are images only: the AI can read one when you ask (it takes a minute or two)." : " The others are images only: open the PDF.") : ""}</p>
      {open.length > 0 && <ul className="small scanned-list">
        {open.slice(0, 30).map((r) => {
          const st = r.ai?.state ?? asked[r.source];
          return (
            <li key={r.source}>{r.name}{r.title ? ` (${r.title})` : ""}, filed {r.filed} · <a {...extLink(r.source)}>PDF ↗</a>
              {ai && !onPhone() && (st === "reading" ? <span className="muted"> · the AI is reading it…</span>
                : st === "error" || (st && st !== "done" && st !== "reading") ? <span className="late"> · {r.ai?.error ?? st}</span>
                : st === "done" ? <span className="muted"> · read: {(r.ai?.rows ?? []).length} rows{r.ai?.unread ? `, ${r.ai.unread} unclear left out` : ""}</span>
                : <> · <button className="link" onClick={() => void read(r.source)}>Read with AI</button></>)}
            </li>);
        })}
      </ul>}
    </div>
  );
}

// ---------------------------------------------------------------- EU Parliament
function MepCard({ m }: { m: Mep }) {
  const d = m.declaration;
  const part = (title: string, rows: string[] | null | undefined, strong = false) => rows && rows.length > 0 ? (
    <div style={{ marginBottom: 8 }}>
      <div className={`small ${strong ? "" : "muted"}`} style={{ fontWeight: 600 }}>{title}</div>
      <ul className="small" style={{ margin: "2px 0 0", paddingLeft: 18 }}>{rows.map((r, i) => <li key={i}>{r}</li>)}</ul>
    </div>) : null;
  return (
    <div className="card">
      <h2>{m.name} <span className="muted small">{[m.country, m.group].filter(Boolean).join(" · ")}{d?.declared ? ` · declared ${d.declared}` : ""}</span></h2>
      {m.error ? <p className="small muted">{m.error}.</p>
        : m.not_read ? <p className="small muted">Search this name alone to read the declaration.</p>
        : !d ? <p className="small muted">No declaration of private interests is linked on the member's page.</p>
        : !d.found ? <p className="small muted">The declaration could not be read as text (a scan): open it below.</p>
        : <>
          {d.holdings && d.holdings.length > 0 ? part("Holdings in companies", d.holdings, true)
            : <p className="small"><b>Holdings in companies:</b> none declared. <span className="muted">The EU only asks members to declare a holding that could affect public policy or gives them real control of the company, so an ordinary share portfolio does not have to be listed.</span></p>}
          {part("Paid outside work", d.paid_work)}
          {part("Boards and other roles", d.boards)}
          {part("Other private interests", d.other_interests)}
          <p className="muted small">As written in the declaration, in the member's own language. An “X” marks a column ticked on the form (no income).
            {" "}<a href={`https://translate.google.com/?sl=auto&tl=en&op=translate&text=${encodeURIComponent(
              [["Holdings in companies", d.holdings], ["Paid outside work", d.paid_work], ["Boards and other roles", d.boards], ["Other private interests", d.other_interests]]
                .filter(([, r]) => Array.isArray(r) && r.length).map(([t, r]) => `${t}:\n${(r as string[]).map((x) => `- ${x}`).join("\n")}`).join("\n\n").slice(0, 4000))}`}
              target="_blank" rel="noreferrer noopener" title="Opens Google Translate in your browser with this public text">Translate to English ↗</a></p>
        </>}
      <p className="small" style={{ marginBottom: 0 }}><a {...extLink(m.page)}>Declarations page ↗</a>
        {(m.links ?? []).slice(0, 3).map((l, i) => <span key={i}> · <a {...extLink(l.url)}>{l.title.slice(0, 50)} ↗</a></span>)}</p>
    </div>
  );
}

function Eu({ onAsk }: { onAsk: Ask }) {
  const [all, setAll] = useState<Mep[] | null>(null);
  const [q, setQ] = useState("");
  const [res, setRes] = useState<InsidersEu | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { srv().insidersEu().then((r) => setAll(r.members)).catch((e) => setErr((e as Error).message)); }, []);
  const asked = useRef(0);                  // only the latest click may show its answer
  const look = async (name: string) => {
    if (name.trim().length < 2) return;
    const n = ++asked.current;
    setBusy(true); setErr(null);
    try {
      const r = await srv().insidersEu(name.trim());
      if (n === asked.current) setRes(r);
    } catch (e) { if (n === asked.current) setErr((e as Error).message); } finally { if (n === asked.current) setBusy(false); }
  };
  const list = (all ?? []).filter((m) => !q || `${m.name} ${m.country} ${m.group}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <div className="card">
        <div className="card-head">
          <div><h2>European Parliament</h2><p className="sub" style={{ margin: 0 }}>The EU has no trade reports. MEPs declare paid outside work, board seats, and only those company holdings that could affect policy or give them control, so most list none. Pick a member to read their latest declaration.</p></div>
          {onAsk && <button className="btn sm" onClick={() => onAsk(`Insider & official deep check: EU Parliament${q ? ` member ${q}` : ""}. Declared holdings in listed companies, recent changes, and anything that overlaps their committee work.`)}>✦ Deep check with AI</button>}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); look(q); }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by name, country (DE, FR…) or group; Enter to read a declaration" style={{ maxWidth: 420 }} />
        </form>
        {err && <div className="err">{err}</div>}
        {!all && !err && <p className="muted small">Loading the member list…</p>}
        {all && <p className="muted small">{list.length} of {all.length} members{busy ? " · reading the declaration…" : ""}</p>}
        {all && (
          <div className="ins-mep-list">{list.slice(0, 80).map((m) => (
            <button key={m.id} className="chip" onClick={() => { setQ(m.name); look(m.name); }}>{m.name} <span className="muted">{m.country}</span></button>))}</div>
        )}
      </div>
      {res?.blocked && <div className="err">The declaration could not be fetched: {res.blocked}. The links below open it in your browser.</div>}
      {res?.members.map((m) => <MepCard key={m.id} m={m} />)}
    </>
  );
}
