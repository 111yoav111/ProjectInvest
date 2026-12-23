import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { api, type Settings, type Snapshot } from "./api";
import { QuickAsk, useDockOpen, useWide } from "./components/QuickAsk";
import { initBackend, phoneUi } from "./device";
import { ago, setHideAmounts } from "./format";
import { Dashboard } from "./pages/Dashboard";
import { PageGuard } from "./components/PageGuard";
import { Hint } from "./components/Hint";
import { navigate } from "./viewNav";
import { reopenAfter } from "./reopen";

// Pages other than the dashboard load when first opened: a smaller app to start (phone and PC).
const PAGES = {
  advisor: () => import("./pages/Advisor"),
  settings: () => import("./pages/SettingsPage"),
  search: () => import("./pages/SearchPage"),
  sector: () => import("./pages/SectorPage"),
  timing: () => import("./pages/TimingPage"),
  stock: () => import("./pages/StockPage"),
  insiders: () => import("./pages/InsidersPage"),
  chart: () => import("./pages/ChartPage"),
  watchlist: () => import("./pages/Watchlist"),
  calendar: () => import("./pages/CalendarPage"),
  breakdown: () => import("./pages/PortfolioPage"),
  planets: () => import("./pages/Planets"),
};
const Advisor = lazy(() => PAGES.advisor().then((m) => ({ default: m.Advisor })));
const SettingsPage = lazy(() => PAGES.settings().then((m) => ({ default: m.SettingsPage })));
const SearchPage = lazy(() => PAGES.search().then((m) => ({ default: m.SearchPage })));
const SectorPage = lazy(() => PAGES.sector().then((m) => ({ default: m.SectorPage })));
const TimingPage = lazy(() => PAGES.timing().then((m) => ({ default: m.TimingPage })));
const StockPage = lazy(() => PAGES.stock().then((m) => ({ default: m.StockPage })));
const InsidersPage = lazy(() => PAGES.insiders().then((m) => ({ default: m.InsidersPage })));
const ChartPage = lazy(() => PAGES.chart().then((m) => ({ default: m.ChartPage })));
const Watchlist = lazy(() => PAGES.watchlist().then((m) => ({ default: m.Watchlist })));
const CalendarPage = lazy(() => PAGES.calendar().then((m) => ({ default: m.CalendarPage })));
const PortfolioPage = lazy(() => PAGES.breakdown().then((m) => ({ default: m.PortfolioPage })));
const Planets = lazy(() => PAGES.planets().then((m) => ({ default: m.Planets })));

/** Start loading the opened page's code (and the dashboard's charts) at once, beside the settings and prices
 *  it waits for, instead of after them. The same import() later resolves from the module map. */
function preloadRoute(r: Route) {
  const page = r.calendar ? PAGES.calendar : r.breakdown ? PAGES.breakdown : r.search ? PAGES.search : r.sector ? PAGES.sector : r.chart ? PAGES.chart : r.stock ? PAGES.stock
    : r.tab === "portfolio" ? null : r.tab === "advisor" && !phoneUi() ? PAGES.advisor : r.tab === "advisor" ? PAGES.settings : PAGES[r.tab];
  const load = page ?? (() => Promise.all([import("./components/Donut"), import("./components/HistoryChart")]));
  load().catch(() => undefined);              // a failed load is retried (and shown) by the page's own lazy()
}

type Tab = "portfolio" | "watchlist" | "timing" | "insiders" | "planets" | "advisor" | "settings";
// Drawn icons (Unicode symbols render inconsistently across Android fonts).
const ICON: Record<Tab, string> = {
  portfolio: "M12 3a9 9 0 1 0 9 9h-9z M14 1.5v8.5h8.5A8.5 8.5 0 0 0 14 1.5z",
  watchlist: "M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z",
  timing: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 2a7 7 0 1 1 0 14 7 7 0 0 1 0-14zm-1 2.5v5.1l3.9 2.3 1-1.7-2.9-1.7V7.5z",
  insiders: "M12 2l8 3v6c0 5-3.4 9.4-8 11-4.6-1.6-8-6-8-11V5z",
  planets: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z M2 13c3 2 17 2 20-2",
  advisor: "M12 2l1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8z M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z",
  settings: "M4 6h16M4 12h16M4 18h16 M8 4v4 M15 10v4 M10 16v4",
};
const ALL_TABS: [Tab, string][] = [["portfolio", "Portfolio"], ["watchlist", "Watchlist"], ["timing", "Timing"], ["insiders", "Insiders"], ["planets", "Planets"], ["advisor", "Advisor"], ["settings", "Settings"]];
// The advisor runs Claude Code on the PC; the phone app is portfolio, watchlist and settings only.
const PHONE_TABS = ALL_TABS.filter(([t]) => t !== "advisor" && t !== "planets");     // the advisor needs Claude Code on the PC
// Phone bottom bar: the three sections plus Search (the app is for looking things up).
const SEARCH_ICON = "M10.5 4a6.5 6.5 0 1 0 4.1 11.6l4.4 4.4 1.4-1.4-4.4-4.4A6.5 6.5 0 0 0 10.5 4zm0 2a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z";
const PULL_TRIGGER = 72;

type Route = { tab: Tab; stock: string | null; sector: string | null; q: string | null; report?: number | null; search?: boolean; timing?: string | null; insiders?: string; chart?: string | null; calendar?: boolean; breakdown?: boolean };
/** decodeURIComponent that never throws: a stray "%" in a typed or pasted address keeps the raw text. */
function decode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** #/portfolio · #/stock/NVDA · #/advisor?q=Full%20scan%3A%20NVDA · #/advisor?report=12 */
function parseHash(tabs: [Tab, string][]): Route {
  const h = window.location.hash.replace(/^#\/?/, "");
  const [path, query] = h.split("?");
  const params = new URLSearchParams(query || "");
  const q = params.get("q");
  if (path.startsWith("chart/") && !phoneUi()) return { tab: "portfolio", stock: null, sector: null, q: null, chart: decode(path.slice(6)).toUpperCase() || null };
  if (path.startsWith("stock/")) return { tab: "portfolio", stock: decode(path.slice(6)).toUpperCase() || null, sector: null, q: null };
  if ((path === "insiders" || path.startsWith("insiders/")) && tabs.some(([t]) => t === "insiders"))
    return { tab: "insiders", stock: null, sector: null, q: null, insiders: path.slice("insiders".length) };
  if (path.startsWith("timing/")) return { tab: "timing", stock: null, sector: null, q: null, timing: decode(path.slice(7)).toUpperCase() || null };
  if (path === "calendar") return { tab: "portfolio", stock: null, sector: null, q: null, calendar: true };
  if (path === "portfolio/breakdown") return { tab: "portfolio", stock: null, sector: null, q: null, breakdown: true };
  if (path === "search") return { tab: "portfolio", stock: null, sector: null, q: null, search: true };
  if (path.startsWith("sector/")) return { tab: "portfolio", stock: null, sector: decode(path.slice(7)) || null, q: null };
  const tab = tabs.some(([t]) => t === path) ? (path as Tab) : "portfolio";
  return { tab, stock: null, sector: null, q, report: params.get("report") ? Number(params.get("report")) : null };
}

export default function App() {
  const [ready, setReady] = useState(false);
  const phone = phoneUi();
  const TABS = phone ? PHONE_TABS : ALL_TABS;
  const [route, setRoute] = useState<Route>(() => { const r = parseHash(TABS); preloadRoute(r); return r; });
  const tab = route.tab;
  const wide = useWide();
  const [dockOpen, setDockOpen] = useDockOpen(wide);
  const inApp = useRef(false);            // did we navigate inside the app (so "back" has somewhere to go)?
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [polls, forceRender] = useState(0);
  const inflight = useRef(false);
  const [pull, setPull] = useState(0);            // phone: pull-to-refresh distance (px)
  const [refreshing, setRefreshing] = useState(false);

  const down = useRef(false);                     // the last load failed
  const [opened, setOpened] = useState(0);        // counts up to open the page on screen again
  const again = useRef<boolean | null>(null);     // a load asked for while one runs (true: forced): run once it ends
  const load = useCallback(async (force = false) => {
    if (inflight.current) { again.current = (again.current ?? false) || force; return; }
    inflight.current = true;
    try {
      for (let f = force; ; ) {
        try {
          setSnap(await api.portfolio(f));
          setErr(null);
          if (reopenAfter({ wasDown: down.current, tab: parseHash(ALL_TABS).tab, failed: !!document.querySelector("main .err"), windowOpen: !!document.querySelector("dialog[open]") })) setOpened((n) => n + 1);
          down.current = false;
        } catch (e) {
          down.current = true;
          setErr((e as Error).message);
        }
        if (again.current === null) break;
        f = again.current; again.current = null;
      }
    } finally {
      inflight.current = false;
    }
  }, []);

  const [notice, setNotice] = useState<string | null>(null);
  const boot = useCallback(async () => {
    const dev = await initBackend();
    setHideAmounts(!!dev?.hide_amounts);
    setReady(true);
    const prices = load();                    // settings and prices in parallel: neither waits for the other
    try { setSettings(await api.settings()); } catch (e) { setErr((e as Error).message); }
    await prices;
  }, [load]);

  useEffect(() => { boot(); }, [boot]);
  // The accent is blue unless the look (Customize the look) sets another; the old three-colour setting is gone.
  useEffect(() => { document.documentElement.dataset.accent = "blue"; }, []);
  // Phone styles also reach dialogs, which render at the end of <body> (outside .app).
  useEffect(() => { document.body.classList.toggle("phone-ui", phone); }, [phone]);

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
  // Age of the prices on screen: the oldest price used (a saved one when the data source is unreachable),
  // not when the page was put together.
  const pricesAt = snap ? Math.min(snap.as_of, ...snap.holdings.map((h) => h.quote_time ?? snap.as_of)) : 0;
  const stale = snap ? !!snap.price_errors || Date.now() / 1000 - pricesAt > (settings?.refresh_seconds ?? 60) * 2 : true;
  const go = (t: Tab) => { inApp.current = true; window.location.hash = `#/${t}`; };
  const openStock = (t: string) => { inApp.current = true; window.location.hash = `#/stock/${encodeURIComponent(t)}`; };
  const openBreakdown = () => {
    PAGES.breakdown().catch(() => undefined);
    navigate(() => { inApp.current = true; window.location.hash = "#/portfolio/breakdown"; },
             () => !!document.querySelector(".pf-page"), () => document.querySelector<HTMLElement>(".pf-title"));
  };
  const openSearch = () => { inApp.current = true; window.location.hash = "#/search"; };
  const openTiming = (t: string) => { inApp.current = true; window.location.hash = `#/timing/${encodeURIComponent(t)}`; };
  const openCalendar = () => { inApp.current = true; };
  const openSector = (n: string) => { inApp.current = true; window.location.hash = `#/sector/${encodeURIComponent(n)}`; };
  const back = () => { if (inApp.current && window.history.length > 1) window.history.back(); else go("portfolio"); };
  const ask = (question: string) => { inApp.current = true; window.location.hash = `#/advisor?q=${encodeURIComponent(question)}`; };
  const openReport = (id: number) => { inApp.current = true; window.location.hash = `#/advisor?report=${id}`; };
  // Quick-ask panel: PC only, everywhere except the Advisor tab (the same chat is already there).
  const dock = !phone && !!settings?.agent.web_chat && !!snap && !route.chart && !(tab === "advisor" && !route.stock && !route.sector && !route.search);

  if (!ready) return <div className="app"><p className="muted" style={{ paddingTop: 40 }}>Loading…</p></div>;


  return (
    // One page width on every tab (it used to shrink on the Advisor tab and the logo and tabs jumped),
    // and room at the bottom when the floating Ask button is shown, so it covers nothing.
    <div className={`app ${phone ? "phone" : ""} ${!phone && wide && settings?.agent.web_chat ? "app-wide" : ""} ${dock && wide && dockOpen ? "with-dock" : ""} ${dock && !(wide && dockOpen) ? "has-fab" : ""}`}>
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

      {phone && (pull > 0 || refreshing) && (
        <div className={`pull ${pull >= PULL_TRIGGER || refreshing ? "ready" : ""}`} style={{ transform: `translate(-50%, ${refreshing ? 14 : Math.min(pull, 90) - 30}px)` }} aria-live="polite">
          <span className={refreshing ? "spinner" : "pull-arrow"} aria-hidden />{refreshing ? "Refreshing…" : pull >= PULL_TRIGGER ? "Release to refresh" : "Pull to refresh"}
        </div>
      )}
      {err && <div className="err">{err}</div>}
      {notice && <div className="note note-x" role="status"><span>{notice}</span><button type="button" className="note-close" aria-label="Dismiss" onClick={() => setNotice(null)}>✕</button></div>}
      <div className="shell">
      <main key={`${window.location.hash}|${opened}`} className="page-enter">
      <PageGuard>
      <Suspense fallback={<div className="skeleton" style={{ height: 320 }} />}>
      {!settings || !snap ? (
        !err && <p className="muted">Loading…</p>
      ) : route.calendar ? (
        <CalendarPage holdings={snap.holdings} onBack={back} onOpenStock={openStock} />
      ) : route.breakdown ? (
        <PortfolioPage snap={snap} onOpenStock={openStock}
                       onBack={() => navigate(back, () => !!document.querySelector(".hero-total"), () => document.querySelector<HTMLElement>(".hero-total"))} />
      ) : route.search ? (
        <SearchPage holdings={snap.holdings} onOpen={openStock} onBack={back} tab={phone} />
      ) : route.sector ? (
        <SectorPage key={route.sector} name={route.sector} holdings={snap.holdings} total={snap.total_value} base={snap.base_currency}
                    onBack={back} onOpenStock={openStock} onAsk={phone ? undefined : ask} />
      ) : route.chart ? (
        <ChartPage key={route.chart} ticker={route.chart} holding={snap.holdings.find((h) => h.ticker === route.chart) ?? null} holdings={snap.holdings} onBack={back} onAsk={phone ? undefined : ask} />
      ) : route.stock ? (
        <StockPage key={route.stock} poll={polls} ticker={route.stock} holding={snap.holdings.find((h) => h.ticker === route.stock) ?? null}
                   base={snap.base_currency} onBack={back} onChanged={reload} onAsk={phone ? undefined : ask} onTiming={openTiming} />
      ) : tab === "portfolio" ? (
        <Dashboard snap={snap} settings={settings} tick={tick} onReload={reload} onSettings={patchSettings} onOpenStock={openStock} onOpenSector={openSector} onOpenCalendar={openCalendar}
                   onOpenPortfolio={openBreakdown} />
      ) : tab === "watchlist" ? (
        <Watchlist tick={tick} poll={polls} onOpenStock={openStock} />
      ) : tab === "timing" ? (
        <TimingPage ticker={route.timing ?? null} holdings={snap.holdings} onPick={openTiming} onOpenStock={openStock} />
      ) : tab === "insiders" ? (
        <InsidersPage path={route.insiders ?? ""} onAsk={phone ? undefined : ask} />
      ) : tab === "planets" && !phone ? (
        <Planets holdings={snap.holdings} base={snap.base_currency} onReload={reload} onAsk={ask} />
      ) : tab === "advisor" && !phone ? (
        <Advisor settings={settings} initialQuestion={route.q ?? ""} openReport={route.report ?? null} />
      ) : (
        <div className="stack">
          <SettingsPage settings={settings} onSave={patchSettings} />
        </div>
      )}

      </Suspense>
      </PageGuard>
      </main>
      {dock && <QuickAsk wide={wide} open={dockOpen} onToggle={setDockOpen} ticker={route.stock ?? route.chart ?? route.timing ?? null} sector={route.sector} onOpenAdvisor={() => go("advisor")} onOpenReport={openReport} />}
      </div>
      {phone && (
        <nav className="bottom-nav" aria-label="Sections">
          {([["portfolio", "Portfolio"], ["search", "Search"], ["watchlist", "Watchlist"], ["timing", "Timing"], ["insiders", "Insiders"], ["settings", "Settings"]] as const).map(([t, l]) => {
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
