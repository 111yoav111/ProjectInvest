// Settings > Notifications (phone): alerts when an official or a company insider buys or sells one of your stocks,
// or when major news breaks about it. Officials and news are checked in the background (notify/runner.ts), about
// every 30 minutes; company insiders when the app opens (notify/client.ts).
import { useEffect, useRef, useState } from "react";
import { allow, checkNow, configure, getPrefs, onAppOpen, setPrefs, status, testNote, type NotifyPrefs } from "./client";
import { MarketCard } from "./MarketCard";
import type { MarketStatus } from "./client";
import type { Alert, Status } from "./watch";

const when = (ms: number | undefined) => (!ms ? "never" : new Date(ms).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" }));
const KIND = { official: "Official", insider: "Insider", news: "News" } as const;

export function NotificationsCard() {
  const [p, setP] = useState<NotifyPrefs | null>(null);
  const [st, setSt] = useState<{ status: Status; alerts: Alert[]; market?: MarketStatus } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const refresh = () => status().then(setSt);

  useEffect(() => { getPrefs().then(setP); refresh(); }, []);
  // opened from a tapped alert: show the list
  useEffect(() => { if (window.location.hash.includes("alerts=1")) setTimeout(() => ref.current?.scrollIntoView({ behavior: "smooth" }), 200); }, []);
  if (!p) return null;

  async function change(x: Partial<NotifyPrefs>) {
    setMsg(null);
    if (x.enabled && !(await allow())) { setMsg("Android did not allow notifications. Turn them on for ProjectInvest in the phone's settings, then try again."); return; }
    const n = await setPrefs(x);
    setP(n);
    try {
      await configure(n);
      if (x.enabled) { setBusy(true); await checkNow(); }     // the first look: what is there now is taken in silently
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
  const line = (k: "officials" | "insiders" | "news", label: string, on: boolean) => on && (
    <div className="muted small">{label}: {s?.err[k] ? <span className="down">{s.err[k]}</span> : `last read ${when(s?.ok[k])}`}</div>);

  return (
    <div className="card" ref={ref}>
      <h2>Notifications</h2>
      <label className="check"><input type="checkbox" checked={p.enabled} onChange={(e) => change({ enabled: e.target.checked })} /> Alert me about my stocks</label>
      {p.enabled && <>
        <div className="row" style={{ gap: 16, flexWrap: "wrap", margin: "8px 0" }}>
          <span className="muted small">Stocks:</span>
          <label className="check"><input type="checkbox" checked={p.holdings} onChange={(e) => change({ holdings: e.target.checked })} /> My holdings</label>
          <label className="check"><input type="checkbox" checked={p.watchlist} onChange={(e) => change({ watchlist: e.target.checked })} /> My watchlist</label>
        </div>
        <label className="check"><input type="checkbox" checked={p.officials} onChange={(e) => change({ officials: e.target.checked })} /> An official (Congress, the executive branch) reports a buy or sell</label>
        <label className="check"><input type="checkbox" checked={p.insiders} onChange={(e) => change({ insiders: e.target.checked })} /> A company insider buys or sells on the market (Form 4)</label>
        <label className="check"><input type="checkbox" checked={p.news} onChange={(e) => change({ news: e.target.checked })} /> Major news: an investigation, a lawsuit, a deal, a change at the top, a cut forecast…</label>
        <p className="muted small">
          Android checks officials and news about every 30 minutes, only when the phone is online, together with other
          apps, and holds checks back in deep sleep; each check takes a second or two. Company insiders: checked when you
          open the app (Yahoo shows them only to the app itself). Every report is remembered, so a late check still
          catches what came in meanwhile, and nothing alerts twice. Only reports from after you turned this on alert.
        </p>
        <div className="muted small">Last background check: {when(s?.at)}</div>
        {line("officials", "Officials (background)", p.officials)}
        {line("insiders", "Company insiders (checked when you open the app)", p.insiders)}
        {line("news", "News (background)", p.news)}
        {!!p.follow?.length && <div className="muted small">Followed from the market list: {p.follow.map((t) => (
          <button key={t} className="link" style={{ marginRight: 8 }} onClick={() => change({ follow: p.follow.filter((x) => x !== t) })}>{t} ✕</button>))}</div>}
        <div className="row" style={{ gap: 8, marginTop: 8 }}>
          <button className="btn sm" disabled={busy} onClick={run}>{busy ? "Checking…" : "Check now"}</button>
          <button className="btn sm ghost" onClick={() => testNote().then(() => setMsg("Sent a test notification.")).catch((e) => setMsg((e as Error).message))}>Test notification</button>
        </div>
      </>}
      {msg && <p className="note small" style={{ marginTop: 8 }}>{msg}</p>}
      {!!st?.alerts.length && (
        <div style={{ marginTop: 12 }}>
          <h3 className="small muted" style={{ margin: "0 0 6px" }}>Recent alerts</h3>
          <ul className="alert-list">
            {st.alerts.slice(0, 20).map((a) => (
              <li key={a.id}>
                <button className="link" onClick={() => { window.location.hash = `#/stock/${encodeURIComponent(a.ticker)}`; }}>{a.title}</button>
                <div className="muted small">{KIND[a.kind]} · {a.body} · {when(a.at)}</div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <MarketCard market={st?.market} onChange={() => { getPrefs().then(setP); refresh(); }} />
    </div>
  );
}
