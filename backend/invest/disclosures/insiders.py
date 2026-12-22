"""Company insiders (officers, directors, 10% owners) and the largest holders of a stock.

Insider trades are the SEC Form 4 filings as listed by Yahoo Finance (about the last
year); holders are the latest 13F (institutions) and N-PORT (funds) positions.
Read live and kept in memory for this run only (never on disk): one fetch per stock even when several
pages ask at once, reused for an hour.
"""
from __future__ import annotations

import copy
import math
import threading
import time
from typing import Any, Optional

import pandas as pd

KIND = (("sale", "sell"), ("purchase", "buy"), ("buy", "buy"), ("award", "award"), ("grant", "award"),
        ("option exercise", "option exercise"), ("exercise", "option exercise"), ("gift", "gift"),
        ("conversion", "conversion"), ("tax", "tax withholding"))


def _num(x: Any) -> Optional[float]:
    try:
        v = float(x)
        return None if math.isnan(v) else v
    except (TypeError, ValueError):
        return None


def kind_of(text: str, transaction: str = "") -> str:
    """What the insider did, from Yahoo's description. Only 'buy' and 'sell' are decisions with their own
    money on the open market; awards, option exercises, gifts and tax withholding are pay or paperwork."""
    t = f"{text} {transaction}".lower()
    for key, k in KIND:
        if key in t:
            return k
    return "other"


CO_TTL = 3600                 # a stock's insiders are reused this long (Form 4s are filed a few times a month)
CO_TTL_PARTIAL = 300          # ... and only this long when a source failed (try again soon)
_co: dict[tuple, tuple[float, dict]] = {}
_flight: dict[tuple, threading.Event] = {}
_co_lock = threading.Lock()


def company(ticker: str, settings: Optional[dict] = None) -> dict:
    """A stock's company insiders and holders, from memory when read in the last hour. Requests for a stock that
    is being read meanwhile (the stock page asks for its box and its chart marks at once) wait for that read
    instead of starting their own."""
    src = ((settings or {}).get("sources") or {}) if settings is not None else None
    key = (ticker, None if src is None else (src.get("sec_contact_name") or "", src.get("sec_contact_email") or ""))
    for _ in range(2):
        with _co_lock:
            hit = _co.get(key)
            if hit and time.time() - hit[0] < (CO_TTL_PARTIAL if hit[1].get("gaps") else CO_TTL):
                return copy.deepcopy(hit[1])
            ev = _flight.get(key)
            mine = ev is None
            if mine:
                ev = _flight[key] = threading.Event()
        if mine:
            break
        ev.wait(180)              # someone else is reading it: use their answer (or read it ourselves if it failed)
    try:
        out = _company(ticker, settings)
        if out.get("insider_trades") or out.get("institutions") or out.get("funds"):
            with _co_lock:
                _co[key] = (time.time(), copy.deepcopy(out))
                if len(_co) > 400:                            # a long session: keep the newest 400 stocks
                    for k in sorted(_co, key=lambda k: _co[k][0])[:100]:
                        _co.pop(k, None)
        return out
    finally:
        if mine:
            with _co_lock:
                _flight.pop(key, None)
            ev.set()


def _company(ticker: str, settings: Optional[dict] = None) -> dict:
    """SEC Form 4 when the user set an SEC contact (full history, 10b5-1 plans); Yahoo's list otherwise."""
    out = _yahoo(ticker)
    if settings is None:
        return out
    from . import sec
    try:
        s = sec.insider_trades(ticker, settings)
        rows = s["rows"]
        out["insider_trades"] = rows
        out["insider_summary"] = _summary(rows)
        out["insider_source"] = "SEC Form 4 (official)"
        out["sources"]["sec"] = s["source"]
        if s.get("cut"):
            out["gaps"].append(f"Only the newest {s['filings']} SEC Form 4 filings were read (back to {s['cut']}): the 12-month totals are incomplete.")
        if s.get("failed"):
            out["gaps"].append(f"{s['failed']} of the latest {s['filings']} SEC Form 4 filings could not be read (asked again soon).")
    except sec.NeedsContact:
        out["insider_source"] = "Yahoo Finance (add an SEC contact in Settings for the official, complete list)"
    except Exception as e:
        out["insider_source"] = "Yahoo Finance"
        out["gaps"].append(f"SEC Form 4 did not load ({type(e).__name__}); showing Yahoo's list.")
    return out


def _summary(rows: list[dict]) -> dict:
    buys, sells = [r for r in rows if r["kind"] == "buy"], [r for r in rows if r["kind"] == "sell"]
    return {"buys": len(buys), "sells": len(sells), "buy_value": sum(r["value"] or 0 for r in buys),
            "sell_value": sum(r["value"] or 0 for r in sells), "people_buying": len({r["name"] for r in buys}),
            "people_selling": len({r["name"] for r in sells}), "from": rows[-1]["date"] if rows else None,
            "planned_sells": sum(1 for r in sells if r.get("planned_10b5_1"))}


_hits: dict[str, tuple[float, dict]] = {}       # Yahoo's part, in memory for an hour


def _yahoo(ticker: str) -> dict:
    hit = _hits.get(ticker)
    if hit and time.time() - hit[0] < CO_TTL:
        return copy.deepcopy(hit[1])
    out = _yahoo_fetch(ticker)
    if not out["gaps"] and (out.get("insider_trades") or out.get("institutions")):   # an incomplete answer is asked again
        _hits[ticker] = (time.time(), copy.deepcopy(out))
    return out


def _yahoo_fetch(ticker: str) -> dict:
    import yfinance as yf
    from concurrent.futures import ThreadPoolExecutor
    t = yf.Ticker(ticker)
    out: dict[str, Any] = {"ticker": ticker, "gaps": []}
    # Four separate Yahoo requests: run them side by side, then read the results.
    attrs = ("insider_transactions", "institutional_holders", "mutualfund_holders", "major_holders")

    def get(a):
        try:
            return getattr(t, a)
        except Exception as e:
            return e
    with ThreadPoolExecutor(4) as ex:
        got = dict(zip(attrs, ex.map(get, attrs)))

    class _T:                                  # the fetched values, read like the yfinance object
        def __getattr__(self, a):
            v = got[a]
            if isinstance(v, Exception):
                raise v
            return v
    t = _T()
    try:
        tx = t.insider_transactions
        rows = []
        for _, r in (tx if tx is not None else pd.DataFrame()).iterrows():
            k = kind_of(str(r.get("Text") or ""), str(r.get("Transaction") or ""))
            rows.append({"date": str(r.get("Start Date"))[:10], "name": str(r.get("Insider") or "").title(),
                         "role": r.get("Position") or None, "kind": k, "shares": _num(r.get("Shares")),
                         "value": _num(r.get("Value")) or None, "text": r.get("Text") or None,
                         "direct": (r.get("Ownership") or "") == "D"})
        rows.sort(key=lambda r: r["date"], reverse=True)
        out["insider_trades"] = rows
        out["insider_summary"] = _summary(rows)
        out["insider_source"] = "Yahoo Finance"
    except Exception as e:
        out["insider_trades"] = []
        out["gaps"].append(f"Insider trades did not load ({type(e).__name__}).")
    for key, attr in (("institutions", "institutional_holders"), ("funds", "mutualfund_holders")):
        try:
            df = getattr(t, attr)
            out[key] = [{"holder": r.get("Holder"), "pct": _num(r.get("pctHeld")), "shares": _num(r.get("Shares")),
                         "value": _num(r.get("Value")), "change_pct": _num(r.get("pctChange")), "reported": str(r.get("Date Reported"))[:10]}
                        for _, r in (df if df is not None else pd.DataFrame()).iterrows()]
        except Exception as e:
            out[key] = []
            out["gaps"].append(f"{key.title()} did not load ({type(e).__name__}).")
    try:
        mh = t.major_holders
        v = mh.iloc[:, 0] if mh is not None and len(mh) else {}
        out["ownership"] = {"insiders_pct": _num(v.get("insidersPercentHeld")), "institutions_pct": _num(v.get("institutionsPercentHeld")),
                            "institutions": _num(v.get("institutionsCount"))}
    except Exception:
        out["ownership"] = None
    out["sources"] = {"insiders": f"https://finance.yahoo.com/quote/{ticker}/insider-transactions",
                      "holders": f"https://finance.yahoo.com/quote/{ticker}/holders",
                      "sec": f"https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={ticker}&type=4&owner=include&count=40"}
    return out
