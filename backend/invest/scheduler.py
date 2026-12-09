"""Optional background jobs, OFF by default (Settings → Scans & alerts).

* Alerts (no AI, free): every 15 min, any holding that moved more than X% today
  gets one 'alert' report per day.
* Daily report (uses Claude Code, i.e. your subscription): once a day at the
  set time, runs the /invest daily workflow headless and saves a 'daily' report.
* Pre-open brief (no AI, free): weekdays at 8:45 New York time, what changed overnight
  for each holding (preopen.py), saved as a 'preopen' report.

They only run while the local server is running.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import logging

from .chat import ChatRunner
from .db import DB
from .portfolio import Portfolio
from .reports import Reports
from .settings import get_settings

log = logging.getLogger("invest.scheduler")
STATE_KEY = "scheduler_state"

DAILY_PROMPT = ("Run the daily report from the /invest skill: portfolio + alerts, news for holdings that moved, "
                "upcoming earnings. Save it with `report save .inbox/report.json --kind daily --source schedule`. Keep it short.")


def check_alerts(db: DB, pf: Portfolio, now: dt.datetime) -> list[int]:
    s = get_settings(db)
    a = s["scans"]["alerts"]
    if not a["enabled"]:
        return []
    state = db.get_json(STATE_KEY, {})
    # One alert per ticker per trading session (keyed by its previous close), so
    # Friday's move is not re-sent on Saturday and Sunday.
    sent: dict = state.get("alerted_session", {})
    thr = float(a["move_pct"]) / 100
    snap = pf.snapshot(force=True)
    ids = []
    for h in snap["holdings"]:
        cp = h.get("change_pct")
        if cp is None or abs(cp) < thr or sent.get(h["ticker"]) == h["prev_close"]:
            continue
        direction = "up" if cp > 0 else "down"
        body = {"summary": f"{h['ticker']} is {direction} {abs(cp) * 100:.1f}% today "
                           f"({h['weight'] * 100:.1f}% of your portfolio).",
                "tickers": [h["ticker"]],
                "sections": [{"title": "Move", "signal": "bullish" if cp > 0 else "bearish",
                              "points": [f"Price {h['price']:.2f} {h['currency']} vs previous close {h['prev_close']:.2f}",
                                         f"Position value {h['value']:.0f} {snap['base_currency']}"],
                              "sources": [{"title": "Yahoo Finance", "url": f"https://finance.yahoo.com/quote/{h['ticker']}"}]}]}
        ids.append(Reports(db).add(f"Alert: {h['ticker']} {direction} {abs(cp) * 100:.1f}%", body, "alert", [h["ticker"]], "schedule"))
        sent[h["ticker"]] = h["prev_close"]
    db.set_json(STATE_KEY, {**state, "alerted_session": sent})
    ids += check_price_levels(db, pf, now)
    ids += check_theses(db, now)
    return ids


def check_price_levels(db: DB, pf: Portfolio, now: dt.datetime) -> list[int]:
    """Part of the alert check: one alert when a stock is at or under its "under" level, or at or over its "over" level
    (Watchlist / stock page). Each level is sent once; setting it again re-arms it. Neutral wording, no advice."""
    rows = db.all("SELECT * FROM price_alerts")
    if not rows:
        return []
    qs = pf.quotes.get([r["ticker"] for r in rows])
    ids = []
    for r in rows:
        q = qs.get(r["ticker"])
        if q is None or q.price is None:
            continue
        for side, level, hit in (("below", r["below"], r["below_hit"]), ("above", r["above"], r["above_hit"])):
            if level is None or hit or not (q.price <= level if side == "below" else q.price >= level):
                continue
            word = "at or under" if side == "below" else "at or over"
            body = {"summary": f"{r['ticker']} is {word} your level of {level:g} {q.currency}: now {q.price:.2f}.",
                    "tickers": [r["ticker"]],
                    "sections": [{"title": "Price level", "signal": "n/a",
                                  "points": [f"Your level: {word.split(' ', 2)[2]} {level:g} {q.currency}",
                                             f"Price {q.price:.2f} {q.currency}" + (f", previous close {q.prev_close:.2f}" if q.prev_close else "")],
                                  "sources": [{"title": "Yahoo Finance", "url": f"https://finance.yahoo.com/quote/{r['ticker']}"}]}]}
            with db.tx() as c:
                # only if the level is still the one read (it may have been changed meanwhile)
                done = c.execute(f"UPDATE price_alerts SET {side}_hit=? WHERE ticker=? AND {side}=? AND {side}_hit IS NULL",
                                 (now.isoformat(timespec="seconds"), r["ticker"], level)).rowcount
            if done:
                ids.append(Reports(db).add(f"Alert: {r['ticker']} {word} {level:g}", body, "alert", [r["ticker"]], "schedule"))
    return ids


THESIS_EVERY_S = 3600


def check_theses(db: DB, now: dt.datetime, facts_fn=None) -> list[int]:
    """Part of the alert check (at most hourly): one alert when a thesis condition newly fails, and one when a 3- or
    12-month review comes due. Says "thesis condition failed", never what to do about it."""
    from . import thesis
    state = db.get_json(STATE_KEY, {})
    if now.timestamp() - float(state.get("thesis_at") or 0) < THESIS_EVERY_S:
        return []
    failed: dict = state.get("thesis_failed", {})
    asked: dict = state.get("thesis_review", {})
    ids = []
    for t in thesis.all_tickers(db):
        r = thesis.check(db, t, facts_fn or thesis.facts, now.date())
        new = [x for x in r.get("conditions") or [] if x["status"] == "failed" and x["text"] not in failed.get(t, [])]
        if new:
            pts = [f"{x['text']}: now {x['value']:g} ({x.get('as_of') or 'latest'})" for x in new]
            body = {"summary": f"{t}: thesis condition failed ({len(new)}). Your own rule; review your thesis.", "tickers": [t],
                    "sections": [{"title": "Thesis", "signal": "n/a", "points": pts,
                                  "sources": [{"title": "Data", "url": x["source"]} for x in new if x.get("source")][:3]}]}
            ids.append(Reports(db).add(f"{t}: thesis condition failed", body, "alert", [t], "schedule"))
        failed[t] = [x["text"] for x in r.get("conditions") or [] if x["status"] == "failed"]
        due = r.get("review_due")
        if due and asked.get(t) != due:
            ids.append(Reports(db).add(f"{t}: {due} thesis review", {"summary": f"{t}: your {due} thesis review is due. "
                                       "Reread why you bought it and whether the conditions still fit.", "tickers": [t], "sections": []},
                                       "alert", [t], "schedule"))
            asked[t] = due
    db.set_json(STATE_KEY, {**db.get_json(STATE_KEY, {}), "thesis_at": now.timestamp(), "thesis_failed": failed, "thesis_review": asked})
    return ids


def daily_due(db: DB, now: dt.datetime) -> bool:
    d = get_settings(db)["scans"]["daily_report"]
    if not d["enabled"]:
        return False
    hh, mm = (int(x) for x in d["time"].split(":"))
    state = db.get_json(STATE_KEY, {})
    return now.time() >= dt.time(hh, mm) and state.get("daily_done") != now.date().isoformat()


def preopen_due(db: DB, now: dt.datetime) -> bool:
    from . import preopen
    return preopen.due(get_settings(db), db.get_json(STATE_KEY, {}), now)


def run_preopen(db: DB, now: dt.datetime) -> int:
    """The pre-open brief (preopen.py): built by code, no AI. Marked done first, so a failure does not repeat all morning."""
    from . import preopen
    ny = now.astimezone(preopen._ny().tzinfo)
    db.set_json(STATE_KEY, {**db.get_json(STATE_KEY, {}), "preopen_done": ny.date().isoformat()})
    return preopen.run(db, get_settings(db), ny)


async def loop(db: DB, pf: Portfolio, runner: ChatRunner) -> None:
    last_alert: float | None = None
    while True:
        try:
            now = dt.datetime.now()
            if last_alert is None or asyncio.get_running_loop().time() - last_alert > 15 * 60:
                last_alert = asyncio.get_running_loop().time()
                await asyncio.to_thread(check_alerts, db, pf, now)
            utc = dt.datetime.now(dt.timezone.utc)
            if preopen_due(db, utc):
                log.info("building the pre-open brief")
                await asyncio.to_thread(run_preopen, db, utc)
            if daily_due(db, now) and not runner.lock.locked():
                db.set_json(STATE_KEY, {**db.get_json(STATE_KEY, {}), "daily_done": now.date().isoformat()})
                log.info("running daily report")
                # unattended: no edits, web pages only from primary sources, injection flags noted in the report
                async for ev in runner.run(DAILY_PROMPT, unattended=True):
                    if ev["type"] == "error":
                        log.warning("daily report: %s", ev["message"])
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("scheduler tick failed")
        await asyncio.sleep(60)
