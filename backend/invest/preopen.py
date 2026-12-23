"""The pre-open brief: what changed overnight for each holding, before the US market opens (about 8:45 New York time,
weekdays, only when the user turns it on in Settings). Built by code from primary data, no AI:

  pre-market move   the live quote's newest pre-market (or, before any, night-session) trade, labelled by its session
                    (thin trading)
  new filings       the company's SEC filings accepted since the last brief (needs the user's SEC contact)
  earnings today    the company's next earnings date in Yahoo's calendar is today
  analyst changes   up/downgrades and target changes dated since the last brief (Yahoo)

`changes()` diffs against the last brief: everything new since it ran, plus holdings added or sold since. A quiet
day is one line. The advisor reads the same thing with `python -m invest.tools changes` (it never moves the marker).
Filings are read live and not kept; the state saved between briefs is only its time and the held tickers.
"""
from __future__ import annotations

import datetime as dt
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Optional

from .db import DB

STATE_KEY = "preopen_state"
NY = "America/New_York"
QUIET_MOVE_PCT = 1.0            # a pre-market move under 1% is not news on its own
MAX_FILINGS = 6


def _ny(t: Optional[float] = None) -> dt.datetime:
    from zoneinfo import ZoneInfo
    base = dt.datetime.fromtimestamp(t, dt.timezone.utc) if t is not None else dt.datetime.now(dt.timezone.utc)
    return base.astimezone(ZoneInfo(NY))


def last_close_before(now: dt.datetime) -> dt.datetime:
    """The last US close before today (the first brief looks back to it): 16:00 New York, 13:00 on a short day."""
    from .us_calendar import early_close, trading_day
    from zoneinfo import ZoneInfo
    d = now.astimezone(ZoneInfo(NY)).date() - dt.timedelta(days=1)
    while not trading_day(d):
        d -= dt.timedelta(days=1)
    return dt.datetime.combine(d, dt.time(13 if early_close(d) else 16, 0), ZoneInfo(NY))


# ------------------------------------------------------------------ the four checks (each one replaceable in tests)
def premarket(tickers: list[str]) -> dict[str, Any]:
    from .tools import fresh
    return fresh.quote(tickers).get("quotes") or {}


def filings(ticker: str, settings: dict, since: dt.datetime) -> list[dict]:
    """SEC filings accepted after `since` (newest first). Raises sec.NeedsContact without the user's contact."""
    from .disclosures import sec
    ua = sec.user_agent(settings)
    c = sec.cik(ticker, ua)
    if c is None:
        return []
    sub = sec._cached(f"sub:{c}", lambda: sec._get(f"https://data.sec.gov/submissions/CIK{c:010d}.json", ua))
    r = sub["filings"]["recent"]
    out = []
    for i in range(len(r.get("form") or [])):
        acc = str(r["acceptanceDateTime"][i] or "")
        try:
            at = dt.datetime.fromisoformat(acc.replace("Z", "+00:00"))
        except ValueError:
            continue
        if at.tzinfo is None:
            at = at.replace(tzinfo=dt.timezone.utc)
        if at <= since:
            continue
        no = r["accessionNumber"][i]
        out.append({"form": r["form"][i], "accepted": _ny(at.timestamp()).strftime("%b %d %H:%M ET"),
                    "url": f"https://www.sec.gov/Archives/edgar/data/{c}/{no.replace('-', '')}/{no}-index.htm"})
    return out


def earnings_today(ticker: str, today: dt.date) -> bool:
    from .tools import yahoo
    cal = yahoo._t(ticker).calendar or {}
    ed = cal.get("Earnings Date") if isinstance(cal, dict) else None
    return bool(ed) and any(str(d)[:10] == today.isoformat() for d in ed)


def analyst(ticker: str, since: dt.datetime) -> list[dict]:
    import pandas as pd
    from .tools import yahoo
    ud = yahoo._t(ticker).upgrades_downgrades
    if ud is None or not len(ud):
        return []
    out = []
    for when, row in ud.iterrows():
        ts = pd.Timestamp(when)
        ts = ts.tz_localize("UTC") if ts.tzinfo is None else ts
        if ts.to_pydatetime() <= since:
            continue
        out.append({"date": str(when)[:10], "firm": row.get("Firm"), "action": row.get("Action"), "grade": row.get("ToGrade"),
                    "from": row.get("FromGrade") or None, "target": row.get("currentPriceTarget") or None,
                    "prior_target": row.get("priorPriceTarget") or None})
    return out[:5]


CHECKS: dict[str, Callable] = {"premarket": premarket, "filings": filings, "earnings_today": earnings_today, "analyst": analyst}


# ------------------------------------------------------------------ the diff
def _held(db: DB) -> list[dict]:
    from .portfolio import Portfolio
    from .prices import QuoteCache, YFinanceProvider
    tickers = Portfolio(db, QuoteCache(YFinanceProvider())).tickers()
    kinds = {r["ticker"]: r["kind"] for r in db.all("SELECT ticker, kind FROM assets")}
    return [{"t": t, "kind": kinds.get(t)} for t in tickers]


def changes(db: DB, settings: dict, since: Optional[dt.datetime] = None, now: Optional[dt.datetime] = None,
            holdings: Optional[list[dict]] = None) -> dict:
    """What changed for each holding since the last brief (or `since`). Read-only: `save_state` moves the marker."""
    from .disclosures.sec import NeedsContact
    now = now or _ny()
    state = db.get_json(STATE_KEY, {}) or {}
    if since is None:
        since = _ny(float(state["at"])) if state.get("at") else last_close_before(now)
    held = holdings if holdings is not None else _held(db)
    tickers = [h["t"] for h in held]
    stocks = [h["t"] for h in held if h.get("kind") in ("stock", None)]
    gaps: list[str] = []
    quotes: dict = {}
    try:
        quotes = CHECKS["premarket"](tickers) if tickers else {}
    except Exception as e:
        gaps.append(f"Pre-market prices did not load ({type(e).__name__}).")

    def per(t: str) -> dict:
        row: dict[str, Any] = {"t": t}
        q = quotes.get(t) or {}
        ext = q.get("extended") if isinstance(q, dict) else None
        if ext and ext.get("session") in ("pre-market", "night session") and ext.get("change_vs_close_pct") is not None:
            row["premarket"] = {"pct": ext["change_vs_close_pct"], "price": ext.get("price"), "currency": q.get("currency"),
                                "time": ext.get("time"), "session": ext["session"]}
        if t in stocks:
            for k, fn, args in (("filings", CHECKS["filings"], (t, settings, since)),
                                ("earnings_today", CHECKS["earnings_today"], (t, now.date())),
                                ("analyst", CHECKS["analyst"], (t, since))):
                try:
                    v = fn(*args)
                    if v:
                        row[k] = v[:MAX_FILINGS] if isinstance(v, list) else v
                except NeedsContact:
                    row["filings_not_checked"] = True
                except Exception as e:
                    row.setdefault("failed", []).append(f"{k}: {type(e).__name__}")
        big = abs((row.get("premarket") or {}).get("pct") or 0) >= QUIET_MOVE_PCT
        row["quiet"] = not (big or row.get("filings") or row.get("earnings_today") or row.get("analyst"))
        return row

    with ThreadPoolExecutor(max(1, min(6, len(tickers)))) as ex:
        rows = list(ex.map(per, tickers))
    if any(r.pop("filings_not_checked", False) for r in rows):
        gaps.append("SEC filings not checked: add your SEC contact in Settings > Data sources.")
    for r in rows:
        for f in r.pop("failed", []):
            gaps.append(f"{r['t']} {f.split(':')[0]} did not load.")
    before = set(state.get("tickers") or []) if state.get("at") else set(tickers)
    return {"as_of": now.strftime("%Y-%m-%d %H:%M ET"), "since": since.strftime("%Y-%m-%d %H:%M ET"),
            "since_last_brief": bool(state.get("at")), "holdings": rows,
            "new_holdings": sorted(set(tickers) - before), "no_longer_held": sorted(before - set(tickers)),
            "quiet": all(r["quiet"] for r in rows) and not (set(tickers) ^ before), "data_gaps": gaps,
            "note": "Pre-market trades are thin: indicative only. Filings: SEC EDGAR, accepted since the last brief. "
                    "Earnings and analyst actions: Yahoo Finance."}


def save_state(db: DB, ch: dict, at: float) -> None:
    db.set_json(STATE_KEY, {"at": at, "tickers": [r["t"] for r in ch["holdings"]]})


# ------------------------------------------------------------------ the report
def _pct(x: float) -> str:
    return f"{'+' if x > 0 else ''}{x:.1f}%"


def report_body(ch: dict) -> tuple[str, dict]:
    """(title, body). Facts only: never "buy" or "sell"."""
    rows = ch["holdings"]
    if not rows:
        return "Pre-open: no holdings", {"summary": "Pre-open: no holdings to check.", "tickers": [], "sections": []}
    loud = [r for r in rows if not r["quiet"]]
    if ch["quiet"]:
        moves = [r for r in rows if r.get("premarket")]
        top = max(moves, key=lambda r: abs(r["premarket"]["pct"])) if moves else None
        line = (f"Quiet before the open: no new filings, earnings or analyst changes on your {len(rows)} holdings"
                + (f"; biggest pre-market move {top['t']} {_pct(top['premarket']['pct'])}." if top else "."))
        body = {"summary": line, "tickers": [r["t"] for r in rows], "sections": []}
        if ch["data_gaps"]:
            body["data_gaps"] = ch["data_gaps"]
        return "Pre-open: quiet", body
    sections = []
    for r in loud:
        pts, src = [], []
        pm = r.get("premarket")
        if pm:
            price = f" at {pm['price']:g} {pm.get('currency') or ''}".rstrip() if pm.get("price") else ""
            name = "Night session" if pm.get("session") == "night session" else "Pre-market"
            pts.append(f"{name} {_pct(pm['pct'])}{price} ({pm.get('time') or 'time unknown'}; thin trading)")
            src.append({"title": "Quote (Yahoo Finance)", "url": f"https://finance.yahoo.com/quote/{r['t']}"})
        for f in r.get("filings") or []:
            pts.append(f"New SEC filing: {f['form']} (accepted {f['accepted']})")
            src.append({"title": f"SEC {f['form']}", "url": f["url"]})
        if r.get("earnings_today"):
            pts.append("Earnings expected today (Yahoo calendar; confirm the time on the company site)")
            src.append({"title": "Earnings calendar", "url": f"https://finance.yahoo.com/quote/{r['t']}/analysis"})
        for a in r.get("analyst") or []:
            grade = f"{a['from']} → {a['grade']}" if a.get("from") and a.get("from") != a.get("grade") else (a.get("grade") or "")
            tgt = f", target {a['prior_target']:g} → {a['target']:g}" if a.get("prior_target") and a.get("target") else \
                f", target {a['target']:g}" if a.get("target") else ""
            pts.append(f"Analyst: {a.get('firm') or '?'} {a.get('action') or ''} {grade}{tgt} ({a['date']})".replace("  ", " "))
        if r.get("analyst"):
            src.append({"title": "Analyst actions", "url": f"https://finance.yahoo.com/quote/{r['t']}/analysis"})
        sections.append({"id": r["t"], "title": r["t"], "signal": "n/a", "points": pts, "sources": src})
    quiet = [r["t"] for r in rows if r["quiet"]]
    summary = f"Before the open: {len(loud)} of {len(rows)} holdings have something new ({', '.join(r['t'] for r in loud)})."
    if quiet:
        summary += f" Quiet: {', '.join(quiet)}."
    if ch["new_holdings"] or ch["no_longer_held"]:
        summary += "".join([f" New since the last brief: {', '.join(ch['new_holdings'])}." if ch["new_holdings"] else "",
                            f" No longer held: {', '.join(ch['no_longer_held'])}." if ch["no_longer_held"] else ""])
    body = {"summary": summary, "tickers": [r["t"] for r in loud], "sections": sections}
    if ch["data_gaps"]:
        body["data_gaps"] = ch["data_gaps"]
    return f"Pre-open: {', '.join(r['t'] for r in loud[:4])}{'…' if len(loud) > 4 else ''}", body


def run(db: DB, settings: dict, now: Optional[dt.datetime] = None) -> int:
    """Build today's brief, save it as a 'preopen' report and move the marker. Returns the report id."""
    from .reports import Reports
    now = now or _ny()
    ch = changes(db, settings, now=now)
    title, body = report_body(ch)
    rid = Reports(db).add(title, body, "preopen", body.get("tickers"), "schedule")
    save_state(db, ch, now.timestamp())
    return rid


def due(settings: dict, state: dict, now: dt.datetime) -> bool:
    """On (Settings), a weekday, after the set time (8:45 New York) and before the open, and not run today yet."""
    p = (settings.get("scans") or {}).get("preopen") or {}
    if not p.get("enabled"):
        return False
    ny = now.astimezone(_ny().tzinfo)
    hh, mm = (int(x) for x in str(p.get("time") or "08:45").split(":"))
    return ny.weekday() < 5 and dt.time(hh, mm) <= ny.time() < dt.time(9, 30) and state.get("preopen_done") != ny.date().isoformat()
