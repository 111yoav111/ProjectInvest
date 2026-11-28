"""Optional background jobs, OFF by default (Settings → Scans & alerts).

* Alerts (no AI, free): every 15 min, any holding that moved more than X% today
  gets one 'alert' report per day.
* Daily report (uses Claude Code, i.e. your subscription): once a day at the
  set time, runs the /invest daily workflow headless and saves a 'daily' report.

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
    return ids


def daily_due(db: DB, now: dt.datetime) -> bool:
    d = get_settings(db)["scans"]["daily_report"]
    if not d["enabled"]:
        return False
    hh, mm = (int(x) for x in d["time"].split(":"))
    state = db.get_json(STATE_KEY, {})
    return now.time() >= dt.time(hh, mm) and state.get("daily_done") != now.date().isoformat()


async def loop(db: DB, pf: Portfolio, runner: ChatRunner) -> None:
    last_alert: float | None = None
    while True:
        try:
            now = dt.datetime.now()
            if last_alert is None or asyncio.get_running_loop().time() - last_alert > 15 * 60:
                last_alert = asyncio.get_running_loop().time()
                await asyncio.to_thread(check_alerts, db, pf, now)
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
