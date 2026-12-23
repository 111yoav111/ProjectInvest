// Settings > Notifications (phone): alerts when an official or a company insider buys or sells one of your stocks,
// or when major news breaks about it. Officials and news are checked in the background (notify/runner.ts), about
// every 30 minutes; company insiders when the app opens (notify/client.ts).
import { Info } from "../components/Info";
import { useEffect, useRef, useState } from "react";
import { allow, askExemption, checkNow, clockStatus, configure, getMarketPrefs, getPrefs, onAppOpen, openNotificationSettings, setPrefs, status, testNote, type ClockStatus, type NotifyPrefs } from "./client";
import { MarketCard } from "./MarketCard";
import type { MarketStatus } from "./client";
import type { Alert, Status } from "./watch";

/** No smooth scrolling when the phone asks for less motion, or with Look > motion off. */
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off";
const hours = Array.from({ length: 24 }, (_, h) => h);
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
const when = (ms: number | undefined) => (!ms ? "never" : new Date(ms).toLocaleString("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit" }));

/** Android itself does not show this app's notifications (turned off there, or taken back after months unused). */
export function Blocked({ clock }: { clock: ClockStatus | null }) {
  if (clock?.allowed !== false) return null;
  return <div className="note" role="alert" style={{ margin: "6px 0" }}><b className="down">Android is blocking ProjectInvest's notifications.</b> Alerts
    are found but never shown. <button className="btn sm primary" onClick={() => { openNotificationSettings().catch((e) => alert((e as Error).message)); }}>Turn on</button></div>;
}
export function NotificationsCard() {
  const [p, setP] = useState<NotifyPrefs | null>(null);
  const [st, setSt] = useState<{ status: Status; alerts: Alert[]; market?: MarketStatus } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState<ClockStatus | null>(null);
  const [marketOn, setMarketOn] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const refresh = () => status().then(setSt);

  useEffect(() => {
    getPrefs().then(setP); refresh(); clockStatus().then(setClock); getMarketPrefs().then((m) => setMarketOn(m.on));
    const vis = () => { if (document.visibilityState === "visible") clockStatus().then(setClock); };   // back from Android's question
    document.addEventListener("visibilitychange", vis);
    return () => document.removeEventListener("visibilitychange", vis);
  }, []);
  // opened from a tapped alert: show the list
  useEffect(() => { if (window.location.hash.includes("alerts=1")) setTimeout(() => ref.current?.scrollIntoView({ behavior: still() ? "auto" : "smooth" }), 200); }, []);
  if (!p) return null;

  async function change(x: Partial<NotifyPrefs>) {
    setMsg(null);
    if (x.enabled && !(await allow())) { setMsg("Android did not allow notifications. Turn them on for ProjectInvest in the phone's settings, then try again."); return; }
    const n = await setPrefs(x);
    setP(n);
    try {
      await configure(n);
      if (x.enabled) {
        setBusy(true); await checkNow();                       // the first look: what is there now is taken in silently
        const c = await clockStatus();
        if (c && !c.exempt) await askExemption();               // on time while the phone sleeps: Android asks once
      }
      if (n.enabled && n.insiders && (x.enabled || x.insiders)) onAppOpen();                  // and the insiders' first look
    } catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); refresh(); }
  }
  async function run() {
    setBusy(true); setMsg(null);
    try {
      const r = await checkNow();
      setMsg(r.busy ? "A check is running in the background right now; its alerts arrive on their own." :
        r.alerts ? `${r.alerts} new alert${r.alerts > 1 ? "s" : ""}.` : "Checked: nothing new.");
    }
    catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); refresh(); }
  }
  const s = st?.status;
  const line = (k: "officials" | "insiders" | "news" | "levels", label: string, on: boolean) => on && (
    <div className="muted small">{label}: {s?.err[k] ? <span className="down">{s.err[k]}</span> : `last read ${when(s?.ok[k])}`}</div>);

  return (
    <div className="card" ref={ref}>
      <h2>Notifications</h2>
      {(p.enabled || marketOn) && <Blocked clock={clock} />}
      <label className="check"><input type="checkbox" checked={p.enabled} onChange={(e) => change({ enabled: e.target.checked })} /> Alert me about my stocks</label>
      {p.enabled && <>
        <div className="row" style={{ gap: 16, flexWrap: "wrap", margin: "8px 0" }}>
          <span className="muted small">Stocks:</span>
          <label className="check"><input type="checkbox" checked={p.holdings} onChange={(e) => change({ holdings: e.target.checked })} /> My holdings</label>
          <label className="check"><input type="checkbox" checked={p.watchlist} onChange={(e) => change({ watchlist: e.target.checked })} /> My watchlist</label>
        </div>
        <label className="check"><input type="checkbox" checked={p.officials} onChange={(e) => change({ officials: e.target.checked })} /> Officials' trades</label>
        <label className="check"><input type="checkbox" checked={p.insiders} onChange={(e) => change({ insiders: e.target.checked })} /> Insider trades</label>
        <label className="check"><input type="checkbox" checked={p.news} onChange={(e) => change({ news: e.target.checked })} /> Major news</label>
        <label className="check"><input type="checkbox" checked={p.levels !== false} onChange={(e) => change({ levels: e.target.checked })} /> Price levels I set</label>
        <label className="check"><input type="checkbox" checked={!!p.fast} onChange={(e) => change({ fast: e.target.checked })} /> Faster checks (US hours)</label>
        {clock && !clock.exempt && <div className="note small" style={{ margin: "6px 0" }}>Alerts come on time only if Android lets ProjectInvest check while
          the phone sleeps (about 1% battery a day on Wi-Fi, 2-3% on mobile data). <button className="btn sm primary" onClick={() => askExemption().then(() => setTimeout(() => clockStatus().then(setClock), 1500))}>Allow</button></div>}
        <div className="info-line"><Info>
          A light alarm wakes the app every 15 minutes (30 at night and at weekends), also while the phone sleeps, for a check
          of a few seconds, and one notification shows what it found (several at once become one, "+N more"). Company insiders: also
          checked when you open the app. Every report is remembered, so nothing is missed or told twice. Only reports from
          after you turned this on alert. Faster checks: every 10 minutes during US market hours (a little more battery).
        </Info></div>
        <div className="muted small">Last background check: {when(s?.at)}</div>
        {line("officials", "Officials (background)", p.officials)}
        {line("insiders", "Insiders (when you open the app)", p.insiders)}
        {line("news", "News (background)", p.news)}
        {line("levels", "Price levels (background)", p.levels !== false && !!(s?.ok.levels || s?.err.levels))}
        {!!p.follow?.length && <div className="muted small">Followed from the market list: {p.follow.map((t) => (
          <button key={t} className="link" style={{ marginRight: 8 }} onClick={() => change({ follow: p.follow.filter((x) => x !== t) })}>{t} ✕</button>))}</div>}
        <div className="row" style={{ gap: 8, marginTop: 8 }}>
          <button className="btn sm" disabled={busy} onClick={run}>{busy ? "Checking…" : "Check now"}</button>
          <button className="btn sm ghost" onClick={() => testNote().then(() => clockStatus()).then((c) => { setClock(c); setMsg(c?.allowed === false ? "Android is not showing it: notifications are off for ProjectInvest." : "Sent a test notification."); }).catch((e) => setMsg((e as Error).message))}>Test notification</button>
        </div>
      </>}
      {(p.enabled || marketOn) && (
        <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={!!p.quiet} onChange={(e) => change({ quiet: e.target.checked ? [22, 7] : null })} /> Quiet hours
          {p.quiet && <> <select value={p.quiet[0]} aria-label="Quiet from" onChange={(e) => change({ quiet: [Number(e.target.value), p.quiet![1]] })}>{hours.map((h) => <option key={h} value={h}>{hh(h)}</option>)}</select>
            {" "}to <select value={p.quiet[1]} aria-label="Quiet until" onChange={(e) => change({ quiet: [p.quiet![0], Number(e.target.value)] })}>{hours.map((h) => <option key={h} value={h}>{hh(h)}</option>)}</select></>}
          <span className="muted small"> (every alert: what comes in then arrives as one notification when they end)</span>
        </label>)}
      {(p.enabled || marketOn) && (
        <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={p.hideOnLock !== false} onChange={(e) => change({ hideOnLock: e.target.checked })} /> Hide alert text on the lock screen
          <span className="muted small"> (it shows "Contents hidden" until you unlock: your stocks are not shown to whoever sees the phone)</span>
        </label>)}
      {msg && <p className="note small" style={{ marginTop: 8 }}>{msg}</p>}
      {(p.enabled || st?.market) && <p className="small" style={{ marginTop: 10 }}><a href="#/alerts">See your alerts in the Alerts tab →</a></p>}
      <MarketCard market={st?.market} onChange={() => { getPrefs().then(setP); getMarketPrefs().then((m) => setMarketOn(m.on)); refresh(); }} />
    </div>
  );
}
