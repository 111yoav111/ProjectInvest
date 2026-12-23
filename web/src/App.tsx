import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { App as CapApp } from "@capacitor/app";
import { pressBack } from "./back";
import { api, type Settings, type Snapshot } from "./api";
import { getDevice, initBackend, isNative, patchDevice, phoneUi } from "./device";
import { ago, setHideAmounts } from "./format";
import { lockUnusable, unlock } from "./lock";
import * as offline from "./offline";
import { Dashboard } from "./pages/Dashboard";
import { PageGuard } from "./components/PageGuard";
import { Hint } from "./components/Hint";
import { navigate } from "./viewNav";
import { reopenAfter } from "./reopen";

// Pages other than the dashboard load when first opened: a smaller app to start (phone and PC).
const UpdateBar = lazy(() => import("./components/UpdateBar").then((m) => ({ default: m.UpdateBar })));
const PhoneSettings = lazy(() => import("./pages/PhoneSettings").then((m) => ({ default: m.PhoneSettings })));
const AlertsPage = lazy(() => import("./notify/AlertsPage").then((m) => ({ default: m.AlertsPage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const SearchPage = lazy(() => import("./pages/SearchPage").then((m) => ({ default: m.SearchPage })));
const SectorPage = lazy(() => import("./pages/SectorPage").then((m) => ({ default: m.SectorPage })));
const TimingPage = lazy(() => import("./pages/TimingPage").then((m) => ({ default: m.TimingPage })));
const StockPage = lazy(() => import("./pages/StockPage").then((m) => ({ default: m.StockPage })));
const InsidersPage = lazy(() => import("./pages/InsidersPage").then((m) => ({ default: m.InsidersPage })));
const Watchlist = lazy(() => import("./pages/Watchlist").then((m) => ({ default: m.Watchlist })));
// Phone: the widget studio and the weekly recap (studio and pop-up), loaded only when used.
const WidgetStudio = lazy(() => import("./widget/WidgetStudio").then((m) => ({ default: m.WidgetStudio })));
const WeeklyStudio = lazy(() => import("./weekly/WeeklyStudio").then((m) => ({ default: m.WeeklyStudio })));
const WeeklyPopup = lazy(() => import("./weekly/WeeklyCard").then((m) => ({ default: m.WeeklyPopup })));
const CalendarPage = lazy(() => import("./pages/CalendarPage").then((m) => ({ default: m.CalendarPage })));
const Planets = lazy(() => import("./pages/Planets").then((m) => ({ default: m.Planets })));
const PortfolioPage = lazy(() => import("./pages/PortfolioPage").then((m) => ({ default: m.PortfolioPage })));

type Tab = "portfolio" | "watchlist" | "timing" | "insiders" | "planets" | "alerts" | "settings";
// Drawn icons (Unicode symbols render inconsistently across Android fonts).
const ICON: Record<Tab, string> = {
  portfolio: "M12 3a9 9 0 1 0 9 9h-9z M14 1.5v8.5h8.5A8.5 8.5 0 0 0 14 1.5z",
  watchlist: "M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z",
  timing: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 2a7 7 0 1 1 0 14 7 7 0 0 1 0-14zm-1 2.5v5.1l3.9 2.3 1-1.7-2.9-1.7V7.5z",
  insiders: "M12 2l8 3v6c0 5-3.4 9.4-8 11-4.6-1.6-8-6-8-11V5z",
  planets: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z M2 13c3 2 17 2 20-2",
  alerts: "M12 2a6 6 0 0 0-6 6v4.2L4 15v1.5h16V15l-2-2.8V8a6 6 0 0 0-6-6zm-2.5 16a2.5 2.5 0 0 0 5 0z",
  settings: "M4 6h16M4 12h16M4 18h16 M8 4v4 M15 10v4 M10 16v4",
};
// The advisor (Claude Code) is PC-only: it lives on the PC branch, not in the phone app.
const ALL_TABS: [Tab, string][] = [["portfolio", "Portfolio"], ["watchlist", "Watchlist"], ["timing", "Timing"], ["insiders", "Insiders"], ["planets", "Planets"], ["settings", "Settings"]];
// Phone: the Alerts tab joins once notifications are on (Settings > Notifications).
const PHONE_TABS: [Tab, string][] = [...ALL_TABS.slice(0, 5), ["alerts", "Alerts"], ALL_TABS[5]];
// Phone bottom bar: the three sections plus Search (the app is for looking things up).
const SEARCH_ICON = "M10.5 4a6.5 6.5 0 1 0 4.1 11.6l4.4 4.4 1.4-1.4-4.4-4.4A6.5 6.5 0 0 0 10.5 4zm0 2a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z";
const PULL_TRIGGER = 72;
const RELOCK_AFTER_MS = 60_000;
/** Stock alerts (phone): loaded after the app is up, so they never slow its start. */
const alerts = () => import("./notify/client");

type Route = { tab: Tab; stock: string | null; sector: string | null; search?: boolean; timing?: string | null; insiders?: string;
               studio?: "widget" | "weekly"; calendar?: boolean; breakdown?: boolean };
/** decodeURIComponent that never throws: a stray "%" in a typed or pasted address keeps the raw text. */
function decode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** #/portfolio · #/stock/NVDA · #/insiders · #/settings */
function parseHash(tabs: [Tab, string][]): Route {
  const h = window.location.hash.replace(/^#\/?/, "");
  const [path] = h.split("?");
  if (path.startsWith("stock/")) return { tab: "portfolio", stock: decode(path.slice(6)).toUpperCase() || null, sector: null };
  if ((path === "insiders" || path.startsWith("insiders/")) && tabs.some(([t]) => t === "insiders"))
    return { tab: "insiders", stock: null, sector: null, insiders: path.slice("insiders".length) };
  if (path.startsWith("timing/")) return { tab: "timing", stock: null, sector: null, timing: decode(path.slice(7)).toUpperCase() || null };
  if (path === "calendar") return { tab: "portfolio", stock: null, sector: null, calendar: true };
  if (path === "portfolio/breakdown") return { tab: "portfolio", stock: null, sector: null, breakdown: true };
  if (path === "search") return { tab: "portfolio", stock: null, sector: null, search: true };
  if (path === "widget" || path === "weekly") return { tab: "settings", stock: null, sector: null, studio: path };
  if (path.startsWith("sector/")) return { tab: "portfolio", stock: null, sector: decode(path.slice(7)) || null };
  const tab = tabs.some(([t]) => t === path) ? (path as Tab) : "portfolio";
  return { tab, stock: null, sector: null };
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [locked, setLocked] = useState(false);
  const phone = phoneUi();
  const [alertsTab, setAlertsTab] = useState(false);
  const TABS = phone ? (alertsTab ? PHONE_TABS : ALL_TABS) : ALL_TABS;
  const [route, setRoute] = useState<Route>(() => parseHash(TABS));
  const tab = route.tab;
  const inApp = useRef(false);            // did we navigate inside the app (so "back" has somewhere to go)?
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [polls, forceRender] = useState(0);
  const inflight = useRef(false);
  const [pull, setPull] = useState(0);            // phone: pull-to-refresh distance (px)
  const [refreshing, setRefreshing] = useState(false);

  const [offlineAt, setOfflineAt] = useState<number | null>(null);   // phone: showing the saved snapshot from then
  const down = useRef(false);                     // the last load failed
  const [opened, setOpened] = useState(0);        // counts up to open the page on screen again
  const again = useRef<boolean | null>(null);     // a load asked for while one runs (true: forced): run once it ends
  const load = useCallback(async (force = false) => {
    if (inflight.current) { again.current = (again.current ?? false) || force; return; }
    inflight.current = true;
    const showCached = async (fresh?: Snapshot) => {
      const c = await offline.loadSnap();
      if (!c || (fresh && !offline.sameHoldings(fresh, c.data))) return false;
      setSnap(offline.offlineView(c.data));
      setOfflineAt(c.at);
      return true;
    };
    try {
      for (let f = force; ; ) {
        try {
          const s = await api.portfolio(f);
          // phone: no price came back at all (no network, data source down): the last good snapshot, marked "as of"
          if (!(phoneUi() && offline.pricesDead(s) && await showCached(s))) {
            setSnap(s);
            setOfflineAt(null);
            if (phoneUi()) offline.saveSnap(s).catch(() => undefined);
          }
          setErr(null);
          if (reopenAfter({ wasDown: down.current, tab: parseHash(ALL_TABS).tab, failed: !!document.querySelector("main .err"), windowOpen: !!document.querySelector("dialog[open]") })) setOpened((n) => n + 1);
          down.current = false;
        } catch (e) {
            down.current = true;
          if (phoneUi() && offline.isNetworkError(e) && await showCached()) setErr(null);
          else setErr((e as Error).message);
        }
        if (again.current === null) break;
        f = again.current; again.current = null;
      }
    } finally {
      inflight.current = false;
    }
  }, []);

  const [notice, setNotice] = useState<string | null>(null);
  /** Unlock prompt; if the phone lost its screen lock, turn the app lock off and say so instead of locking out. */
  const passLock = useCallback(async (): Promise<boolean> => {
    const why = await lockUnusable();
    if (why) { await patchDevice({ lock: false }); setNotice(why); import("./widget/client").then((w) => w.privacyChanged()).catch(() => undefined); return true; }
    return unlock();
  }, []);

  const boot = useCallback(async () => {
    const dev = await initBackend();
    setHideAmounts(!!dev?.hide_amounts);
    if (dev?.lock && !(await passLock())) { setLocked(true); setReady(true); return; }
    setLocked(false);
    setReady(true);
    load();                                   // settings and prices in parallel: neither waits for the other
    try { setSettings(await api.settings()); } catch (e) { setErr((e as Error).message); }
    alerts().then((n) => n.onAppOpen());           // stock alerts: a few seconds later, send the stocks and read due insiders
    if (phoneUi()) import("./weekly/client").then((w) => w.armBell()).catch(() => undefined);   // the recap's notification follows clock changes
  }, [load, passLock]);

  useEffect(() => { boot(); }, [boot]);
  // The accent is blue unless the look (Customize the look) sets another; the old three-colour setting is gone.
  useEffect(() => { document.documentElement.dataset.accent = "blue"; }, []);
  // Phone styles also reach dialogs, which render at the end of <body> (outside .app).
  useEffect(() => { document.body.classList.toggle("phone-ui", phone); }, [phone]);

  // Re-lock after the app has been in the background for a while. With the lock on, the screen is covered the moment
  // the app leaves, so nothing shows before the lock comes back (nor in the recent-apps picture).
  const [covered, setCovered] = useState(false);
  const lockOn = useRef(false);
  useEffect(() => { getDevice().then((d) => { lockOn.current = !!d.lock; }).catch(() => undefined); }, [ready]);
  useEffect(() => {
    if (!isNative()) return;
    let hiddenAt = 0;
    const h = CapApp.addListener("appStateChange", async ({ isActive }) => {
      if (!isActive) { hiddenAt = Date.now(); if (lockOn.current) setCovered(true); return; }
      alerts().then((n) => n.onAppOpen());
      const dev = await getDevice();
      lockOn.current = !!dev.lock;
      if (dev.lock && hiddenAt && Date.now() - hiddenAt > RELOCK_AFTER_MS) {
        setLocked(true);
        setCovered(false);
        if (await passLock()) setLocked(false);
      } else setCovered(false);
    });
    return () => { h.then((x) => x.remove()); };
  }, [passLock]);

  // Android's back button closes what is open on top first (back.ts).
  useEffect(() => {
    if (!isNative()) return;
    const h = CapApp.addListener("backButton", ({ canGoBack }) => pressBack(canGoBack, () => { CapApp.minimizeApp().catch(() => undefined); }));
    return () => { h.then((x) => x.remove()); };
  }, []);

  // Stock alerts watch the holdings and the watchlist: tell the background runner when either changes.
  // A stock whose price did not load is still held: left out, the background would forget it and its next alert.
  const heldKey = snap ? [...snap.holdings.map((h) => `${h.ticker}\t${h.name ?? ""}`), ...snap.missing_quotes].sort().join("\n") : null;
  useEffect(() => {
    if (!isNative() || heldKey == null || !snap) return;
    alerts().then((n) => n.stocksChanged(n.heldOf(snap)));
  }, [heldKey]);                                 // the list, not the snapshot object (it changes on every price refresh)
  // Phone: the home-screen widget gets the holdings from every new snapshot (no request: it only stores them).
  useEffect(() => {
    if (!phone || !isNative() || !snap) return;
    import("./widget/client").then((w) => w.syncWidget(snap, settings?.layout.accent)).catch(() => undefined);
  }, [snap, phone, settings?.layout.accent]);
  // Phone: the weekly recap pops up once, when its moment has come (it is nowhere in the app otherwise).
  const [recap, setRecap] = useState<{ r: import("./weekly/model").Recap; p: import("./weekly/model").WeeklyPrefs; at: number } | null>(null);
  const recapAsked = useRef(0), recapBusy = useRef(false), recapSeen = useRef(0);
  const snapRef = useRef(snap), routeRef = useRef(route);
  snapRef.current = snap; routeRef.current = route;
  const onMainTab = !route.stock && !route.sector && !route.search && !route.studio;
  const hasSnap = !!snap;
  useEffect(() => {
    if (!phone || !hasSnap || locked || recap || !onMainTab) return;
    const look = () => {
      const s = snapRef.current;
      // only on a main tab and while the app is in front; one look at a time, at most once a minute
      if (document.hidden || !s || recapBusy.current || Date.now() - recapAsked.current < 60_000) return;
      recapAsked.current = Date.now();
      recapBusy.current = true;
      import("./weekly/client").then(async (w) => {
        const at = await w.dueNow();
        if (at == null || at <= recapSeen.current) return;
        const p = await w.getWeekly();
        const r = await w.gather(s, p, at);
        // nothing read (offline): no empty card, and the week is not used up; the next open tries again
        if (r.points.length > 1 && at > recapSeen.current) setRecap({ r, p, at });
      }).catch(() => undefined).finally(() => { recapBusy.current = false; });
    };
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [phone, hasSnap, locked, recap, onMainTab]);
  const closeRecap = useCallback(() => {
    if (recap) {
      recapSeen.current = recap.at;                 // at once: a look running meanwhile cannot bring it back
      recapAsked.current = Date.now();
      import("./weekly/client").then((w) => w.markSeen(recap.at)).catch(() => undefined);
    }
    setRecap(null);
  }, [recap]);
  useEffect(() => {
    if (!isNative()) return;
    const f = () => { alerts().then((n) => n.stocksChanged()); };
    window.addEventListener("pi:watchlist", f);
    window.addEventListener("pi:levels", f);
    return () => { window.removeEventListener("pi:watchlist", f); window.removeEventListener("pi:levels", f); };
  }, []);

  // The Alerts tab shows while any notification is on.
  useEffect(() => {
    if (!phone) return;
    const f = () => { alerts().then((n) => n.alertsOn()).then(setAlertsTab).catch(() => undefined); };
    f();
    window.addEventListener("pi:alerts-prefs", f);
    return () => window.removeEventListener("pi:alerts-prefs", f);
  }, [phone]);
  // A tapped alert opens its story (a news link or a filing) and the Alerts tab; a "+N more" one opens the tab.
  useEffect(() => {
    if (!isNative()) return;
    const h = import("@capacitor/background-runner").then(({ BackgroundRunner }) =>
      BackgroundRunner.addListener("backgroundRunnerNotificationReceived", (e) => {
        window.location.hash = "#/alerts";
        const id = (e as { notificationId?: number } | null)?.notificationId;
        if (id != null) alerts().then((n) => n.storyOf(id)).then((url) => { if (url) import("./notify/AlertsPage").then((m) => { void m.openStory(url); }); }).catch(() => undefined);
      }));
    return () => { h.then((x) => x.remove()).catch(() => undefined); };
  }, []);

  useEffect(() => { setRoute(parseHash(TABS)); }, [TABS]);   // the Alerts tab became known (a tap at a cold start): read #/alerts again
  useEffect(() => {
    const f = () => { setRoute(parseHash(TABS)); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, [TABS]);

  // Phone: pull down at the top of a page to refresh prices.
  useEffect(() => {
    if (!phone) return;
    let startY: number | null = null, dist = 0;
    const start = (e: TouchEvent) => {
      startY = window.scrollY <= 0 && !document.querySelector(".overlay") ? e.touches[0].clientY : null;
      dist = 0;
    };
    const move = (e: TouchEvent) => {
      if (startY == null) return;
      const was = dist;
      dist = Math.max(0, (e.touches[0].clientY - startY) * 0.5);
      if (window.scrollY > 0) { startY = null; dist = 0; }
      if (was < PULL_TRIGGER && dist >= PULL_TRIGGER) navigator.vibrate?.(10);   // a light tick: "release now refreshes"
      setPull(Math.min(dist, 110));
    };
    const end = async () => {
      const go = dist >= PULL_TRIGGER;
      startY = null; dist = 0;
      setPull(0);
      if (!go) return;
      setRefreshing(true);
      try { await load(true); setTick((t) => t + 1); } finally { setRefreshing(false); }
    };
    window.addEventListener("touchstart", start, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    // A cancelled touch (the system took it, e.g. a gesture or a call) never refreshes: just hide the indicator.
    const cancel = () => { startY = null; dist = 0; setPull(0); };
    window.addEventListener("touchend", end);
    window.addEventListener("touchcancel", cancel);
    return () => { window.removeEventListener("touchstart", start); window.removeEventListener("touchmove", move); window.removeEventListener("touchend", end); window.removeEventListener("touchcancel", cancel); };
  }, [phone, load]);

  // "/" opens search from anywhere (unless you are typing).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (document.querySelector("dialog[open], [aria-modal='true'], [role='dialog']")) return;   // not from behind an open window
      e.preventDefault();
      inApp.current = true;
      window.location.hash = "#/search";
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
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

  // Offline: try again as soon as the network is back, and every so often meanwhile (10 s, then slower, up to 60 s).
  const isOffline = offlineAt != null;
  useEffect(() => {
    if (!isOffline || locked) return;
    let wait = 10_000, id = 0;
    const retry = () => { load(true).then(() => setTick((t) => t + 1)); };
    const step = () => { id = window.setTimeout(() => { if (!document.hidden) retry(); wait = Math.min(wait * 2, 60_000); step(); }, wait); };
    step();
    window.addEventListener("online", retry);
    return () => { window.clearTimeout(id); window.removeEventListener("online", retry); };
  }, [isOffline, locked, load]);

  const patchSettings = useCallback(async (p: Record<string, unknown>) => {
    const s = await api.patchSettings(p);
    const curChanged = settings && s.base_currency !== settings.base_currency;
    setSettings(s);
    if (curChanged || "base_currency" in p) { await load(); setTick((t) => t + 1); }
  }, [settings, load]);

  const reload = useCallback(() => { load(true); setTick((t) => t + 1); }, [load]);
  const redraw = useCallback(() => setTick((t) => t + 1), []);     // same data, drawn again (e.g. amounts hidden): keeps the offline snapshot
  const sourceChanged = useCallback(async (done?: string) => {
    setSnap(null);
    await offline.clearCache();                 // the saved snapshot belonged to the other data source
    const dev = await getDevice();
    setHideAmounts(dev.hide_amounts);
    try { setSettings(await api.settings()); } catch (e) { setErr((e as Error).message); }
    await load(true);
    setTick((t) => t + 1);
    if (done) setNotice(done);
  }, [load]);
  // Age of the prices on screen: the oldest price used (a saved one when the data source is unreachable),
  // not when the page was put together.
  const pricesAt = snap ? Math.min(snap.as_of, ...snap.holdings.map((h) => h.quote_time ?? snap.as_of)) : 0;
  const stale = snap ? offlineAt != null || !!snap.price_errors || Date.now() / 1000 - pricesAt > (settings?.refresh_seconds ?? 60) * 2 : true;
  const go = (t: Tab) => { inApp.current = true; window.location.hash = `#/${t}`; };
  const openStock = (t: string) => { inApp.current = true; window.location.hash = `#/stock/${encodeURIComponent(t)}`; };
  const openBreakdown = () => {
    import("./pages/PortfolioPage").catch(() => undefined);
    navigate(() => { inApp.current = true; window.location.hash = "#/portfolio/breakdown"; },
             () => !!document.querySelector(".pf-page"), () => document.querySelector<HTMLElement>(".pf-title"));
  };
  const openSearch = () => { inApp.current = true; window.location.hash = "#/search"; };
  const openTiming = (t: string) => { inApp.current = true; window.location.hash = `#/timing/${encodeURIComponent(t)}`; };
  const openCalendar = () => { inApp.current = true; };
  const openSector = (n: string) => { inApp.current = true; window.location.hash = `#/sector/${encodeURIComponent(n)}`; };
  const back = () => { if (inApp.current && window.history.length > 1) window.history.back(); else go("portfolio"); };

  if (!ready) return <div className="app"><p className="muted" style={{ paddingTop: 40 }}>Loading…</p></div>;
  if (locked || covered) {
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
    // One page width on every tab (so the logo and tabs never jump),
    // and room at the bottom when the floating Ask button is shown, so it covers nothing.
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
              <button key={t} className={`tab ${tab === t ? "active" : ""}`} aria-current={tab === t ? "page" : undefined} onClick={() => go(t)}>{l}</button>
            ))}
          </nav>
        )}
        <div className="spacer" />
        {!phone && (
          <button className="icon-btn" onClick={openSearch} aria-label="Search stocks" title="Search stocks ( / )">
            <svg viewBox="0 0 24 24" aria-hidden><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
              <path d="M16.5 16.5L21 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          </button>
        )}
        {snap && (
          <div className="status">
            <span className={`dot-live ${stale ? "stale" : ""}`} />
            <span>{ago(pricesAt)}</span>
            <Hint label="About the price age">{snap.price_errors ? "Some prices could not be refreshed: the data source did not answer. This is the age of the oldest price on screen."
              : "Age of the prices on screen. They refresh by themselves while the app is open."}</Hint>
            <button className="btn sm ghost" onClick={reload} title="Refresh prices now" aria-label="Refresh prices">↻</button>
          </div>
        )}
      </header>
      {isNative() && <Suspense fallback={null}><UpdateBar /></Suspense>}

      {phone && (pull > 0 || refreshing) && (
        <div className={`pull ${pull >= PULL_TRIGGER || refreshing ? "ready" : ""}`} style={{ transform: `translate(-50%, ${refreshing ? 14 : Math.min(pull, 90) - 30}px)` }} aria-live="polite">
          <span className={refreshing ? "spinner" : "pull-arrow"} aria-hidden />{refreshing ? "Refreshing…" : pull >= PULL_TRIGGER ? "Release to refresh" : "Pull to refresh"}
        </div>
      )}
      {offlineAt != null && tab === "portfolio" && onMainTab && <div className="offline-bar" role="status"><span className="dot-live stale" />{offline.asOfText(offlineAt, navigator.onLine)}</div>}
      {err && <div className="err">{err}</div>}
      {notice && <div className="note note-x" role="status"><span>{notice}</span><button type="button" className="note-close" aria-label="Dismiss" onClick={() => setNotice(null)}>✕</button></div>}
      <div className="shell">
      <main key={`${window.location.hash}|${opened}`} className="page-enter">
      <PageGuard>
      <Suspense fallback={<div className="skeleton" style={{ height: 320 }} />}>
      {phone && tab === "settings" && (!settings || !snap) ? (
        <PhoneSettings onSourceChanged={sourceChanged} onRedraw={redraw} />    /* always reachable, e.g. to fix an unreachable PC */
      ) : !settings || !snap ? (
        !err && <p className="muted">Loading…</p>
      ) : route.studio === "widget" ? (
        <WidgetStudio snap={snap} onBack={back} />
      ) : route.studio === "weekly" ? (
        <WeeklyStudio snap={snap} onBack={back} onOpenStock={openStock} />
      ) : route.calendar ? (
        <CalendarPage holdings={snap.holdings} onBack={back} onOpenStock={openStock} />
      ) : route.breakdown ? (
        <PortfolioPage snap={snap} onOpenStock={openStock}
                       onBack={() => navigate(back, () => !!document.querySelector(".hero-total"), () => document.querySelector<HTMLElement>(".hero-total"))} />
      ) : route.search ? (
        <SearchPage holdings={snap.holdings} onOpen={openStock} onBack={back} tab={phone} />
      ) : route.sector ? (
        <SectorPage key={route.sector} name={route.sector} holdings={snap.holdings} total={snap.total_value} base={snap.base_currency}
                    onBack={back} onOpenStock={openStock} />
      ) : route.stock ? (
        <StockPage key={route.stock} poll={polls} ticker={route.stock} holding={snap.holdings.find((h) => h.ticker === route.stock) ?? null}
                   base={snap.base_currency} onBack={back} onChanged={reload} onTiming={openTiming} />
      ) : tab === "portfolio" ? (
        <Dashboard snap={snap} settings={settings} tick={tick} asOf={offlineAt} onReload={reload} onSettings={patchSettings} onOpenStock={openStock} onOpenSector={openSector}
                   onOpenCalendar={openCalendar} onOpenPortfolio={openBreakdown} />
      ) : tab === "watchlist" ? (
        <Watchlist tick={tick} poll={polls} onOpenStock={openStock} />
      ) : tab === "timing" ? (
        <TimingPage ticker={route.timing ?? null} holdings={snap.holdings} onPick={openTiming} onOpenStock={openStock} />
      ) : tab === "insiders" ? (
        <InsidersPage path={route.insiders ?? ""} />
      ) : tab === "planets" ? (
        <Planets holdings={snap.holdings} base={snap.base_currency} onReload={reload} />
      ) : tab === "alerts" ? (
        <AlertsPage onOpenStock={openStock} />
      ) : (
        <div className="stack">
          {phone && <PhoneSettings onSourceChanged={sourceChanged} onRedraw={redraw} />}
          <SettingsPage settings={settings} onSave={patchSettings} />
        </div>
      )}

      {recap && <WeeklyPopup r={recap.r} p={recap.p} onClose={closeRecap} onOpenStock={openStock}
                             onEdit={() => { inApp.current = true; window.location.hash = "#/weekly"; }} />}
      </Suspense>
      </PageGuard>
      </main>
      </div>
      {phone && (
        <nav className="bottom-nav many" aria-label="Sections">
          {([["portfolio", "Portfolio"], ["search", "Search"], ["watchlist", "Watchlist"], ["timing", "Timing"], ["insiders", "Insiders"], ["planets", "Planets"],
             ...(alertsTab ? [["alerts", "Alerts"]] as const : []), ["settings", "Settings"]] as const).map(([t, l]) => {
            const on = t === "search" ? !!route.search : !route.search && tab === t;
            return (
              <button key={t} className={on ? "on" : ""} onClick={() => (t === "search" ? openSearch() : go(t))} aria-current={on ? "page" : undefined}>
                <svg className="ico" viewBox="0 0 24 24" aria-hidden>
                  <path d={t === "search" ? SEARCH_ICON : ICON[t]} fill={t === "settings" ? "none" : "currentColor"} stroke={t === "settings" ? "currentColor" : "none"}
                        strokeWidth={2} strokeLinecap="round" />
                </svg><span>{l}</span>
              </button>
            );
          })}
        </nav>
      )}
    </div>
  );
}
