// Whale alerts, big investors and an official's pie (Insiders tab). Everything here comes from filed reports:
// SEC Form 4 / Schedules 13D-13G / Form 13F, and the officials' own trade reports. Nothing is guessed or estimated.
import { useEffect, useMemo, useState } from "react";
import { api, type FundAnswer, type FundHolding, type FundSearch, type OfficialTrade, type WhaleRow, type WhalesAnswer } from "../api";
import { Donut, type Slice } from "../components/Donut";

const money = (v: number | null | undefined) => v == null ? "—" : Math.abs(v) >= 1e9 ? `$${(v / 1e9).toFixed(2)}B`
  : Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e3 ? `$${Math.round(v / 1e3)}K` : `$${Math.round(v)}`;
const day = (d: string) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");
const isTicker = (t: string | null | undefined): t is string => !!t && /^[A-Z][A-Z0-9.\-]{0,6}$/.test(t);
const SUGGEST = ["Berkshire Hathaway", "Pershing Square", "Scion Asset Management", "Duquesne Family Office", "Appaloosa",
  "Bridgewater Associates", "Third Point", "Tiger Global", "ARK Investment Management", "Soros Fund Management"];

function NeedsContact({ text }: { text: string }) {
  return (
    <div className="card empty">
      <h2>One step first</h2>
      <p>{text}</p>
      <a className="btn primary" href="#/settings">Open Settings</a>
    </div>
  );
}

// ---------------------------------------------------------------- whale alerts
type Only = "all" | "buy" | "sell" | "stake";
const SIZES = [1e6, 1e7, 1e8];
export function Whales({ onCompany }: { onCompany: (t: string) => void }) {
  const [d, setD] = useState<WhalesAnswer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [only, setOnly] = useState<Only>("all");
  const [min, setMin] = useState(1e6);
  const [star, setStar] = useState(false);
  useEffect(() => {
    let alive = true, timer = 0;
    const tick = () => api.insidersWhales!().then((r) => {
      if (!alive) return;
      setD(r); setErr(null);
      timer = window.setTimeout(tick, r.partial ? 4000 : 120000);        // filling in: often; then every 2 minutes
    }).catch((e) => { if (alive) { setErr((e as Error).message); timer = window.setTimeout(tick, 30000); } });
    tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);
  const rows = useMemo(() => (d?.rows ?? []).filter((r) =>
    (only === "all" || (only === "stake" ? r.kind === "stake" : r.side === only))
    && (r.kind === "stake" || (r.value ?? 0) >= min) && (!star || r.famous)), [d, only, min, star]);
  if (d?.needs_contact) return <NeedsContact text={d.needs_contact} />;
  const p = d?.progress;
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2><span className={`live-dot ${d?.partial ? "busy" : ""}`} aria-hidden /> Whale alerts</h2>
          <p className="sub" style={{ margin: 0 }}>Straight from SEC filings, minutes after they are filed · today and the business day before
            {p && p.total > 0 ? ` · ${p.done.toLocaleString()} of ${p.total.toLocaleString()} filings read` : ""}</p>
        </div>
        <a className="btn sm" href={d?.source ?? "https://www.sec.gov/edgar/search/"} target="_blank" rel="noreferrer noopener">SEC ↗</a>
      </div>
      <div className="whale-filters">
        <div className="seg">{(["all", "buy", "sell", "stake"] as Only[]).map((k) => (
          <button key={k} className={only === k ? "on" : ""} onClick={() => setOnly(k)}>{k === "all" ? "All" : k === "buy" ? "Buys" : k === "sell" ? "Sells" : "5%+ stakes"}</button>))}</div>
        {only !== "stake" && <div className="seg">{SIZES.map((s) => <button key={s} className={min === s ? "on" : ""} onClick={() => setMin(s)}>${s / 1e6}M+</button>)}</div>}
        <button className={`chip ${star ? "on" : ""}`} aria-pressed={star} onClick={() => setStar(!star)}>★ Well-known</button>
      </div>
      {err && <div className="err">{err}</div>}
      {!d && !err && <div className="skeleton" style={{ height: 160 }} />}
      {d && !rows.length && <p className="muted">{d.partial ? "Reading today's filings…" : "Nothing this size filed today or the business day before."}</p>}
      <ul className="whale-list">
        {rows.slice(0, 120).map((r, i) => <WhaleItem key={`${r.url}${r.side ?? ""}${i}`} r={r} onCompany={onCompany} />)}
      </ul>
      <p className="small muted" style={{ marginBottom: 0 }}>Form 4: a company's officers, directors and 10% owners must report a trade within 2 business days.
        13D / 13G: anyone passing 5% of a company (13D: may seek influence; 13G: passive). Open-market trades only: awards, gifts and option exercises are left out.</p>
    </div>
  );
}

function WhaleItem({ r, onCompany }: { r: WhaleRow; onCompany: (t: string) => void }) {
  const tag = r.kind === "stake" ? (r.amended ? `${r.form} update` : `new ${r.form}`) : r.side === "buy" ? "Buy" : "Sell";
  const cls = r.kind === "stake" ? "stake" : r.side === "buy" ? "up" : "down";
  return (
    <li className={`whale ${r.famous ? "famous" : ""}`}>
      <span className={`whale-tag ${cls}`}>{tag}</span>
      <div className="whale-main">
        <div className="whale-top">
          {r.kind === "trade" && <b className={`whale-value ${cls}`}>{money(r.value)}</b>}
          {isTicker(r.ticker) ? <button className="ticker-chip" onClick={() => onCompany(r.ticker!)}>{r.ticker}</button> : null}
          <span className="whale-co">{r.company}</span>
        </div>
        <div className="whale-sub">
          {r.famous && <b className="whale-star" title="A well-known investor">★</b>} {r.who}{r.role ? <span className="muted"> · {r.role}</span> : null}
          {r.kind === "trade" && r.price ? <span className="muted"> · {Math.round(r.shares ?? 0).toLocaleString()} sh @ ${r.price.toFixed(2)}</span> : null}
          {r.plan && <span className="muted" title="Sold under a pre-arranged 10b5-1 plan"> · planned</span>}
        </div>
      </div>
      <div className="whale-when">
        <span>{day(r.filed)}</span>
        {r.kind === "trade" && r.date !== r.filed && <span className="muted small">traded {day(r.date)}</span>}
        <a className="small" href={r.url} target="_blank" rel="noreferrer noopener">filing ↗</a>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- big investors (13F)
export function Investors({ onInvestor }: { onInvestor: (cik: number) => void }) {
  const [q, setQ] = useState("");
  const [d, setD] = useState<FundSearch | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const find = (text: string) => {
    if (text.trim().length < 2) return;
    setQ(text); setBusy(true); setErr(null);
    api.insidersFunds!(text.trim()).then(setD).catch((e) => setErr((e as Error).message)).finally(() => setBusy(false));
  };
  if (d?.needs_contact) return <NeedsContact text={d.needs_contact} />;
  return (
    <div className="card">
      <h2>Big investors</h2>
      <p className="sub">What a fund held at the end of the last quarter, from its Form 13F (every manager over $100M files one).</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); find(q); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="A fund or an investor: Berkshire Hathaway, Pershing Square…" aria-label="Search big investors" />
        <button className="btn primary" style={{ flex: "none" }} disabled={busy || q.trim().length < 2}>{busy ? "…" : "Find"}</button>
      </form>
      <div className="chips" style={{ marginTop: 10 }}>{(d?.suggest ?? SUGGEST).map((s) => <button key={s} className="chip" onClick={() => find(s)}>{s}</button>)}</div>
      {err && <div className="err" style={{ marginTop: 10 }}>{err}</div>}
      {d && (d.matches.length ? (
        <ul className="fund-list">{d.matches.map((m) => (
          <li key={m.cik}><button className="fund-pick" onClick={() => onInvestor(m.cik)}><b>{m.name}</b>
            {m.last_filed && <span className="muted small">last 13F {day(m.last_filed)}</span>}<span aria-hidden>›</span></button></li>))}</ul>
      ) : <p className="muted" style={{ marginTop: 10 }}>No 13F filer matches “{d.query}”. Try the fund's name rather than the person's.</p>)}
    </div>
  );
}

type Show = "all" | "new" | "added" | "reduced";
export function Investor({ cik, onBack }: { cik: number; onBack: () => void }) {
  const [d, setD] = useState<FundAnswer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [show, setShow] = useState<Show>("all");
  useEffect(() => {
    let alive = true;
    setD(null); setErr(null);
    api.insidersFund!(cik).then((r) => alive && setD(r)).catch((e) => alive && setErr((e as Error).message));
    return () => { alive = false; };
  }, [cik]);
  const longs = useMemo(() => (d?.holdings ?? []).filter((h) => !h.put_call), [d]);
  const slices = useMemo<Slice[]>(() => {
    const top = longs.slice(0, 30).map((h, i) => ({ key: h.cusip, label: h.name, value: h.value, order: i }));
    const rest = longs.slice(30);
    return rest.length ? [...top, { key: "rest", label: `${rest.length} smaller holdings`, value: rest.reduce((a, h) => a + h.value, 0), order: 99 }] : top;
  }, [longs]);
  if (d?.needs_contact) return <NeedsContact text={d.needs_contact} />;
  const list = longs.filter((h) => show === "all" || h.change === show);
  const n = (k: string) => longs.filter((h) => h.change === k).length;
  return (
    <>
      <div className="card ins-bar">
        <button className="btn sm" onClick={onBack}>← Big investors</button>
        <h2 style={{ margin: 0 }}>{d?.name ?? "…"}</h2>
        {d && <a className="btn sm" style={{ marginLeft: "auto" }} href={d.url} target="_blank" rel="noreferrer noopener">13F ↗</a>}
      </div>
      {err && <div className="err">{err}</div>}
      {!d && !err && <div className="skeleton" style={{ height: 300 }} />}
      {d && <>
        <div className="ins-tiles">
          <div className="tile"><div className="label">Holdings on {day(d.period)} {d.period.slice(0, 4)}</div><div className="value">{money(d.total)}</div></div>
          <div className="tile"><div className="label">Stocks</div><div className="value">{longs.length}</div></div>
          <div className="tile"><div className="label">New</div><div className="value up">{n("new")}</div></div>
          <div className="tile"><div className="label">Added · cut</div><div className="value"><span className="up">{n("added")}</span> · <span className="down">{n("reduced")}</span></div></div>
          <div className="tile"><div className="label">Sold out</div><div className="value down">{d.sold_out.length}</div></div>
        </div>
        <div className="grid grid-2">
          <div className="card">
            <h2>By value</h2>
            <Donut slices={slices} currency="USD" centerLabel="13F total" />
            <p className="small muted" style={{ marginBottom: 0 }}>Filed {day(d.filed)} {d.filed.slice(0, 4)}{d.previous_period ? ` · changes since ${day(d.previous_period)} ${d.previous_period.slice(0, 4)}` : ""}
              {d.amended_since.length ? ` · amended on ${d.amended_since.map(day).join(", ")}: check the filing` : ""}. {d.note}</p>
          </div>
          <div className="card">
            <div className="card-head"><h2>Holdings</h2>
              <div className="seg">{(["all", "new", "added", "reduced"] as Show[]).map((k) => (
                <button key={k} className={show === k ? "on" : ""} onClick={() => setShow(k)}>{k === "all" ? "All" : k[0].toUpperCase() + k.slice(1)}</button>))}</div></div>
            <div className="table-wrap"><table className="compact-table">
              <thead><tr><th>Company</th><th>Weight</th><th>Value</th><th>Change</th></tr></thead>
              <tbody>{list.slice(0, 80).map((h) => <HoldingRow key={h.cusip} h={h} />)}</tbody>
            </table></div>
            {d.sold_out.length > 0 && show === "all" && <p className="small" style={{ marginBottom: 0 }}><b className="down">Sold out:</b> {d.sold_out.slice(0, 12).map((h) => h.name).join(" · ")}
              {d.sold_out.length > 12 ? ` and ${d.sold_out.length - 12} more` : ""}</p>}
          </div>
        </div>
      </>}
    </>
  );
}

function HoldingRow({ h }: { h: FundHolding }) {
  const ch = h.change === "new" ? <span className="badge up">NEW</span>
    : h.change === "added" ? <span className="up">+{h.change_pct}%</span>
    : h.change === "reduced" ? <span className="down">{h.change_pct}%</span> : <span className="muted">—</span>;
  return <tr><td><b>{h.name}</b> <span className="muted small">{h.class}</span></td><td>{h.weight?.toFixed(1)}%</td><td>{money(h.value)}</td><td>{ch}</td></tr>;
}

// ---------------------------------------------------------------- an official's pie (from their trade reports)
export function PersonPie({ trades, onCompany }: { trades: OfficialTrade[]; onCompany: (t: string) => void }) {
  const [which, setWhich] = useState<"buy" | "sell">("buy");
  const slices = useMemo<Slice[]>(() => {
    const by = new Map<string, { value: number; n: number }>();
    for (const t of trades) {
      const s = t.tx === "buy" ? "buy" : t.tx.startsWith("sell") ? "sell" : null;
      if (s !== which) continue;
      const k = t.ticker || t.asset.slice(0, 40);
      const b = by.get(k) ?? { value: 0, n: 0 };
      b.value += t.amount_min ?? 0; b.n += 1;
      by.set(k, b);
    }
    return [...by.entries()].sort((a, b) => b[1].value - a[1].value)
      .map(([k, v], i) => ({ key: k, label: k, sub: `${v.n} trade${v.n === 1 ? "" : "s"}`, value: v.value, order: i }));
  }, [trades, which]);
  return (
    <div className="card">
      <div className="card-head">
        <h2>{which === "buy" ? "What they bought" : "What they sold"}</h2>
        <div className="seg"><button className={which === "buy" ? "on" : ""} onClick={() => setWhich("buy")}>Bought</button>
          <button className={which === "sell" ? "on" : ""} onClick={() => setWhich("sell")}>Sold</button></div>
      </div>
      {slices.length ? <Donut slices={slices} currency="USD" centerLabel="at least" onSelect={(k) => isTicker(k) && onCompany(k)} />
        : <p className="muted">No {which === "buy" ? "buys" : "sells"} in these reports.</p>}
      <p className="small muted" style={{ marginBottom: 0 }}>From their filed trade reports, by stock. Amounts are filed as ranges, so each slice is the low
        end ("at least"). Trades only: officials report their full holdings once a year, so this is not a portfolio.</p>
    </div>
  );
}
