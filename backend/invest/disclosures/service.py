"""What the Insiders tab and the advisor's tools ask for, built on the live readers.

Every source is a Feed that is read in the background and shown as it arrives: the first
trades appear within seconds, newest reports first, and the pages keep filling in. Lists of
reports are re-checked every 15 minutes while the tab is in use, and only new reports are
downloaded. Everything stays in memory for this run (nothing is saved to disk).
"""
from __future__ import annotations

import datetime as dt
import threading
import time
from collections import Counter, defaultdict
from typing import Any, Optional

from . import eu, house, oge, senate, uk
from .feed import Feed

LATE_DAYS = 45                 # the STOCK Act deadline for reporting a trade
FRESH = 15 * 60                # re-check the current year's list of reports this often
OLD_YEAR_FRESH = 24 * 3600     # past years rarely change (amendments only)
STOCKLIKE = ("stock", "option", "ETF")
_lock = threading.Lock()
_feeds: dict[tuple[str, int], Feed] = {}
_settings: dict = {}            # the user's Data sources choices (Senate terms), set by the app


def use_settings(s: Optional[dict]) -> None:
    global _settings
    _settings = dict(s or {})          # swapped in one step: a reader never sees a half-empty dict


def feed(kind: str, year: int = 0) -> Feed:
    with _lock:
        f = _feeds.get((kind, year))
        if f is None:
            f = _feeds[(kind, year)] = Feed({"house": "House", "senate": "Senate", "executive": "Executive"}[kind])
        return f


def _stale(f: Feed, year: int) -> bool:
    if f.state in ("idle", "off"):
        return True
    limit = FRESH if year in (0, dt.date.today().year) else OLD_YEAR_FRESH
    if f.state == "error" and "refuses connections" in (f.error or ""):
        return f.age() > 6 * 3600                  # a network block does not lift in minutes: do not keep knocking
    return f.state in ("ready", "error") and f.age() > (limit if f.state == "ready" else 300)


def ensure(year: int) -> list[Feed]:
    """The Congress feeds for a year, started or refreshed when needed (never blocks)."""
    h = feed("house", year)
    if _stale(h, year):
        h.start(lambda f: house.stream(year, f))
    out = [h]
    s = feed("senate", year)
    if senate.accepted(_settings):
        if _stale(s, year):
            cfg = dict(_settings)
            s.start(lambda f: senate.stream(year, cfg, f))
        out.append(s)
    else:
        s.off()
    return out


def ensure_exec() -> Feed:
    e = feed("executive")
    if _stale(e, 0):
        e.start(lambda f: oge.stream(f))
    return e


def house_year(year: int, wait: bool = False) -> None:
    """Start reading a year; with wait=True (the CLI) return when it is complete."""
    feeds = ensure(year)
    if wait:
        for f in feeds:
            f.wait()


def exec_data(wait: bool = False) -> None:
    f = ensure_exec()
    if wait:
        f.wait()


_uk = {"busy": False, "failed_at": 0.0}


def warm_uk() -> bool:
    """Start reading the UK register once (not once per page refresh); after a failure wait 5 minutes.
    Returns True while a read is running."""
    with _lock:
        if uk.cached() is not None:
            return False
        if _uk["busy"]:
            return True
        if time.time() - _uk["failed_at"] < 300:
            return False
        _uk["busy"] = True

    def job():
        ok = _safe(uk.shareholdings) is not None
        with _lock:
            _uk["busy"] = False
            _uk["failed_at"] = 0.0 if ok else time.time()
    threading.Thread(target=job, daemon=True).start()
    return True


def _progress(feeds: list[Feed]) -> tuple[list[dict], bool]:
    st = [f.status() for f in feeds]
    return st, any(x["state"] == "loading" for x in st)


def status(year: int) -> dict:
    st, partial = _progress(ensure(year) + [ensure_exec()])
    return {"year": year, "partial": partial, "progress": st, "senate_enabled": senate.accepted(_settings)}


def _safe(fn):
    try:
        return fn()
    except Exception:
        return None


def _who(t: dict) -> str:
    """One key per member: filings spell names differently ("John McGuire", "John J Mr McGuire III")."""
    if t.get("chamber") == "senate":                   # no district to tell two senators with one surname apart
        return f"senate|{' '.join(t['name'].lower().split())}"
    return f"{t.get('district') or ''}|{(t.get('last') or t['name'].split()[-1]).lower()}"


def _reported(t: dict) -> str:
    """The day the report was filed and became public. (A House report's own "notification date" is when
    the member was told of the trade, which can be months before they report it.)"""
    return t.get("filed") or t["notified"]


def _late(t: dict) -> Optional[int]:
    try:
        if t.get("date_suspect") or t.get("chamber") == "executive":   # OGE's date is when it posted the report, not when it was filed
            return None
        d = (dt.date.fromisoformat(_reported(t)) - dt.date.fromisoformat(t["date"])).days
        return d if d > LATE_DAYS else None
    except Exception:
        return None


def _row(t: dict) -> dict:
    return {**{k: t.get(k) for k in ("name", "district", "asset", "ticker", "type", "tx", "date", "owner",
                                    "amount", "amount_min", "amount_max", "source", "date_suspect", "chamber")},
            "notified": _reported(t), "late_days": _late(t), "late_notice": t.get("notified_late")}


def _dedupe(rows: list[dict]) -> tuple[list[dict], int]:
    """An amended report lists its trades again. When the same trade (person, asset, side, date, amount, owner)
    appears in more than one report, keep the copies from the newest report only."""
    key = lambda t: (_who(t), t.get("ticker") or t["asset"], t["tx"], t["date"], t.get("amount"), t.get("owner"))      # noqa: E731
    newest: dict[tuple, tuple[str, str]] = {}
    for t in rows:
        k, doc = key(t), (t.get("filed") or t.get("notified") or "", str(t.get("doc_id") or t.get("source")))
        if k not in newest or doc > newest[k]:
            newest[k] = doc
    out = [t for t in rows if (t.get("filed") or t.get("notified") or "", str(t.get("doc_id") or t.get("source"))) == newest[key(t)]]
    return out, len(rows) - len(out)


def _congress(year: int) -> tuple[list[dict], dict, list[dict], bool, int]:
    """(trades so far, merged info, progress, partial, duplicates removed) for House + Senate of a year."""
    feeds = ensure(year)
    rows: list[dict] = []
    info: dict[str, Any] = {"filings": 0, "scanned_paper": [], "failed": [], "newest": None}
    for f in feeds:
        r, i = f.snapshot()
        rows += r
        info["filings"] += i.get("filings") or 0
        info["scanned_paper"] += list(i.get("scanned_paper") or [])
        info["failed"] += list(i.get("failed") or [])
        info["newest"] = max(filter(None, [info["newest"], i.get("newest")]), default=None)
    rows, dup = _dedupe(rows)
    st, partial = _progress(feeds)
    info["read"] = sum(x["done"] for x in st) - len(info["failed"])
    return rows, info, st, partial, dup


def _signals(tr: list[dict], year: int) -> dict:
    """What stands out: stocks several members bought or sold lately, and the largest trades."""
    today = min(dt.date.today(), dt.date(year, 12, 31))           # a past year: its last 90 days
    since = (today - dt.timedelta(days=90)).isoformat()
    recent = [t for t in tr if t.get("ticker") and t["type"] in STOCKLIKE and not t.get("date_suspect") and since <= t["date"] <= today.isoformat()]
    by: dict[str, dict] = {}
    for t in recent:
        s = by.setdefault(t["ticker"], {"ticker": t["ticker"], "name": t["asset"].split(" (")[0][:50], "buyers": {}, "sellers": {}, "last": ""})
        side = "buyers" if t["tx"] == "buy" else "sellers" if t["tx"].startswith("sell") else None
        if side:
            s[side][_who(t)] = t["name"]
        s["last"] = max(s["last"], t["date"])

    def pack(side: str) -> list[dict]:
        rows = [{"ticker": s["ticker"], "name": s["name"], "people": len(s[side]), "names": sorted(s[side].values())[:6],
                 "other_side": len(s["sellers" if side == "buyers" else "buyers"]), "last": s["last"]}
                for s in by.values() if len(s[side]) >= 2]
        rows.sort(key=lambda r: r["last"], reverse=True)
        return sorted(rows, key=lambda r: -r["people"])[:10]
    big = sorted((t for t in tr if t["type"] in STOCKLIKE and (t.get("amount_min") or 0) >= 250_001 and not t.get("date_suspect")),
                 key=lambda t: (t["amount_min"], t["date"]), reverse=True)[:12]
    return {"window_days": 90, "bought_by_several": pack("buyers"), "sold_by_several": pack("sellers"), "largest": [_row(t) for t in big]}


def overview(year: int) -> dict:
    """Dashboard: totals, most active members, most traded stocks, the newest reports, what stands out.
    While reports are still being read it returns what has arrived so far, with `partial` and `progress`."""
    tr, info, st, partial, dup = _congress(year)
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
        p["last"] = max(p["last"], t["date"] if not t.get("date_suspect") else "")
        if t.get("ticker"):
            p["tickers"][t["ticker"]] += 1
    members = sorted(({**p, "tickers": [k for k, _ in p["tickers"].most_common(5)]} for p in people.values()),
                     key=lambda p: -p["trades"])
    stocks: dict[str, dict] = {}
    for t in tr:
        if not t.get("ticker") or t["type"] not in STOCKLIKE:
            continue
        s = stocks.setdefault(t["ticker"], {"ticker": t["ticker"], "name": t["asset"].split(" (")[0][:60], "buys": 0, "sells": 0,
                                            "people": set(), "last": ""})
        if t["tx"] == "buy":
            s["buys"] += 1
        elif t["tx"].startswith("sell"):
            s["sells"] += 1
        s["people"].add(_who(t))
        s["last"] = max(s["last"], t["date"] if not t.get("date_suspect") else "")
    top = sorted(({**s, "people": len(s["people"])} for s in stocks.values()), key=lambda s: -(s["buys"] + s["sells"]))
    # Newest first by when the report became public (that is what "new" means here), then by trade date.
    latest = sorted(tr, key=lambda t: (_reported(t), t["date"] if not t.get("date_suspect") else ""), reverse=True)
    chambers = [x["source"] for x in st if x["state"] != "off"]
    src = "Clerk of the U.S. House of Representatives (Periodic Transaction Reports)"
    if "Senate" in chambers:
        src += " + U.S. Senate eFD (Periodic Transaction Reports)"
    sen = next((x for x in st if x["source"] == "Senate"), None)
    return {"year": year, "source": src, "chambers": chambers, "senate_enabled": senate.accepted(_settings),
            "senate_error": sen["error"] if sen else None, "partial": partial, "progress": st, "newest_report": info["newest"],
            "filings": info["filings"], "read": info["read"], "scanned_paper": info["scanned_paper"], "failed": info["failed"],
            "totals": {"trades": len(tr), "members": len(people), "buys": sum(1 for t in tr if t["tx"] == "buy"),
                       "sells": sum(1 for t in tr if t["tx"].startswith("sell")), "late": sum(1 for t in tr if _late(t)),
                       "amended_duplicates_removed": dup},
            "members": members, "stocks": top[:60], "latest": [_row(t) for t in latest[:300]], "signals": _signals(tr, year),
            "loaded_at": max((x["loaded_at"] or 0 for x in st), default=0) or None}


def _exec_rows() -> list[dict]:
    """Executive trades read so far (never starts a download)."""
    return feed("executive").snapshot()[0]


def person(name: str, year: int) -> dict:
    tr, info, st, partial, _ = _congress(year)
    q = name.lower().strip()
    rows = [t for t in tr if q in t["name"].lower()]
    rows += [t for t in _exec_rows() if q in t["name"].lower() and t["date"].startswith(str(year))]
    rows.sort(key=lambda t: min(t["date"], _reported(t)), reverse=True)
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
    return {"year": year, "query": name, "matches": names, "trades": [_row(t) for t in rows], "partial": partial, "progress": st,
            "by_stock": sorted(({"stock": k, **v} for k, v in by_stock.items()), key=lambda x: -x["min_total"]),
            "scanned_paper": [p for p in info["scanned_paper"] if q in p["name"].lower()]}


def ticker(symbol: str, years: list[int]) -> dict:
    """Every official who traded this stock in the given years (with what is still being read)."""
    s = symbol.upper().strip()
    rows, loading = [], []
    for year in years:
        tr, _, st, partial, _ = _congress(year)
        if partial:
            loading += [x for x in st if x["state"] == "loading"]
        rows += [t for t in tr if t.get("ticker") == s]
    rows += [t for t in _exec_rows() if t.get("ticker") == s and int(t["date"][:4]) in years]
    rows.sort(key=lambda t: min(t["date"], _reported(t)), reverse=True)
    who: dict[str, dict] = {}
    for t in rows:
        w = who.setdefault(_who(t), {"name": t["name"], "district": t["district"], "buys": 0, "sells": 0, "last": t["date"], "min_total": 0})
        if t["tx"] == "buy":
            w["buys"] += 1
        elif t["tx"].startswith("sell"):
            w["sells"] += 1
        w["min_total"] += t.get("amount_min") or 0
    return {"ticker": s, "years": years, "trades": [_row(t) for t in rows], "people": sorted(who.values(), key=lambda w: -w["min_total"]),
            "loading": loading or None, "partial": bool(loading)}


def marks(symbol: str, settings: Optional[dict] = None) -> dict:
    """Buys and sells to draw on a stock's price chart: officials (Congress and the executive branch, this
    year and last) and the company's own insiders (open-market buys and sells only). One mark per day,
    side and group, so a busy day is one dot with a count."""
    from . import insiders
    s = symbol.upper().strip()
    year = dt.date.today().year
    off = ticker(s, [year, year - 1])
    days: dict[tuple, dict] = {}

    def add(group: str, side: str, date: str, who: str, lo: float, hi: Optional[float], reported: Optional[str], src: Optional[str]) -> None:
        m = days.setdefault((group, side, date), {"group": group, "side": side, "date": date, "n": 0, "who": [], "min": 0.0, "max": 0.0,
                                                   "open_ended": False, "reported": None, "source": src})
        m["n"] += 1
        if who not in m["who"]:
            m["who"].append(who)
        m["min"] += lo or 0
        m["max"] += hi if hi is not None else (lo or 0)
        m["open_ended"] = m["open_ended"] or (hi is None and group == "officials")
        if reported:
            m["reported"] = max(m["reported"] or "", reported)
    for t in off["trades"]:
        side = "buy" if t["tx"] == "buy" else "sell" if t["tx"].startswith("sell") else None
        if side and not t.get("date_suspect") and t["type"] in STOCKLIKE:
            add("officials", side, t["date"], t["name"], t.get("amount_min") or 0, t.get("amount_max"), t.get("notified"), t.get("source"))
    gaps = []
    try:
        ins = insiders.company(s, settings)
        for r in ins.get("insider_trades") or []:
            if r.get("kind") in ("buy", "sell") and r.get("date"):
                v = float(r.get("value") or 0)
                add("insiders", r["kind"], str(r["date"])[:10], r.get("name") or "?", v, v, None, r.get("source"))
        src = ins.get("insider_source")
    except Exception as e:
        src, gaps = None, [f"Company insiders did not load ({type(e).__name__})."]
    out = sorted(days.values(), key=lambda m: m["date"])
    for m in out:
        m["who"] = m["who"][:5]
    return {"ticker": s, "marks": out, "partial": off["partial"], "officials_years": [year - 1, year], "insider_source": src, "gaps": gaps}


# ---------------------------------------------------------------- executive branch (OGE 278-T)
def executive(who: Optional[str] = None) -> dict:
    """President, cabinet and senior officials: their trades, who traded most, reports that are scanned or on request."""
    f = ensure_exec()
    tr, d = f.snapshot()
    st, partial = _progress([f])
    q = (who or "").lower().strip()
    if q:
        tr = [t for t in tr if q in t["name"].lower()]
    tr = sorted(tr, key=lambda t: (_reported(t), t["date"]), reverse=True)
    people: dict[str, dict] = {}
    for t in tr:
        p = people.setdefault(t["name"], {"name": t["name"], "title": t["district"], "agency": t.get("agency"), "trades": 0,
                                          "buys": 0, "sells": 0, "min_total": 0, "last": ""})
        p["trades"] += 1
        p["buys"] += t["tx"] == "buy"
        p["sells"] += t["tx"].startswith("sell")
        p["min_total"] += t.get("amount_min") or 0
        p["last"] = max(p["last"], t["date"])
    match = (lambda r: q in r["name"].lower()) if q else (lambda r: True)
    return {"source": "U.S. Office of Government Ethics, OGE Form 278-T (periodic transaction reports)",
            "note": "Reports posted by OGE in the last ~13 months. Most officials' reports are released only on request (OGE Form 201): those are listed, not read.",
            "partial": partial, "progress": st, "newest_report": d.get("newest"),
            "filings": d.get("filings") or 0, "posted": d.get("posted") or 0,
            "totals": {"trades": len(tr), "people": len(people), "buys": sum(t["tx"] == "buy" for t in tr),
                       "sells": sum(t["tx"].startswith("sell") for t in tr), "late": sum(bool(t.get("notified_late")) for t in tr)},
            "people": sorted(people.values(), key=lambda p: -p["trades"]),
            "trades": [{**_row(t), "agency": t.get("agency"), "comment": t.get("comment")} for t in tr],
            "scanned": [x for x in list(d.get("scanned") or []) if match(x)], "partial_reports": [x for x in list(d.get("partial") or []) if match(x)],
            "on_request": [r for r in (d.get("on_request") or []) if match(r)][:60], "failed": list(d.get("failed") or [])}


# ---------------------------------------------------------------- European Parliament
def eu_members(query: Optional[str] = None) -> dict:
    if query:
        return eu.member(query)
    return {"source": "European Parliament open data", "members": eu.meps()}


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
    out["partial"] = out["officials"]["partial"]
    # UK MPs' holdings: from memory if read already; else start reading it and show it on the next refresh
    held = uk.cached()
    if held is None and warm_uk():
        out["uk_loading"] = True
    key = (name or s).split(",")[0].replace(" Inc.", "").replace(" Corporation", "").replace(" Inc", "").strip()
    out["uk"] = [h for h in (held or []) if key and key.lower() in (h.get("company") or "").lower()]
    return out
