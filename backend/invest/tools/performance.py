"""`performance [--since YYYY-MM-DD]`: how the portfolio did against the S&P 500, and its dividends per year.

The same figures as the app's own pages: the return is the "Value over time" chart's (time-weighted, so money added or
taken out does not count as a gain), the dividends are the Dividends card's. The index is read over the portfolio's
first and last day, so both lines cover the same time. Neither side counts dividends.
"""
from __future__ import annotations

import datetime as dt
from typing import Optional

import pandas as pd

INDEX = "^GSPC"


def _period(pf, start: str) -> dict:
    h = pf.history(start)
    pts = h.get("points") or []
    if len(pts) < 2:
        return {"none": "too few trading days to measure"}
    first, last = pts[0]["date"], pts[-1]["date"]
    out = {"from": first, "to": last, "portfolio_pct": round(pts[-1]["ret"] * 100, 1)}
    try:                                                # from a few days before: the first day may be no US trading day
        px = pf.quotes.provider.history([INDEX], (pd.Timestamp(first) - pd.Timedelta(days=7)).strftime("%Y-%m-%d"))[INDEX].dropna()
        a, b = px[px.index <= pd.Timestamp(first)], px[px.index <= pd.Timestamp(last)]
        sp = (float(b.iloc[-1]) / float(a.iloc[-1]) - 1) * 100
        out.update(sp500_pct=round(sp, 1), ahead_pts=round(pts[-1]["ret"] * 100 - sp, 1))
    except (KeyError, IndexError):
        out["sp500_pct"] = "did not load"
    if h.get("missing"):
        out["missing"] = h["missing"]                   # held, but without prices: the return lacks them
    return out


def performance(pf, since: Optional[str] = None) -> dict:
    trades = pf.db.one("SELECT MIN(date) AS d FROM transactions")
    begin = str((trades or {}).get("d") or "")[:10]
    if not begin:
        raise ValueError("there are no trades yet, so there is no performance to measure")
    if since:
        periods = {"since": _period(pf, max(dt.date.fromisoformat(since).isoformat(), begin))}
    else:
        year = f"{dt.date.today().year}-01-01"
        periods = {"since_first_trade": _period(pf, begin)}
        if begin < year:
            periods = {"this_year": _period(pf, year), **periods}
    d = pf.dividends()
    return {**periods, "base_currency": pf.base_currency(),
            "dividends": {"per_year": {y["year"]: round(y["total"], 2) for y in d.get("years") or []}, "unread": d.get("unread") or None,
                          "note": "estimated from the trades, before tax"},
            "how_to_read": "portfolio_pct is the return with money added or taken out left aside (not the gain on cost in `portfolio`). "
                           "Dividends and fees are in neither figure. The S&P 500 is in dollars. A holding typed in as \"I own N shares\" "
                           "counts only from the day it was typed."}
