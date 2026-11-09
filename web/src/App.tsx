import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Settings, type Snapshot } from "./api";
import { ago } from "./format";
import { Advisor } from "./pages/Advisor";
import { Dashboard } from "./pages/Dashboard";
import { SettingsPage } from "./pages/SettingsPage";
import { Watchlist } from "./pages/Watchlist";

type Tab = "portfolio" | "watchlist" | "advisor" | "settings";
const TABS: [Tab, string][] = [["portfolio", "Portfolio"], ["watchlist", "Watchlist"], ["advisor", "Advisor"], ["settings", "Settings"]];

function tabFromHash(): Tab {
  const h = window.location.hash.replace("#/", "") as Tab;
  return TABS.some(([t]) => t === h) ? h : "portfolio";
}

export default function App() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [, forceRender] = useState(0);
  const inflight = useRef(false);

  const load = useCallback(async (force = false) => {
    if (inflight.current) return;
    inflight.current = true;
    try {
      setSnap(await api.portfolio(force));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      inflight.current = false;
    }
  }, []);

  useEffect(() => { api.settings().then(setSettings).catch((e) => setErr(e.message)); load(); }, [load]);
  useEffect(() => {
    const f = () => setTab(tabFromHash());
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);

  // Live updates: poll while the tab is visible. The server caches quotes for the
  // same interval, so this never hits the data source faster than allowed.
  useEffect(() => {
    if (!settings) return;
    const id = window.setInterval(() => { if (!document.hidden) load(); forceRender((n) => n + 1); },
                                  Math.max(15, settings.refresh_seconds) * 1000);
    const vis = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", vis);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", vis); };
  }, [settings, load]);

  const patchSettings = useCallback(async (p: Record<string, unknown>) => {
    const s = await api.patchSettings(p);
    const curChanged = settings && s.base_currency !== settings.base_currency;
    setSettings(s);
    if (curChanged || "base_currency" in p) { await load(); setTick((t) => t + 1); }
  }, [settings, load]);

  const reload = useCallback(() => { load(true); setTick((t) => t + 1); }, [load]);
  const stale = snap ? Date.now() / 1000 - snap.as_of > (settings?.refresh_seconds ?? 60) * 2 : true;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden>
            <circle cx="16" cy="16" r="12" fill="none" stroke="#3987e5" strokeWidth="6" strokeDasharray="48 100" />
            <circle cx="16" cy="16" r="12" fill="none" stroke="#199e70" strokeWidth="6" strokeDasharray="0 50 27 100" />
          </svg>
          ProjectInvest
        </div>
        <nav className="tabs">
          {TABS.map(([t, l]) => (
            <button key={t} className={`tab ${tab === t ? "active" : ""}`} onClick={() => { window.location.hash = `#/${t}`; setTab(t); }}>{l}</button>
          ))}
        </nav>
        <div className="spacer" />
        {snap && (
          <div className="status">
            <span className={`dot-live ${stale ? "stale" : ""}`} />
            Updated {ago(snap.as_of)}
            <button className="btn sm ghost" onClick={reload} title="Refresh prices now">↻</button>
          </div>
        )}
      </header>

      {err && <div className="err">{err}</div>}
      {!settings || !snap ? (
        !err && <p className="muted">Loading…</p>
      ) : tab === "portfolio" ? (
        <Dashboard snap={snap} settings={settings} tick={tick} onReload={reload} onSettings={patchSettings} />
      ) : tab === "watchlist" ? (
        <Watchlist tick={tick} />
      ) : tab === "advisor" ? (
        <Advisor settings={settings} />
      ) : (
        <SettingsPage settings={settings} onSave={patchSettings} />
      )}
    </div>
  );
}
