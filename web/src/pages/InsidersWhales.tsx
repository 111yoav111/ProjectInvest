// Big trades and 5% filings ("Whales"), funds' holdings and an official's pie (Insiders tab). Everything here comes from filed reports:
// SEC Form 4 / Schedules 13D-13G / Form 13F, and the officials' own trade reports. Nothing is guessed or estimated.
import { type KeyboardEvent, useEffect, useId, useMemo, useState } from "react";
import { api, getBackend, type FundAnswer, type FundHistory, type FundHolding, type FundQuarter, type FundSearch, type OfficialTrade, type WhaleRow, type WhalesAnswer } from "../api";
import { Donut, type Slice } from "../components/Donut";
import { Hint } from "../components/Hint";
import { FAMOUS_INVESTORS, famousByCik, filerMatches, findInvestors, type Famous } from "../famousInvestors";
import { extLink } from "../safe";
import { num, shortDay } from "../format";
import { onShown } from "../onShown";

const short = (x: number, unit: string) => `$${x >= 100 ? Math.round(x) : x.toFixed(1).replace(/\.0$/, "")}${unit}`;
const money = (v: number | null | undefined) => {
  if (v == null) return "—";
  const a = Math.abs(v), sign = v < 0 ? "−" : "";
  return sign + (a >= 1e9 ? short(a / 1e9, "B") : a >= 1e6 ? short(a / 1e6, "M") : a >= 1e3 ? `$${Math.round(a / 1e3)}K` : `$${Math.round(a)}`);
};
const clock = (s: number) => new Date(s * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
/** A filing day ("YYYY-MM-DD") as "Nov 5" in a <time> element, so the exact date stays machine-readable. */
const Day = ({ d, year = false }: { d: string | null | undefined; year?: boolean }) => (d ? <time dateTime={d}>{shortDay(d, year)}</time> : null);
const isTicker = (t: string | null | undefined): t is string => !!t && /^[A-Z][A-Z0-9.\-]{0,6}$/.test(t);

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
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true, timer = 0;
    const tick = () => document.hidden ? undefined : api.insidersWhales!().then((r) => {
      if (!alive) return;
      setD(r); setErr(null);
      window.clearTimeout(timer);
      timer = window.setTimeout(tick, r.partial ? 4000 : 120000);        // filling in: often; then every 2 minutes
    }).catch((e) => { if (alive) { setErr((e as Error).message); timer = window.setTimeout(tick, 30000); } });
    tick();
    const stop = onShown(() => { if (alive) { window.clearTimeout(timer); timer = window.setTimeout(tick, 0); } });
    return () => { alive = false; window.clearTimeout(timer); stop(); };
  }, [retry]);
  const rows = useMemo(() => (d?.rows ?? []).filter((r) =>
    (only === "all" || (only === "stake" ? r.kind === "stake" : r.side === only))
    && (r.kind === "stake" || (r.value ?? 0) >= min) && (!star || r.famous)), [d, only, min, star]);
  if (d?.needs_contact) return <NeedsContact text={d.needs_contact} />;
  const p = d?.progress;
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2><span className={`live-dot ${d?.partial ? "busy" : ""}`} aria-hidden /> Big trades &amp; 5% filings{" "}
            <Hint label="What are big trades and 5% filings?">
              Who is putting big money in or out of a company, from official SEC filings. <b>Big trades</b>: a company's own
              insiders (executives, directors, owners of 10%+) buying or selling $1M or more of its shares. <b>5% filings</b>:
              someone now owns 5% or more of a company. Facts as filed, not advice: insiders sell for many reasons.
            </Hint></h2>
          <p className="sub" style={{ margin: 0 }}>SEC filings, today and the business day before
            {d?.partial && p && p.total > 0 ? ` · reading ${num(p.done)} of ${num(p.total)}` : p?.loaded_at ? ` · checked ${clock(p.loaded_at)}` : ""}</p>
        </div>
        <a className="btn sm" {...extLink(d?.source ?? "https://www.sec.gov/edgar/search/")}>SEC ↗</a>
      </div>
      <div className="whale-filters">
        <div className="seg">{(["all", "buy", "sell", "stake"] as Only[]).map((k) => (
          <button key={k} className={only === k ? "on" : ""} aria-pressed={only === k} onClick={() => setOnly(k)}>{k === "all" ? "All" : k === "buy" ? "Buys" : k === "sell" ? "Sells" : "5% filings"}</button>))}</div>
        {only !== "stake" && <div className="seg">{SIZES.map((s) => <button key={s} className={min === s ? "on" : ""} aria-pressed={min === s} onClick={() => setMin(s)}>${s / 1e6}M+</button>)}</div>}
        <button className={`chip ${star ? "on" : ""}`} aria-pressed={star} onClick={() => setStar(!star)}>★ Well-known</button>
      </div>
      {err && <div className="err">{err} <button className="btn sm" onClick={() => { setErr(null); setRetry((n) => n + 1); }}>Retry</button></div>}
      {p?.failed ? <div className="warn-box">{p.failed} filing{p.failed === 1 ? "" : "s"} could not be read; they are asked again on the next check.</div> : null}
      {p?.error && d?.rows.length ? <div className="warn-box">The last check stopped early ({p.error}); showing the one before.</div> : null}
      {!d && !err && <div className="skeleton" style={{ height: 160 }} />}
      {d && !rows.length && <p className="muted">{d.partial ? "Reading today's filings…" : "Nothing this size filed today or the business day before."}</p>}
      <ul className="whale-list">
        {rows.slice(0, 120).map((r, i) => <WhaleItem key={`${r.url}${r.side ?? ""}${i}`} r={r} onCompany={onCompany} />)}
      </ul>
      <p className="small muted" style={{ marginBottom: 0 }}>Form 4: officers, directors and 10% owners report their buys and sells (open market or private) within
        2 business days; awards, gifts and option exercises are left out. 13D / 13G: filed on passing 5% of a company, and again when the stake
        changes (an update can be a cut or an exit). 13D: may seek influence; 13G: passive.</p>
    </div>
  );
}

function WhaleItem({ r, onCompany }: { r: WhaleRow; onCompany: (t: string) => void }) {
  const tag = r.kind === "stake" ? (r.amended ? "5% update" : "5% filing") : r.side === "buy" ? "Buy" : "Sell";
  const cls = r.kind === "stake" ? "stake" : r.side === "buy" ? "up" : "down";
  return (
    <li className={`whale ${r.famous ? "famous" : ""}`}>
      <span className={`whale-tag ${cls}`} title={r.kind === "stake" ? `Schedule ${r.form}${r.amended ? " amendment" : ""}` : "Form 4"}>{tag}</span>
      <div className="whale-main">
        <div className="whale-top">
          {r.kind === "trade" && <b className={`whale-value ${cls}`}>{money(r.value)}</b>}
          {isTicker(r.ticker) ? <button className="ticker-chip" onClick={() => onCompany(r.ticker!)}>{r.ticker}</button> : null}
          <span className="whale-co">{r.company}</span>
        </div>
        <div className="whale-sub">
          {r.famous && <b className="whale-star" title="A well-known investor">★</b>} {r.who}{r.role ? <span className="muted"> · {r.role}</span> : null}
          {r.kind === "stake" && <span className="muted"> · {r.form}{r.form === "13G" ? " (passive)" : ""}</span>}
          {r.kind === "trade" && r.price ? <span className="muted"> · {num(Math.round(r.shares ?? 0))} sh @ ${r.price.toFixed(2)}</span> : null}
          {r.security && !/^common/i.test(r.security) ? <span className="muted"> · {r.security}</span> : null}
          {r.plan && <span className="muted" title="Planned in advance (10b5-1 plan)"> · planned</span>}
        </div>
      </div>
      <div className="whale-when">
        <span><Day d={r.filed} /></span>
        {r.kind === "trade" && r.date !== r.filed && <span className="muted small">traded <Day d={r.date} /></span>}
        <a className="small whale-link" {...extLink(r.url)}>filing ↗</a>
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
  const people = useMemo(() => (q.trim().length >= 2 ? findInvestors(q) : FAMOUS_INVESTORS), [q]);
  const find = (text: string) => {                   // the SEC's full-text search, for funds not on the list
    if (text.trim().length < 2) return;
    setBusy(true); setErr(null);
    api.insidersFunds!(text.trim()).then(setD).catch((e) => setErr((e as Error).message)).finally(() => setBusy(false));
  };
  if (d?.needs_contact) return <NeedsContact text={d.needs_contact} />;
  return (
    <div className="card">
      <h2>Famous investors &amp; funds</h2>
      <p className="sub">What their fund held at the last quarter's end, from its Form 13F.</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (!findInvestors(q).length) find(q); }}>
        <input value={q} onChange={(e) => { setQ(e.target.value); setD(null); }} placeholder="Warren Buffett, Michael Burry, Pershing Square…" aria-label="Search investors and funds" />
        <button className="btn primary" style={{ flex: "none" }} disabled={busy || q.trim().length < 2} onClick={(e) => { e.preventDefault(); find(q); }}>{busy ? "…" : "Search the SEC"}</button>
      </form>
      {people.length ? (
        <ul className="investor-grid">{people.map((f) => <InvestorCard key={f.cik} f={f} onOpen={onInvestor} />)}</ul>
      ) : <p className="muted" style={{ marginTop: 10 }}>Not on the list: search the SEC for the fund's name.</p>}
      {err && <div className="err" style={{ marginTop: 10 }}>{err}</div>}
      {d && (d.matches.length ? (<>
        <h3 className="fund-found">Funds at the SEC matching “{d.query}”</h3>
        <ul className="fund-list">{d.matches.map((m) => (
          <li key={m.cik}><button className="fund-pick" onClick={() => onInvestor(m.cik)}><b>{m.name}</b>
            {m.last_filed && <span className="muted small">last 13F <Day d={m.last_filed} /></span>}<span aria-hidden>›</span></button></li>))}</ul>
      </>) : <p className="muted" style={{ marginTop: 10 }}>No 13F filer matches “{d.query}”.</p>)}
      <p className="small muted" style={{ marginBottom: 0 }}>Every manager of over $100M in US stocks files a 13F each quarter, up to 45 days after it ends.
        It shows the fund's US-listed holdings, not the person's whole wealth.</p>
    </div>
  );
}

function InvestorCard({ f, onOpen }: { f: Famous; onOpen: (cik: number) => void }) {
  return (
    <li><button className="investor-card" onClick={() => onOpen(f.cik)}>
      <b>{f.person}</b><span className="muted small">{f.fund}</span>
      {f.note && <span className="small investor-note">{f.note}</span>}
    </button></li>
  );
}

type Show = "all" | "new" | "added" | "reduced";
const opened = new Map<number, { at: number; d: FundAnswer }>();
export function Investor({ cik, onBack }: { cik: number; onBack: () => void }) {
  const [d, setD] = useState<FundAnswer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [show, setShow] = useState<Show>("all");
  useEffect(() => {
    let alive = true;
    const hit = opened.get(cik);                       // back and forth between funds: no wait (a 13F changes once a quarter)
    if (hit && Date.now() - hit.at < 600_000) { setD(hit.d); setErr(null); return; }
    setD(null); setErr(null);
    api.insidersFund!(cik).then((r) => { if (!r.needs_contact) opened.set(cik, { at: Date.now(), d: r }); if (alive) setD(r); })
      .catch((e) => alive && setErr((e as Error).message));
    return () => { alive = false; };
  }, [cik]);
  const longs = useMemo(() => (d?.holdings ?? []).filter((h) => !h.put_call), [d]);
  const slices = useMemo<Slice[]>(() => {
    const top = longs.slice(0, 30).map((h, i) => ({ key: h.cusip, label: h.name, value: h.value, order: i }));
    const rest = longs.slice(30);
    return rest.length ? [...top, { key: "rest", label: `${rest.length} smaller holdings`, value: rest.reduce((a, h) => a + h.value, 0), order: 99 }] : top;
  }, [longs]);
  if (d?.needs_contact) return <NeedsContact text={d.needs_contact} />;
  const fam = famousByCik(cik);
  // the famous list names a filer number: the SEC's own name for it must match, or nothing is shown
  if (d && fam && !filerMatches(fam, d.name))
    return <div className="err">The SEC filer {cik} is “{d.name}”, not {fam.fund} ({fam.person}): not shown. Search the fund's name instead.</div>;
  const list = longs.filter((h) => show === "all" || h.change === show);
  const n = (k: string) => longs.filter((h) => h.change === k).length;
  return (
    <>
      <div className="card ins-bar">
        <button className="btn sm" onClick={onBack}>← Funds</button>
        <h2 style={{ margin: 0 }}>{fam ? fam.person : d?.name ?? "…"}{fam && d && <span className="muted small fund-of"> {d.name}</span>}</h2>
        {d && <a className="btn sm" style={{ marginLeft: "auto" }} {...extLink(d.url)}>13F ↗</a>}
      </div>
      {fam?.note && <p className="small investor-note" style={{ margin: "0 0 10px" }}>{fam.note}</p>}
      {err && <div className="err">{err}</div>}
      {!d && !err && <div className="skeleton" style={{ height: 300 }} />}
      {d && <>
        <div className="ins-tiles fund-tiles">
          <div className="tile"><div className="label">Holdings on <Day d={d.period} year /></div><div className="value">{money(d.total)}</div></div>
          <div className="tile"><div className="label">Stocks</div><div className="value">{longs.length}</div></div>
          <div className="tile fund-change-tile"><div className="label">Changes{d.previous_period ? <> since <Day d={d.previous_period} /></> : ""}</div><div className="value fund-changes">
            <span className="up">{n("new")} new</span> · <span className="up">{n("added")} up</span> · <span className="down">{n("reduced")} down</span> · <span className="down">{d.sold_out.length} out</span></div></div>
        </div>
        {d.warnings?.map((w) => <div key={w} className="warn-box">Check the filing: {w}.</div>)}
        <div className="grid grid-2">
          <div className="card">
            <h2>By value</h2>
            <Donut slices={slices} currency="USD" centerLabel="13F total" />
            <p className="small muted" style={{ marginBottom: 0 }}>Filed <Day d={d.filed} year />{d.previous_period ? <> · changes since <Day d={d.previous_period} year /></> : ""}
              {d.amended_since.length ? ` · includes amendment ${d.amended_since.join(", ")}` : ""}. {d.note}</p>
          </div>
          <div className="card">
            <div className="card-head"><h2>Holdings</h2>
              <div className="seg">{(["all", "new", "added", "reduced"] as Show[]).map((k) => (
                <button key={k} className={show === k ? "on" : ""} aria-pressed={show === k} onClick={() => setShow(k)}>{k === "all" ? "All" : k[0].toUpperCase() + k.slice(1)}</button>))}</div></div>
            <div className="table-wrap"><table className="compact-table">
              <thead><tr><th>Company</th><th className="hide-sm">Weight</th><th>Value</th><th>Change</th></tr></thead>
              <tbody>{list.slice(0, 80).map((h) => <HoldingRow key={h.cusip} h={h} cik={cik} />)}</tbody>
            </table></div>
            {d.sold_out.length > 0 && show === "all" && <p className="small" style={{ marginBottom: 0 }}><b className="down">Sold out:</b> {d.sold_out.slice(0, 12).map((h) => h.name).join(" · ")}
              {d.sold_out.length > 12 ? ` and ${d.sold_out.length - 12} more` : ""}</p>}
          </div>
        </div>
      </>}
    </>
  );
}

function HoldingRow({ h, cik }: { h: FundHolding; cik: number }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const ch = h.change === "new" ? <span className="badge up">NEW</span>
    : h.change === "added" ? <span className="up">+{h.change_pct}%</span>
    : h.change === "reduced" ? <span className="down">{h.change_pct}%</span>
    : h.split ? <span className="muted" title="The share count changed by a stock split, not a trade">split {h.split}</span> : <span className="muted">—</span>;
  const name = <><b>{h.name}</b> <span className="muted small hide-sm">{h.class}</span></>;
  const can = !!getBackend().insidersFundHistory;          // a holding's last 8 quarters (tap to open)
  return <>
    <tr className={open ? "pos-open" : undefined}>
      <td>{can ? <button className="pos-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>{name}</button> : name}</td>
      <td className="hide-sm">{h.weight?.toFixed(1)}%</td><td>{money(h.value)}</td><td>{ch}</td></tr>
    {open && <tr className="pos-row" id={id}><td colSpan={4}><PositionSpark cik={cik} cusip={h.cusip} name={h.name} /></td></tr>}
  </>;
}

// ---------------------------------------------------------------- one holding over the last 8 quarters (tap a row)
const count = (v: number) => v >= 1e9 ? `${(v / 1e9).toFixed(1).replace(/\.0$/, "")}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1).replace(/\.0$/, "")}M`
  : v >= 1e4 ? `${Math.round(v / 1e3)}K` : num(Math.round(v));
const moved = (q: FundQuarter) => q.split ? `split ${q.split}` : q.change === "new" ? "new" : q.change === "sold" ? "sold"
  : q.change === "added" || q.change === "cut" ? `${q.change_pct! > 0 ? "+" : "−"}${Math.abs(q.change_pct!)}%` : "";
const sayQ = (q: FundQuarter) => !q.read ? `${shortDay(q.period, true)}: filing could not be read`
  : `${shortDay(q.period, true)}: ${q.shares ? `${count(q.shares)} sh · ${money(q.value)}` : "not held"}${moved(q) ? ` · ${moved(q)}` : ""}`;
const cache = new Map<string, FundHistory>();              // finished answers, per fund and holding (filings never change)
const SW = 320, SH = 64, SP = 9;

export function PositionSpark({ cik, cusip, name }: { cik: number; cusip: string; name: string }) {
  const key = `${cik}:${cusip}`;
  const [d, setD] = useState<FundHistory | null>(() => cache.get(key) ?? null);
  const [err, setErr] = useState<string | null>(null);
  const [late, setLate] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  useEffect(() => {
    if (cache.has(key)) return;
    let alive = true, timer = 0;
    const until = Date.now() + 120_000;                       // never a spinner forever: after 2 minutes, show what came
    const tick = () => api.insidersFundHistory!(cik, cusip).then((r) => {
      if (!alive) return;
      setD(r);
      if (r.error) setErr(r.error);
      else if (r.partial && Date.now() < until) timer = window.setTimeout(tick, 1500);
      else if (r.partial) setLate(true);
      else if (!r.needs_contact) cache.set(key, r);
    }).catch((e) => alive && setErr((e as Error).message));
    tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [key, cik, cusip]);
  const qs = d?.quarters ?? [];
  const pts = useMemo(() => {
    // the line is drawn in today's shares (a 4:1 split is not a jump); the readout says the shares as filed
    const adj = qs.map((q) => q.shares), n = Math.max(qs.length, 2);
    for (let i = qs.length - 1, f = 1; i >= 0; i--) {
      if (adj[i] != null) adj[i]! *= f;
      const m = /^(\d+):(\d+)$/.exec(qs[i].split ?? "");
      if (m) f *= Number(m[1]) / Number(m[2]);
    }
    const max = Math.max(1, ...adj.map((v) => v ?? 0));
    return qs.map((q, i) => ({ q, x: SP + (i * (SW - 2 * SP)) / (n - 1), y: adj[i] == null ? null : SH - SP - ((adj[i]! / max) * (SH - 2 * SP)) }));
  }, [qs]);
  if (d?.needs_contact) return <p className="small muted">{d.needs_contact}</p>;
  if (err && !qs.length) return <p className="small down">{err}</p>;
  if (!qs.length) return <div className="skeleton pos-skel" aria-label="Reading the quarters" />;
  const path = pts.map((p, i) => p.y == null ? "" : `${i && pts[i - 1].y != null ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join("");
  const at = sel ?? pts.length - 1, cur = pts[at];
  const key2 = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); setSel(Math.min(pts.length - 1, Math.max(0, at + (e.key === "ArrowLeft" ? -1 : 1)))); }
  };
  return (
    <figure className="pos-spark">
      <svg viewBox={`0 0 ${SW} ${SH}`} role="img" tabIndex={0} onKeyDown={key2} onMouseLeave={() => setSel(null)}
           aria-label={`${name}, shares held at each quarter's end: ${qs.map(sayQ).join("; ")}`}>
        <line x1={SP} x2={SW - SP} y1={SH - SP} y2={SH - SP} className="pos-base" />
        <path d={path} className="pos-line" />
        {pts.map((p, i) => p.y == null ? null : <PosMark key={p.q.period} x={p.x} y={p.y} q={p.q} on={i === at} />)}
        {pts.map((p, i) => <rect key={`h${p.q.period}`} x={p.x - (SW - 2 * SP) / Math.max(pts.length - 1, 1) / 2} y={0} width={(SW - 2 * SP) / Math.max(pts.length - 1, 1)} height={SH}
          className="pos-hit" onMouseEnter={() => setSel(i)} onClick={() => setSel(i)} />)}
      </svg>
      <figcaption>
        <span className="pos-ends muted small"><Day d={qs[0].period} year /><Day d={qs[qs.length - 1].period} year /></span>
        <span className="small" aria-live="polite">{sayQ(cur.q)}</span>
        {(d!.partial || late) && <span className="muted small"> · {late ? "some quarters are still loading: reopen later" : `reading ${d!.done} of ${d!.total || "…"}`}</span>}
        {d!.failed > 0 && !d!.partial && <span className="muted small"> · {d!.failed} filing{d!.failed === 1 ? "" : "s"} could not be read</span>}
        {d!.amended.length > 0 && <span className="muted small"> · amendments applied</span>}
      </figcaption>
      {d!.warnings.map((w) => <div key={w} className="warn-box small">Check the filing: {w}.</div>)}
    </figure>
  );
}

/** A quarter's dot: ▲ new or added, ▼ cut or sold, a ring for a split, a small dot otherwise. */
function PosMark({ x, y, q, on }: { x: number; y: number; q: FundQuarter; on: boolean }) {
  const r = on ? 5 : 4;
  const shape = q.split ? <circle cx={x} cy={y} r={r} className="pos-split" />
    : q.change === "new" || q.change === "added" ? <path d={`M${x},${y - r - 1}L${x + r},${y + r - 1}L${x - r},${y + r - 1}Z`} className="pos-up" />
    : q.change === "cut" || q.change === "sold" ? <path d={`M${x},${y + r + 1}L${x + r},${y - r + 1}L${x - r},${y - r + 1}Z`} className="pos-down" />
    : <circle cx={x} cy={y} r={on ? 4 : 2.5} className="pos-dot" />;
  return <g>{on && <circle cx={x} cy={y} r={r + 4} className="pos-ring" />}{shape}</g>;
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
        <div className="seg"><button className={which === "buy" ? "on" : ""} aria-pressed={which === "buy"} onClick={() => setWhich("buy")}>Bought</button>
          <button className={which === "sell" ? "on" : ""} aria-pressed={which === "sell"} onClick={() => setWhich("sell")}>Sold</button></div>
      </div>
      {slices.length ? <Donut slices={slices} currency="USD" centerLabel="at least" onSelect={(k) => isTicker(k) && onCompany(k)} />
        : <p className="muted">No {which === "buy" ? "buys" : "sells"} in these reports.</p>}
      <p className="small muted" style={{ marginBottom: 0 }}>Trades, not holdings. Each slice adds the low end of the filed ranges.</p>
    </div>
  );
}
