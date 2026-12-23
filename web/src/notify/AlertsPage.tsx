// The Alerts tab (phone; shown once notifications are on): everything the app told you or listed, short and in one
// place. A summary on top, a search (a stock or a word), the categories, then each alert: its stock (opens the
// stock page) and one line (opens the story or filing behind it).
import { Blocked } from "./NotificationsCard";
import { useEffect, useMemo, useState } from "react";
import { Browser } from "@capacitor/browser";
import { isNative } from "../device";
import { safeUrl } from "../safe";
import { CATEGORIES, CATEGORY_LABEL, counts, dayOf, feedOf, search, summaryOf, type Category, type FeedItem } from "./feed";
import { askExemption, clockStatus, follow, getPrefs, status, type ClockStatus, type MarketStatus } from "./client";
import type { Alert, Status } from "./watch";

const time = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const dayLabel = (d: string, now: number) => {
  if (d === dayOf(now)) return "Today";
  if (d === dayOf(now - 86400000)) return "Yesterday";
  return new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", day: "numeric", month: "short" });
};
/** A story or filing, in the browser: web addresses only (a feed's link is never trusted to be one). */
export const openStory = (link: string) => {
  const url = safeUrl(link);
  if (!url) return Promise.resolve();
  return isNative() ? Browser.open({ url }) : Promise.resolve(void window.open(url, "_blank", "noopener"));
};
const goStock = (t: string) => { window.location.hash = `#/stock/${encodeURIComponent(t)}`; };
const PAGE = 25, DISMISS = "pi.alerts.allow.later";
const later = () => { try { return localStorage.getItem(DISMISS) === "1"; } catch { return false; } };

type Data = { status: Status; alerts: Alert[]; market?: MarketStatus };

/** One alert's line: it opens the story when there is one. */
function Line({ x }: { x: FeedItem }) {
  return x.url
    ? <button className="alert-line link-line" dir="auto" onClick={() => { void openStory(x.url!); }} aria-label={`Read: ${x.title}`}>
        {x.title} <span aria-hidden className="muted">↗</span></button>
    : <div className="alert-line" dir="auto">{x.title}</div>;
}

/** The other headlines of one story, folded under its row. */
function More({ xs }: { xs: FeedItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="alert-more">
      <button className="link small" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide" : `+${xs.length} more headline${xs.length > 1 ? "s" : ""}`}</button>
      {open && <ul>{xs.map((y) => <li key={y.id}><Line x={y} /><span className="muted small"> · {time(y.at)}</span></li>)}</ul>}
    </div>);
}

export function AlertsPage({ data: given, onOpenStock = goStock }: { data?: Data | null; onOpenStock?: (t: string) => void }) {
  const [data, setData] = useState<Data | null>(given ?? null);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<Category | "all">("all");
  const [following, setFollowing] = useState<string[]>([]);
  const [shown, setShown] = useState(PAGE);
  const [clock, setClock] = useState<ClockStatus | null>(null);
  const [notLater, setNotLater] = useState(!later());
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (given) return;
    const load = () => { status().then((d) => d && setData(d)); clockStatus().then(setClock); };
    load();
    getPrefs().then((p) => setFollowing(p.follow ?? []));
    const id = window.setInterval(load, 60000);                       // new alerts appear while the page is open
    const vis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", vis);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", vis); };
  }, [given]);

  const now = Date.now();
  const all = useMemo(() => feedOf(data?.alerts ?? [], data?.market?.alerts ?? []), [data]);
  const found = useMemo(() => search(all, q), [all, q]);
  const shownItems = cat === "all" ? found : found.filter((x) => x.cat === cat);
  const c = counts(found), sum = summaryOf(all, now);
  const pending = data?.market?.pending ?? 0;
  const checked = Math.max(data?.status.at ?? 0, data?.market?.status.at ?? 0);

  async function doFollow(x: FeedItem) {
    const on = !following.includes(x.ticker);
    try {
      const p = await follow(x.ticker, x.name, on);
      setFollowing(p.follow ?? []);
      setMsg(on ? `Following ${x.ticker}: it now alerts like your own stocks.` : `${x.ticker} is no longer followed.`);
    } catch (e) { setMsg((e as Error).message); }
  }
  const allowCard = clock && clock.on && !clock.exempt && notLater && (
    <div className="card note">
      <b>Alerts can arrive late.</b> While the phone sleeps, Android lets apps check only now and then. Allow ProjectInvest to check
      every 15 minutes (about 1% battery a day on Wi-Fi, 2-3% on mobile data).
      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        <button className="btn sm primary" onClick={() => { void askExemption(); }}>Allow</button>
        <button className="btn sm ghost" onClick={() => { try { localStorage.setItem(DISMISS, "1"); } catch { /* fine */ } setNotLater(false); }}>Not now</button>
      </div>
    </div>);

  if (data && !all.length) return (
    <div className="stack alerts-page">
      <Blocked clock={clock} />
      {allowCard}
      <div className="card"><p className="muted" style={{ margin: "0 0 6px" }}>No alerts yet. New ones show up here.</p>
        <a href="#/settings?alerts=1">Choose what to watch</a></div>
    </div>);

  const days: [string, FeedItem[]][] = [];
  for (const x of shownItems.slice(0, shown)) {
    const d = dayOf(x.at), last = days[days.length - 1];
    if (last && last[0] === d) last[1].push(x); else days.push([d, [x]]);
  }

  return (
    <div className="stack alerts-page">
      <Blocked clock={clock} />
      {allowCard}
      <div className="card">
        <div className="row" style={{ alignItems: "baseline", justifyContent: "space-between" }}>
          <h2 style={{ margin: 0 }}>Summary</h2>
          <span className="muted small">{checked ? `Checked ${time(checked)}` : "Not checked yet"}</span>
        </div>
        <p className="summary-line">{sum.n ? `${sum.n} today${sum.urgent ? ` · ${sum.urgent} urgent` : ""}` : "Nothing yet today."}</p>
        {sum.n > 3 && <ul className="summary-top">{sum.top.map((x) => (
          <li key={x.id} dir="auto"><button className="ticker-chip" onClick={() => onOpenStock(x.ticker)}>{x.ticker}</button> <Line x={x} /></li>))}</ul>}
        {pending > 0 && <p className="muted small" style={{ margin: "6px 0 0" }}>{pending} of the whole market's alerts come together in your evening summary notification.</p>}
      </div>

      <input className="alerts-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search alerts" enterKeyHint="search"
        autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
        placeholder="Stock or word: NVDA, lawsuit, CEO" />
      <div className="chips">
        <button className={`chip${cat === "all" ? " on" : ""}`} aria-pressed={cat === "all"} onClick={() => setCat("all")}>All {found.length}</button>
        {CATEGORIES.filter(([k]) => c[k] || k === cat).map(([k, l]) => (
          <button key={k} className={`chip${cat === k ? " on" : ""}`} aria-pressed={cat === k} onClick={() => setCat(cat === k ? "all" : k)}>{l} {c[k] ?? 0}</button>))}
      </div>
      {msg && <p className="note small" style={{ margin: 0 }}>{msg}</p>}
      {!shownItems.length && <p className="muted">Nothing matches{q ? ` "${q}"` : ""}.</p>}

      {days.map(([d, xs]) => (
        <div key={d}>
          <h3 className="alerts-day">{dayLabel(d, now)}</h3>
          <ul className="alerts-feed">
            {xs.map((x) => (
              <li key={x.id} className={x.urgent ? "urgent" : ""}>
                <div className="alert-head">
                  <button className="ticker-chip" onClick={() => onOpenStock(x.ticker)} aria-label={`Open ${x.ticker}`}>{x.ticker}</button>
                  <span className="alert-cat">{x.urgent && <b className="urgent-tag">Urgent · </b>}{CATEGORY_LABEL[x.cat]}</span>
                  <span className="alert-time">{time(x.at)}</span>
                </div>
                <Line x={x} />
                {x.more && <More xs={x.more} />}
                <div className="alert-foot">
                  <span className="muted small alert-detail" dir="auto">{x.detail}</span>
                  {!x.mine && !x.group && <button className="link small" aria-pressed={following.includes(x.ticker)} onClick={() => { void doFollow(x); }}>
                    {following.includes(x.ticker) ? "Following" : "Follow"}</button>}
                </div>
              </li>))}
          </ul>
        </div>
      ))}
      {shownItems.length > shown && <button className="btn ghost" onClick={() => setShown(shown + PAGE)}>Show more ({shownItems.length - shown})</button>}
      <p className="muted small" style={{ textAlign: "center" }}><a href="#/settings?alerts=1">Notification settings</a></p>
    </div>
  );
}
