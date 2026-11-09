import { useCallback, useEffect, useRef, useState } from "react";
import { App as CapApp } from "@capacitor/app";
import { api, getBackend, type Settings, type Snapshot } from "./api";
import { getDevice, initBackend, isNative, phoneUi } from "./device";
import { ago, setHideAmounts } from "./format";
import { unlock } from "./lock";
import { Advisor } from "./pages/Advisor";
import { Dashboard } from "./pages/Dashboard";
import { PhoneAdvisor } from "./pages/PhoneAdvisor";
import { PhoneSettings } from "./pages/PhoneSettings";
import { SettingsPage } from "./pages/SettingsPage";
import { Watchlist } from "./pages/Watchlist";

type Tab = "portfolio" | "watchlist" | "advisor" | "settings";
// Drawn icons (Unicode symbols render inconsistently across Android fonts).
const ICON: Record<Tab, string> = {
  portfolio: "M12 3a9 9 0 1 0 9 9h-9z M14 1.5v8.5h8.5A8.5 8.5 0 0 0 14 1.5z",
  watchlist: "M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z",
  advisor: "M12 2l1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8z M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z",
  settings: "M4 6h16M4 12h16M4 18h16 M8 4v4 M15 10v4 M10 16v4",
};
const TABS: [Tab, string][] = [["portfolio", "Portfolio"], ["watchlist", "Watchlist"], ["advisor", "Advisor"], ["settings", "Settings"]];
const RELOCK_AFTER_MS = 60_000;

function tabFromHash(): Tab {
  const h = window.location.hash.replace("#/", "") as Tab;
  return TABS.some(([t]) => t === h) ? h : "portfolio";
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [locked, setLocked] = useState(false);
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [, forceRender] = useState(0);
  const inflight = useRef(false);
  const phone = phoneUi();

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

  const boot = useCallback(async () => {
    const dev = await initBackend();
    setHideAmounts(!!dev?.hide_amounts);
    if (dev?.lock && !(await unlock())) { setLocked(true); setReady(true); return; }
    setLocked(false);
    setReady(true);
    try { setSettings(await api.settings()); } catch (e) { setErr((e as Error).message); }
    load();
  }, [load]);

  useEffect(() => { boot(); }, [boot]);

  // Re-lock after the app has been in the background for a while.
  useEffect(() => {
    if (!isNative()) return;
    let hiddenAt = 0;
    const h = CapApp.addListener("appStateChange", async ({ isActive }) => {
      if (!isActive) { hiddenAt = Date.now(); return; }
      const dev = await getDevice();
      if (dev.lock && hiddenAt && Date.now() - hiddenAt > RELOCK_AFTER_MS) {
        setLocked(true);
        if (await unlock()) setLocked(false);
      }
    });
    return () => { h.then((x) => x.remove()); };
  }, []);

  useEffect(() => {
    const f = () => setTab(tabFromHash());
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);

  // Live updates: poll while visible. Quotes are cached for the same interval,
  // so the data source is never hit faster than allowed.
  useEffect(() => {
    if (!settings || locked) return;
    const id = window.setInterval(() => { if (!document.hidden) load(); forceRender((n) => n + 1); },
                                  Math.max(15, settings.refresh_seconds) * 1000);
    const vis = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", vis);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", vis); };
  }, [settings, load, locked]);

  const patchSettings = useCallback(async (p: Record<string, unknown>) => {
    const s = await api.patchSettings(p);
    const curChanged = settings && s.base_currency !== settings.base_currency;
    setSettings(s);
    if (curChanged || "base_currency" in p) { await load(); setTick((t) => t + 1); }
  }, [settings, load]);

  const reload = useCallback(() => { load(true); setTick((t) => t + 1); }, [load]);
  const sourceChanged = useCallback(async () => {
    setSnap(null);
    const dev = await getDevice();
    setHideAmounts(dev.hide_amounts);
    try { setSettings(await api.settings()); } catch (e) { setErr((e as Error).message); }
    await load(true);
    setTick((t) => t + 1);
  }, [load]);
  const stale = snap ? Date.now() / 1000 - snap.as_of > (settings?.refresh_seconds ?? 60) * 2 : true;
  const go = (t: Tab) => { window.location.hash = `#/${t}`; setTab(t); };

  if (!ready) return <div className="app"><p className="muted" style={{ paddingTop: 40 }}>Loading…</p></div>;
  if (locked) {
    return (
      <div className="lock-screen">
        <svg className="brand-mark big-mark" viewBox="0 0 32 32" aria-hidden>
          <circle cx="16" cy="16" r="12" fill="none" stroke="#3987e5" strokeWidth="6" strokeDasharray="48 100" />
          <circle cx="16" cy="16" r="12" fill="none" stroke="#199e70" strokeWidth="6" strokeDasharray="0 50 27 100" />
        </svg>
        <h2>ProjectInvest is locked</h2>
        <button className="btn primary" onClick={boot}>Unlock</button>
      </div>
    );
  }

  return (
    <div className={`app ${phone ? "phone" : ""}`}>
      <header className="topbar">
        <div className="brand">
          <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden>
            <circle cx="16" cy="16" r="12" fill="none" stroke="#3987e5" strokeWidth="6" strokeDasharray="48 100" />
            <circle cx="16" cy="16" r="12" fill="none" stroke="#199e70" strokeWidth="6" strokeDasharray="0 50 27 100" />
          </svg>
          ProjectInvest
        </div>
        {!phone && (
          <nav className="tabs">
            {TABS.map(([t, l]) => (
              <button key={t} className={`tab ${tab === t ? "active" : ""}`} onClick={() => go(t)}>{l}</button>
            ))}
          </nav>
        )}
        <div className="spacer" />
        {snap && (
          <div className="status">
            <span className={`dot-live ${stale ? "stale" : ""}`} />
            {ago(snap.as_of)}
            <button className="btn sm ghost" onClick={reload} title="Refresh prices now" aria-label="Refresh prices">↻</button>
          </div>
        )}
      </header>

      {err && <div className="err">{err}</div>}
      {phone && tab === "settings" && (!settings || !snap) ? (
        <PhoneSettings onSourceChanged={sourceChanged} />    /* always reachable, e.g. to fix an unreachable PC */
      ) : !settings || !snap ? (
        !err && <p className="muted">Loading…</p>
      ) : tab === "portfolio" ? (
        <Dashboard snap={snap} settings={settings} tick={tick} onReload={reload} onSettings={patchSettings} />
      ) : tab === "watchlist" ? (
        <Watchlist tick={tick} />
      ) : tab === "advisor" ? (
        getBackend().kind === "phone" ? <PhoneAdvisor settings={settings} /> : <Advisor settings={settings} />
      ) : (
        <div className="stack">
          {phone && <PhoneSettings onSourceChanged={sourceChanged} />}
          <SettingsPage settings={settings} onSave={patchSettings} />
        </div>
      )}

      {phone && (
        <nav className="bottom-nav" aria-label="Sections">
          {TABS.map(([t, l]) => (
            <button key={t} className={tab === t ? "on" : ""} onClick={() => go(t)} aria-current={tab === t ? "page" : undefined}>
              <svg className="ico" viewBox="0 0 24 24" aria-hidden>
                <path d={ICON[t]} fill={t === "settings" ? "none" : "currentColor"} stroke={t === "settings" ? "currentColor" : "none"}
                      strokeWidth={2} strokeLinecap="round" />
              </svg>{l}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
