// Settings > Notifications > Whole market (phone): alerts about every stock of the markets you pick, kept calm.
// What passes your filters is always listed here; how much of it notifies is a separate choice (market.ts `deliver`).
import { useEffect, useState } from "react";
import { DEFAULT_MARKET, FAILS_SHOWN, MARKETS, TOPICS, US, type MAlert, type Market, type Topic } from "./market";
import { allow, configure, effective, follow, getMarketPrefs, getPrefs, refreshUniverse, setMarketPrefs, universeInfo, type MarketPrefs, type MarketStatus,
  type UniverseInfo } from "./client";

const when = (ms: number | undefined) => (!ms ? "never" : new Date(ms).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" }));
const USD = (n: number) => (n >= 1e9 ? `$${n / 1e9}B` : n >= 1e6 ? `$${n / 1e6}M` : n >= 1e3 ? `$${n / 1e3}K` : `$${n}`);
const SIZES = [0, 2e9, 10e9, 50e9, 200e9];
const OFFICIAL_MIN = [[0, "any amount"], [15001, "$15K+"], [50001, "$50K+"], [250001, "$250K+"], [1000001, "$1M+"]] as const;
const BUY_MIN = [50000, 100000, 250000, 1e6, 5e6];
const SELL_MIN = [0, 1e6, 5e6, 10e6, 50e6];
const TIER = { urgent: "Urgent", notable: "Notable", info: "Info" } as const;
const NOW = { urgent: "Only urgent ones (a 10%+ move, a CEO change, bankruptcy, restatement, cyber attack, charges)", notable: "Urgent and notable ones",
  all: "Everything that passes the filters", none: "Nothing: only the daily summary" } as const;
const hours = Array.from({ length: 24 }, (_, h) => h);
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

export function MarketCard({ market, onChange }: { market?: MarketStatus; onChange: () => void }) {
  const [p, setP] = useState<MarketPrefs | null>(null);
  const [uni, setUni] = useState<UniverseInfo>({});
  const [following, setFollowing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(40);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { getMarketPrefs().then(setP); universeInfo().then(setUni); getPrefs().then((x) => setFollowing(x.follow ?? [])); }, []);
  if (!p) return null;
  const f = effective(p), custom = p.preset === "custom";

  async function change(x: Partial<MarketPrefs>, lists = false) {
    setMsg(null);
    if (x.on && !(await allow())) { setMsg("Android did not allow notifications. Turn them on for ProjectInvest in the phone's settings, then try again."); return; }
    const n = await setMarketPrefs(x);
    setP(n);
    try {
      await configure();
      // the lists: rebuilt only when the markets or the size floor changed (refreshUniverse compares), or when 14 days old
      if (n.on) { setBusy(true); setUni(await refreshUniverse(lists)); await configure(); }
    } catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); onChange(); }
  }
  const toggle = <T,>(xs: T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);
  /** In "calm" mode a filter change starts "custom" from the calm values. */
  const own = (x: Partial<MarketPrefs>) => change({ ...(custom ? {} : { ...DEFAULT_MARKET, on: p.on, markets: p.markets }), preset: "custom", ...x });
  /** Reload the markets' lists now: always ends (no stuck button) and says what happened. */
  async function reload() {
    setBusy(true); setMsg(null);
    try {
      const u = await refreshUniverse(true);
      setUni(u);
      await configure();
      const errs = Object.values(u.err ?? {}).filter(Boolean);
      setMsg(errs.length ? `Some lists did not load: ${errs.join(" · ")}` : "Lists reloaded.");
    } catch (e) { setMsg(`The lists did not load: ${(e as Error).message}`); }
    finally { setBusy(false); onChange(); }
  }
  async function doFollow(a: MAlert) {
    const on = !following.includes(a.ticker);
    const n = await follow(a.ticker, a.name, on);
    setFollowing(n.follow);
    setMsg(on ? `Following ${a.ticker}: it now alerts like your own stocks (officials, insiders and its news), under "Alert me about my stocks".` : `${a.ticker} is no longer followed.`);
    onChange();
  }
  const s = market?.status, us = p.markets.some((m) => US.includes(m));

  return (
    <div style={{ marginTop: 16, borderTop: "1px solid var(--border)", paddingTop: 12 }}>
      <label className="check"><input type="checkbox" checked={p.on} onChange={(e) => change({ on: e.target.checked })} /> Also alert me about the whole market</label>
      {p.on && <>
        <div className="chips" style={{ margin: "4px 0 10px" }}>
          {(Object.keys(MARKETS) as Market[]).map((m) => (
            <button key={m} className={`chip${p.markets.includes(m) ? " on" : ""}`} onClick={() => change({ markets: toggle(p.markets, m) }, true)}>{MARKETS[m]}</button>))}
        </div>
        <p className="muted small">Every listed stock of these markets (your own stocks keep their own alerts). Everything found is listed below;
          only some of it notifies, so you are not flooded.</p>
        <div className="chips" style={{ margin: "8px 0" }}>
          <button className={`chip${!custom ? " on" : ""}`} onClick={() => change({ preset: "calm" })}>Only the big things (recommended)</button>
          <button className={`chip${custom ? " on" : ""}`} onClick={() => own({})}>My own choice</button>
        </div>
        {!custom && <p className="muted small">Companies over $10B (US: their public float; most foreign companies report none to the SEC, so
          they count only at "any size"). Notifies right away only for urgent news (a move of 10% or more in a day with the headline behind it, a
          CEO leaving, coming or coming back, bankruptcy, a debt default, a restatement, a cyber attack, criminal charges), at most 3 a day and never 10 pm to 7 am; the notable rest in one summary at 6 pm, and everything is listed here.
          Officials' trades over $50K, insider buys over $250K and 3 or more of a company's own people buying it; probes, regulators, deals and
          CFO or chair changes (from headlines and 8-K filings). Company filings and insiders need the SEC contact (Settings &gt; Data sources).</p>}
        {custom && <div className="small">
          <div className="field"><label>Company size</label>
            <select value={f.minCap} onChange={(e) => own({ minCap: Number(e.target.value) })}>
              {SIZES.map((n) => <option key={n} value={n}>{n ? `over ${USD(n)}` : "any size"}</option>)}
            </select></div>
          <label className="check"><input type="checkbox" checked={f.officials} onChange={(e) => own({ officials: e.target.checked })} /> Officials' trades (Congress, the executive branch; US stocks)</label>
          {f.officials && <div style={{ marginLeft: 24 }}>
            <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
              <label className="check"><input type="checkbox" checked={f.officialBuys} onChange={(e) => own({ officialBuys: e.target.checked })} /> buys</label>
              <label className="check"><input type="checkbox" checked={f.officialSells} onChange={(e) => own({ officialSells: e.target.checked })} /> sells</label>
              <select value={f.officialMin} onChange={(e) => own({ officialMin: Number(e.target.value) })}>
                {OFFICIAL_MIN.map(([n, l]) => <option key={n} value={n}>{l}</option>)}
              </select>
            </div>
            <div className="field"><label>Only these officials (names, comma separated; empty: all)</label>
              <input defaultValue={f.officialNames.join(", ")} placeholder="e.g. Pelosi, Tuberville"
                onBlur={(e) => own({ officialNames: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} /></div>
          </div>}
          <label className="check"><input type="checkbox" checked={f.insiders} onChange={(e) => own({ insiders: e.target.checked })} /> Company insiders (Form 4; US stocks, needs the SEC contact)</label>
          {f.insiders && <div className="row" style={{ gap: 12, flexWrap: "wrap", marginLeft: 24 }}>
            <span>buys over <select value={f.insiderBuyMin} onChange={(e) => own({ insiderBuyMin: Number(e.target.value) })}>
              {BUY_MIN.map((n) => <option key={n} value={n}>{USD(n)}</option>)}</select></span>
            <span>sells <select value={f.insiderSellMin} onChange={(e) => own({ insiderSellMin: Number(e.target.value) })}>
              {SELL_MIN.map((n) => <option key={n} value={n}>{n ? `over ${USD(n)} (not planned ones)` : "never"}</option>)}</select></span>
          </div>}
          <label className="check"><input type="checkbox" checked={f.cluster} onChange={(e) => own({ cluster: e.target.checked })} /> 3 or more insiders buying the same stock within 14 days</label>
          <div className="muted" style={{ margin: "6px 0 4px" }}>Company news (SEC filings, the Justice Department{f.headlines ? ", headlines" : ""}):</div>
          {(Object.keys(TOPICS) as Topic[]).map((t) => (
            <label key={t} className="check"><input type="checkbox" checked={f.topics.includes(t)} onChange={() => own({ topics: toggle(f.topics, t) })} /> {TOPICS[t]}</label>))}
          <label className="check"><input type="checkbox" checked={f.headlines} onChange={(e) => own({ headlines: e.target.checked })} /> Also read headlines (Yahoo; the largest companies in turn, best effort)</label>
          <div className="field"><label>Notify right away</label>
            <select value={f.now} onChange={(e) => own({ now: e.target.value as MarketPrefs["now"] })}>
              {(Object.keys(NOW) as (keyof typeof NOW)[]).map((k) => <option key={k} value={k}>{NOW[k]}</option>)}
            </select></div>
          <div className="field"><label>At most this many right-away alerts a day (the rest go to the summary)</label>
            <select value={f.cap} onChange={(e) => own({ cap: Number(e.target.value) })}>
              {[1, 3, 5, 10, 25].map((n) => <option key={n} value={n}>{n}</option>)}</select></div>
          <div className="field"><label>Daily summary</label>
            <select value={f.summaryHour} onChange={(e) => own({ summaryHour: Number(e.target.value) })}>
              <option value={-1}>none (the list only)</option>{hours.map((h) => <option key={h} value={h}>at {hh(h)}</option>)}</select></div>
          <label className="check"><input type="checkbox" checked={!!f.quiet} onChange={(e) => own({ quiet: e.target.checked ? [22, 7] : null })} /> Quiet hours
            {f.quiet && <> <select value={f.quiet[0]} onChange={(e) => own({ quiet: [Number(e.target.value), f.quiet![1]] })}>{hours.map((h) => <option key={h} value={h}>{hh(h)}</option>)}</select>
              to <select value={f.quiet[1]} onChange={(e) => own({ quiet: [f.quiet![0], Number(e.target.value)] })}>{hours.map((h) => <option key={h} value={h}>{hh(h)}</option>)}</select></>}
          </label>
          <p className="muted">Changing what alerts starts again from now: only reports after the change alert, so a wider filter never floods you.</p>
        </div>}
        <div className="muted small" style={{ marginTop: 6 }}>
          {us && (uni.us ? `US: ${uni.us.n} listed companies (list of ${when(uni.us.at)})` : "US: no list yet")}
          {us && uni.err?.us && (uni.us ? <div>Kept the list of {when(uni.us.at)}: the new one did not load ({uni.err.us}). It tries again next time.</div>
            : <div className="down">{uni.err.us}</div>)}
          {p.markets.includes("tase") && <div>{uni.tase ? `Tel Aviv: ${uni.tase.n} stocks (list of ${when(uni.tase.at)}${uni.tase.via === "Wikidata" ? ", from Wikidata: sizes may be a few years old" : ""}); headlines only: the Tel Aviv exchange's own reports refuse apps` : "Tel Aviv: no list yet"}</div>}
          {p.markets.includes("tase") && uni.err?.tase && (uni.tase
            ? <div>Kept the Tel Aviv list of {when(uni.tase.at)}: the new one did not load ({uni.err.tase}). It tries again next time.</div>
            : <div className="down">{uni.err.tase}</div>)}
          {market && <div>In scope now: {market.stocks} stocks · last market check {when(s?.at)}{market.queue ? ` · ${market.queue} insider reports waiting to be read` : ""}
            {market.dropped ? ` · ${market.dropped} could not be read` : ""}</div>}
          {s && Object.entries(s.err).map(([k, v]) => (s.fails?.[k] ?? FAILS_SHOWN) >= FAILS_SHOWN
            ? <div key={k} className="down">{k}: {v} (the last {s.fails?.[k] ?? FAILS_SHOWN} checks failed)</div>
            : <div key={k}>{k}: the last try did not get through ({v}); it tries again on the next check{s.ok[k] ? ` (last read ${when(s.ok[k])})` : ""}.</div>)}
          <button className="btn sm ghost" style={{ marginTop: 6 }} disabled={busy} onClick={reload}>
            {busy ? "Loading lists…" : "Reload the lists"}</button>
        </div>
      </>}
      {msg && <p className="note small" style={{ marginTop: 8 }}>{msg}</p>}
      {!!market?.alerts.length && (
        <div style={{ marginTop: 12 }}>
          <h3 className="small muted" style={{ margin: "0 0 6px" }}>Market alerts</h3>
          <ul className="alert-list">
            {market.alerts.slice(0, shown).map((a) => (
              <li key={a.id}>
                <button className="link" onClick={() => { window.location.hash = `#/stock/${encodeURIComponent(a.ticker)}`; }}>{a.title}</button>
                <div className="muted small">{TIER[a.tier]}{a.silent ? " (same news as an earlier alert this week)" : ""} · {a.body} · {when(a.at)}
                  {" "}<button className="link" onClick={() => doFollow(a)}>{following.includes(a.ticker) ? "Following ✓" : "Follow"}</button></div>
              </li>
            ))}
          </ul>
          {market.alerts.length > shown && <button className="btn sm ghost" onClick={() => setShown(shown + 60)}>Show more ({market.alerts.length - shown})</button>}
        </div>
      )}
    </div>
  );
}
