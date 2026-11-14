"""What the Insiders tab and the advisor's tools ask for, built on the live readers.

Reading a year of House filings takes ~30-40 s the first time, so it runs in the
background and the callers get progress until it is ready; afterwards it is in
memory for this run (nothing is saved to disk).
"""
from __future__ import annotations

import datetime as dt
import threading
import time
from collections import Counter, defaultdict
from typing import Any, Optional

from . import house, senate, uk

LATE_DAYS = 45                 # the STOCK Act deadline for reporting a trade
_lock = threading.Lock()
_years: dict[int, dict] = {}    # year -> result of house.trades(year)
_loading: dict[int, threading.Thread] = {}
_errors: dict[int, str] = {}
_settings: dict = {}            # the user's Data sources choices (Senate terms), set by the app


def use_settings(s: Optional[dict]) -> None:
    _settings.clear()
    _settings.update(s or {})


def _load(year: int) -> None:
    try:
        r = house.trades(year)
        r["chambers"] = ["House"]
        r["senate"] = senate.accepted(_settings)
        if r["senate"]:
            try:
                s = senate.trades(year, _settings)
                r["trades"] = sorted(r["trades"] + s["trades"], key=lambda t: min(t["date"], t["notified"]), reverse=True)
                r["filings"] += s["filings"]
                r["read"] += s["read"]
                r["failed"] = r["failed"] + s["failed"]
                r["scanned_paper"] = r["scanned_paper"] + s["scanned_paper"]
                r["chambers"].append("Senate")
            except Exception as e:
                r["senate_error"] = f"Senate reports did not load ({type(e).__name__}: {str(e)[:120]})"
        with _lock:
            _years[year] = {**r, "loaded_at": time.time()}
            _errors.pop(year, None)
    except Exception as e:
        with _lock:
            _errors[year] = f"{type(e).__name__}: {str(e)[:160]}"
    finally:
        with _lock:
            _loading.pop(year, None)


def house_year(year: int, wait: bool = False) -> Optional[dict]:
    """The year's trades if read; otherwise starts reading in the background (or waits, for the CLI)."""
    with _lock:
        y = _years.get(year)
        if y and time.time() - y["loaded_at"] < 6 * 3600 and y.get("senate", False) == senate.accepted(_settings):
            return y
        if year not in _loading:
            t = threading.Thread(target=_load, args=(year,), daemon=True)
            _loading[year] = t
            t.start()
        t = _loading.get(year)
    if wait and t:
        t.join()
        with _lock:
            return _years.get(year)
    return None


def warm_uk() -> None:
    if uk.cached() is None:
        threading.Thread(target=lambda: _safe(uk.shareholdings), daemon=True).start()


def status(year: int) -> dict:
    p = house.progress().get(year, {})
    with _lock:
        ready = year in _years
        return {"year": year, "ready": ready, "loading": year in _loading, "done": p.get("done", 0), "total": p.get("total", 0),
                "error": _errors.get(year), "loaded_at": _years[year]["loaded_at"] if ready else None}


def _safe(fn):
    try:
        return fn()
    except Exception:
        return None


def _who(t: dict) -> str:
    """One key per member: filings spell names differently ("John McGuire", "John J Mr McGuire III")."""
    return f"{t.get('district') or ''}|{(t.get('last') or t['name'].split()[-1]).lower()}"


def _late(t: dict) -> Optional[int]:
    try:
        if t.get("date_suspect"):
            return None
        d = (dt.date.fromisoformat(t["notified"]) - dt.date.fromisoformat(t["date"])).days
        return d if d > LATE_DAYS else None
    except Exception:
        return None


def _row(t: dict) -> dict:
    return {**{k: t.get(k) for k in ("name", "district", "asset", "ticker", "type", "tx", "date", "notified", "owner",
                                    "amount", "amount_min", "amount_max", "source", "date_suspect")}, "late_days": _late(t)}


def overview(year: int) -> dict:
    """Dashboard: totals, most active members, most bought/sold stocks, latest trades."""
    y = house_year(year)
    if y is None:
        return {"loading": status(year)}
    tr = y["trades"]
    people: dict[str, dict] = {}
    for t in tr:
        p = people.setdefault(_who(t), {"name": t["name"], "district": t["district"], "trades": 0, "buys": 0, "sells": 0,
                                          "min_total": 0, "last": "", "tickers": Counter()})
        p["trades"] += 1
        if t["tx"] == "buy":
            p["buys"] += 1
        elif t["tx"].startswith("sell"):
            p["sells"] += 1
        p["min_total"] += t.get("amount_min") or 0
        p["last"] = max(p["last"], t["date"])
        if t.get("ticker"):
            p["tickers"][t["ticker"]] += 1
    members = sorted(({**p, "tickers": [k for k, _ in p["tickers"].most_common(5)]} for p in people.values()),
                     key=lambda p: -p["trades"])
    stocks: dict[str, dict] = {}
    for t in tr:
        if not t.get("ticker") or t["type"] not in ("stock", "option", "ETF"):
            continue
        s = stocks.setdefault(t["ticker"], {"ticker": t["ticker"], "name": t["asset"].split(" (")[0][:60], "buys": 0, "sells": 0,
                                            "people": set(), "last": ""})
        if t["tx"] == "buy":
            s["buys"] += 1
        elif t["tx"].startswith("sell"):
            s["sells"] += 1
        s["people"].add(_who(t))
        s["last"] = max(s["last"], t["date"])
    top = sorted(({**s, "people": len(s["people"])} for s in stocks.values()), key=lambda s: -(s["buys"] + s["sells"]))
    src = "Clerk of the U.S. House of Representatives (Periodic Transaction Reports)"
    if "Senate" in y.get("chambers", []):
        src += " + U.S. Senate eFD (Periodic Transaction Reports)"
    return {"year": year, "source": src, "chambers": y.get("chambers", ["House"]), "senate_error": y.get("senate_error"),
            "senate_enabled": y.get("senate", False),
            "filings": y["filings"], "read": y["read"], "scanned_paper": y["scanned_paper"], "failed": y["failed"],
            "totals": {"trades": len(tr), "members": len(people), "buys": sum(1 for t in tr if t["tx"] == "buy"),
                       "sells": sum(1 for t in tr if t["tx"].startswith("sell")), "late": sum(1 for t in tr if _late(t))},
            "members": members, "stocks": top[:60], "latest": [_row(t) for t in tr[:150]], "loaded_at": y["loaded_at"]}


def person(name: str, year: int) -> dict:
    y = house_year(year)
    if y is None:
        return {"loading": status(year)}
    q = name.lower().strip()
    rows = [t for t in y["trades"] if q in t["name"].lower()]
    names = sorted({t["name"] for t in rows})
    by_stock: dict[str, dict] = defaultdict(lambda: {"buys": 0, "sells": 0, "min_total": 0})
    for t in rows:
        k = t.get("ticker") or t["asset"][:40]
        b = by_stock[k]
        if t["tx"] == "buy":
            b["buys"] += 1
        elif t["tx"].startswith("sell"):
            b["sells"] += 1
        b["min_total"] += t.get("amount_min") or 0
    return {"year": year, "query": name, "matches": names, "trades": [_row(t) for t in rows],
            "by_stock": sorted(({"stock": k, **v} for k, v in by_stock.items()), key=lambda x: -x["min_total"]),
            "scanned_paper": [p for p in y["scanned_paper"] if q in p["name"].lower()]}


def ticker(symbol: str, years: list[int]) -> dict:
    """Every official who traded this stock in the given years (years not read yet are reported as loading)."""
    s = symbol.upper().strip()
    rows, loading = [], []
    for year in years:
        y = house_year(year)
        if y is None:
            loading.append(status(year))
            continue
        rows += [t for t in y["trades"] if t.get("ticker") == s]
    rows.sort(key=lambda t: min(t["date"], t["notified"]), reverse=True)
    who: dict[str, dict] = {}
    for t in rows:
        w = who.setdefault(_who(t), {"name": t["name"], "district": t["district"], "buys": 0, "sells": 0, "last": t["date"], "min_total": 0})
        if t["tx"] == "buy":
            w["buys"] += 1
        elif t["tx"].startswith("sell"):
            w["sells"] += 1
        w["min_total"] += t.get("amount_min") or 0
    return {"ticker": s, "years": years, "trades": [_row(t) for t in rows], "people": sorted(who.values(), key=lambda w: -w["min_total"]),
            "loading": loading or None}


def uk_holdings(company: Optional[str] = None) -> dict:
    rows = uk.shareholdings()
    if company:
        q = company.lower()
        rows = [r for r in rows if q in (r.get("company") or "").lower()]
    return {"source": "UK Parliament, Register of Members' Financial Interests (category 7, shareholdings)",
            "note": "The UK publishes holdings above GBP 70,000 or 15% of a company, not individual trades.",
            "holdings": rows}


DEFAULT_COMPANIES = ["AAPL", "MSFT", "NVDA", "MU", "GOOGL", "AMZN", "META", "AVGO", "TSLA", "AMD", "TSM", "ORCL", "NFLX", "PLTR", "INTC", "LMT"]


def company(symbol: str, year: int, settings: Optional[dict] = None) -> dict:
    """One stock: officials who traded it (this year and last), company insiders, big holders, UK MPs holding it."""
    from concurrent.futures import ThreadPoolExecutor
    from . import insiders
    s = symbol.upper().strip()

    def name_of():
        try:
            from .. import yahoo_direct
            return yahoo_direct.quote(s).get("name")
        except Exception:
            return None
    with ThreadPoolExecutor(3) as ex:                 # the parts come from different places: fetch them side by side
        f_ins, f_name = ex.submit(insiders.company, s, settings), ex.submit(name_of)
        out = f_ins.result()
        name = f_name.result()
    out["name"] = name
    out["officials"] = ticker(s, [year, year - 1])
    # UK MPs' holdings: from memory if read already; else start reading it and show it on the next refresh
    held = uk.cached()
    if held is None:
        threading.Thread(target=lambda: _safe(uk.shareholdings), daemon=True).start()
        out["uk_loading"] = True
    key = (name or s).split(",")[0].replace(" Inc.", "").replace(" Corporation", "").replace(" Inc", "").strip()
    out["uk"] = [h for h in (held or []) if key and key.lower() in (h.get("company") or "").lower()]
    return out
