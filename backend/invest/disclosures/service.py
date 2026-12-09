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

from . import ai_read, eu, house, oge, opendata, senate, uk
from .feed import Feed

LATE_DAYS = 45                 # the STOCK Act deadline for reporting a trade
FRESH = 15 * 60                # re-check the current year's list of reports this often
OLD_YEAR_FRESH = 24 * 3600     # past years rarely change (amendments only)
STOCKLIKE = ("stock", "option", "ETF")
_lock = threading.Lock()
_feeds: dict[tuple[str, int], Feed] = {}
_settings: dict = {}            # the user's Data sources choices (Senate terms), set by the app
# Merged and de-duplicated trades, rebuilt only when a source changed (a feed's rows, the open dataset, a report
# the AI read). Per stock, the trades are then a dictionary lookup instead of a pass over every trade of the year.
_memo: dict[Any, tuple[tuple, Any]] = {}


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


_warm = {"at": 0.0, "busy": False}
WARM_EVERY = 3600


def warm_due() -> bool:
    """Whether a warm-up would start now (a cheap check: callers ask it before looking up the tickers)."""
    with _lock:
        return not _warm["busy"] and time.time() - _warm["at"] >= WARM_EVERY


def warm(tickers: list[str], settings: Optional[dict]) -> bool:
    """Reads the company insiders of these stocks (the user's holdings and watchlist) in the background, one at a
    time, so their stock pages open with the box filled. At most once an hour; returns True if it started."""
    from . import insiders
    with _lock:
        if _warm["busy"] or time.time() - _warm["at"] < WARM_EVERY or not tickers:
            return False
        _warm.update(busy=True, at=time.time())

    def job():
        try:
            for t in dict.fromkeys(x.upper() for x in tickers):     # in order, once each
                _safe(lambda: insiders.company(t, settings))
        finally:
            with _lock:
                _warm["busy"] = False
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
                                    "amount", "amount_min", "amount_max", "source", "date_suspect", "chamber", "via")},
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


def _merged(year: int, feeds: list[Feed]) -> tuple[list[dict], dict, int, dict[str, list[dict]]]:
    """(trades, info, duplicates removed, trades by ticker) for House + Senate of a year: cached until a source changes."""
    key = (tuple(f.key() for f in feeds), opendata.version(), ai_read.version())
    hit = _memo.get(("congress", year))
    if hit and hit[0] == key:
        return hit[1]
    rows: list[dict] = []
    info: dict[str, Any] = {"filings": 0, "scanned_paper": [], "failed": [], "newest": None}
    for f in feeds:
        r, i = f.snapshot()
        rows += r
        info["filings"] += i.get("filings") or 0
        info["scanned_paper"] += list(i.get("scanned_paper") or [])
        info["failed"] += list(i.get("failed") or [])
        info["newest"] = max(filter(None, [info["newest"], i.get("newest")]), default=None)
    # Reports the app cannot read itself: scanned paper House reports (from the open dataset, or read by the AI
    # on request) and, when the Senate site gives nothing here, the Senate's reports from the open dataset.
    sen = next((f for f in feeds if f.name == "Senate"), None)
    own_senate = bool(sen and sen.snapshot()[0])
    ai = ai_read.all_rows()
    extra = [t for t in opendata.rows() if t["filed"][:4] == str(year) and
             ((t["chamber"] == "house" and opendata.is_paper(t["source"]) and t["source"] not in ai) or
              (t["chamber"] == "senate" and not own_senate))]
    extra += [t for u, rs in ai.items() for t in rs if t["chamber"] == "house" and t["filed"][:4] == str(year)]
    filled = {t["source"] for t in extra if t["chamber"] == "house"}
    info["scanned_filled"] = sum(1 for p in info["scanned_paper"] if p["source"] in filled)
    info["scanned_paper"] = [{**p, "filled": p["source"] in filled, "ai": ai_read.state(p["source"])} for p in info["scanned_paper"]]
    info["senate_via_dataset"] = not own_senate and any(t["chamber"] == "senate" for t in extra)
    rows, dup = _dedupe(rows + extra)
    by: dict[str, list[dict]] = defaultdict(list)
    for t in rows:
        if t.get("ticker"):
            by[t["ticker"]].append(t)
    out = (rows, info, dup, dict(by))
    _memo[("congress", year)] = (key, out)
    return out


def _congress(year: int) -> tuple[list[dict], dict, list[dict], bool, int]:
    """(trades so far, merged info, progress, partial, duplicates removed) for House + Senate of a year."""
    feeds = ensure(year)
    rows, info, dup, _ = _merged(year, feeds)
    info = {**info}
    st, partial = _progress(feeds)
    st.append(opendata.status())
    info["read"] = sum(x["done"] for x in st[:-1]) - len(info["failed"])
    return list(rows), info, st, partial, dup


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
    chambers = [x["source"] for x in st if x["state"] != "off" and x["source"] in ("House", "Senate")]
    if info.get("senate_via_dataset") and "Senate" not in chambers:
        chambers.append("Senate")
    src = "Clerk of the U.S. House of Representatives (Periodic Transaction Reports)"
    if "Senate" in chambers:
        src += " + U.S. Senate eFD (Periodic Transaction Reports)"
    if info.get("senate_via_dataset") or info.get("scanned_filled"):
        src += "; scanned and Senate reports via kadoa's open dataset"
    sen = next((x for x in st if x["source"] == "Senate"), None)
    return {"year": year, "source": src, "chambers": chambers, "senate_enabled": senate.accepted(_settings),
            "senate_error": sen["error"] if sen else None, "partial": partial, "progress": st, "newest_report": info["newest"],
            "filings": info["filings"], "read": info["read"], "scanned_paper": info["scanned_paper"], "failed": info["failed"],
            "scanned_filled": info.get("scanned_filled", 0), "senate_via_dataset": info.get("senate_via_dataset", False),
            "ai_available": bool(ai_read.claude_bin()), "ai_reading": any(j["state"] == "reading" for j in ai_read.states().values()),
            "totals": {"trades": len(tr), "members": len(people), "buys": sum(1 for t in tr if t["tx"] == "buy"),
                       "sells": sum(1 for t in tr if t["tx"].startswith("sell")), "late": sum(1 for t in tr if _late(t)),
                       "amended_duplicates_removed": dup},
            "members": members, "stocks": top[:60], "latest": [_row(t) for t in latest[:300]], "signals": _signals(tr, year),
            "loaded_at": max((x["loaded_at"] or 0 for x in st), default=0) or None}


def _exec_extra(own: list[dict], info: dict) -> list[dict]:
    """Executive rows the app cannot read itself (scanned 278-Ts, the President's): from the open dataset, or
    read by the AI on request. Only reports this app did not read from their text."""
    read = {t["source"] for t in own}
    scanned = {x["source"] for x in info.get("scanned") or []}
    ai = ai_read.all_rows()
    out = [t for t in opendata.rows() if t["chamber"] == "executive" and t["source"] not in read and t["source"] not in ai
           and (t["source"] in scanned or t["filed"] >= (dt.date.today() - dt.timedelta(days=400)).isoformat())]
    out += [t for rs in ai.values() for t in rs if t["chamber"] == "executive"]
    return out


def _exec_rows() -> list[dict]:
    """Executive trades read so far, with the scanned reports filled in (never starts a download)."""
    return list(_exec_indexed()[0])


def _exec_indexed() -> tuple[list[dict], dict[str, list[dict]]]:
    """Executive trades and the same by ticker: cached until a source changes."""
    f = feed("executive")
    key = (f.key(), opendata.version(), ai_read.version(), dt.date.today())     # the 400-day window moves daily
    hit = _memo.get("executive")
    if hit and hit[0] == key:
        return hit[1]
    rows, info = f.snapshot()
    rows = rows + _exec_extra(rows, info)
    by: dict[str, list[dict]] = defaultdict(list)
    for t in rows:
        if t.get("ticker"):
            by[t["ticker"]].append(t)
    out = (rows, dict(by))
    _memo["executive"] = (key, out)
    return out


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
        feeds = ensure(year)
        rows += _merged(year, feeds)[3].get(s, [])
        st, partial = _progress(feeds)
        if partial:
            loading += [x for x in st if x["state"] == "loading"]
    od = opendata.status()
    if od["state"] == "loading":
        loading.append(od)
    rows += [t for t in _exec_indexed()[1].get(s, []) if int(t["date"][:4]) in years]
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


_SENIOR = ("chief executive", "ceo", "chief financial", "cfo", "president", "chair", "chief operating", "coo", "founder")


def stock_summary(symbol: str, settings: Optional[dict] = None) -> dict:
    """The short version for the stock page: what company insiders and officials did with this stock lately,
    and the few trades that matter most. Facts only: counts, people, amounts, dates."""
    from . import insiders
    s = symbol.upper().strip()
    today = dt.date.today()
    year = today.year
    d90, d365 = (today - dt.timedelta(days=90)).isoformat(), (today - dt.timedelta(days=365)).isoformat()
    off = ticker(s, [year, year - 1])
    gaps: list[str] = []
    try:
        ins = insiders.company(s, settings)
    except Exception as e:
        ins, gaps = {}, [f"Company insiders did not load ({type(e).__name__})."]
    ins_rows = [r for r in ins.get("insider_trades") or [] if r.get("kind") in ("buy", "sell") and r.get("date")]
    off_rows = [t for t in off["trades"] if t["type"] in STOCKLIKE and not t.get("date_suspect")
                and (t["tx"] == "buy" or t["tx"].startswith("sell"))]

    def window(rows: list[dict], since: str, side_of, who_of, amount_of) -> dict:
        w = {"buys": 0, "sells": 0, "buyers": set(), "sellers": set(), "buy_amount": 0.0, "sell_amount": 0.0}
        for r in rows:
            if str(r["date"])[:10] < since:
                continue
            k = side_of(r)
            w["buys" if k == "buy" else "sells"] += 1
            w["buyers" if k == "buy" else "sellers"].add(who_of(r))
            w["buy_amount" if k == "buy" else "sell_amount"] += amount_of(r) or 0
        return {**w, "buyers": len(w["buyers"]), "sellers": len(w["sellers"])}
    i_side, i_who, i_amt = (lambda r: r["kind"]), (lambda r: r.get("name")), (lambda r: float(r.get("value") or 0))
    o_side, o_amt = (lambda t: "buy" if t["tx"] == "buy" else "sell"), (lambda t: t.get("amount_min") or 0)

    def line(w: dict, who: str, days: int) -> str:
        n = lambda k: f"{k} {who if k != 1 else who[:-1]}"      # noqa: E731   ("1 insider", "3 insiders")
        if not w["buys"] and not w["sells"]:
            return f"No {who} bought or sold in the last {days} days."
        if w["buys"] and not w["sells"]:
            return f"{n(w['buyers'])} bought, none sold, in the last {days} days."
        if w["sells"] and not w["buys"]:
            return f"{n(w['sellers'])} sold, none bought, in the last {days} days."
        return f"{n(w['buyers'])} bought and {w['sellers']} sold in the last {days} days."
    i90, i365 = window(ins_rows, d90, i_side, i_who, i_amt), window(ins_rows, d365, i_side, i_who, i_amt)
    o90, o365 = window(off_rows, d90, o_side, _who, o_amt), window(off_rows, d365, o_side, _who, o_amt)

    # Who to read first: one line per person and side (three sales by one director are one story).
    # An insider's open-market BUY is the rarest and most telling (they sell for many reasons, and planned
    # sales say least); bigger, more recent and more senior rank higher. Both groups always get a place.
    people: dict[tuple, dict] = {}

    def note(group: str, who: str, role: Optional[str], side: str, date: str, lo: float, hi: Optional[float], **extra) -> None:
        n = people.setdefault((group, who, side), {"group": group, "who": who, "role": role, "side": side, "n": 0, "first": date,
                                                   "date": date, "amount": 0.0, "amount_max": 0.0, "open_ended": False, "planned": True,
                                                   "owner": None, "reported": None, "late_days": None, "source": None})
        n["n"] += 1
        n["first"], n["date"] = min(n["first"], date), max(n["date"], date)
        n["amount"] += lo or 0
        n["amount_max"] += hi if hi is not None else (lo or 0)
        n["open_ended"] = n["open_ended"] or (hi is None and group == "official")
        n["planned"] = n["planned"] and bool(extra.get("planned"))
        if date == n["date"]:
            n.update({k: v for k, v in extra.items() if k != "planned"})
    for r in ins_rows:
        if str(r["date"])[:10] >= d365:
            v = float(r.get("value") or 0)
            note("insider", r.get("name") or "?", r.get("role") or None, r["kind"], str(r["date"])[:10], v, v,
                 planned=r.get("planned_10b5_1"), source=r.get("source"))
    for t in off_rows:
        if t["date"] >= d365:
            note("official", t["name"], t.get("district"), "buy" if t["tx"] == "buy" else "sell", t["date"], t.get("amount_min") or 0,
                 t.get("amount_max"), owner=t.get("owner") if t.get("owner") not in (None, "self") else None,
                 reported=t.get("notified"), late_days=t.get("late_days"), source=t.get("source"))

    def score(n: dict) -> float:
        x = 2.0 if n["date"] >= d90 else 1.0
        if n["group"] == "insider":
            x *= (3.0 if n["side"] == "buy" else 1.0) * (1.6 if any(k in (n["role"] or "").lower() for k in _SENIOR) else 1.0)
            x *= (0.4 if n["planned"] else 1.0) * (1 + min(n["amount"], 5e7) / 1e6 * 0.15)
        else:
            x *= (1.5 if n["side"] == "buy" else 1.0) * (1 + min(n["amount"], 5e6) / 1e5 * 0.2)
            x *= 1.3 if (n["role"] or "") and not any(c.isdigit() for c in n["role"]) and n["role"] != "Senate" else 1.0   # executive branch
        return x
    top = []
    for g in ("insider", "official"):
        top += sorted((n for n in people.values() if n["group"] == g), key=lambda n: (-score(n), n["date"]))[:3]
    top.sort(key=lambda n: n["date"], reverse=True)
    for n in top:
        n["planned"] = bool(n["planned"]) and n["group"] == "insider"
    return {"ticker": s, "partial": off["partial"], "gaps": gaps + list(ins.get("gaps") or []),
            "insider_source": ins.get("insider_source"),
            "insiders": {"d90": i90, "d365": i365, "line": line(i90, "insiders", 90) if (i90["buys"] or i90["sells"]) else line(i365, "insiders", 365)},
            "officials": {"d90": o90, "d365": o365, "line": line(o90, "officials", 90) if (o90["buys"] or o90["sells"]) else line(o365, "officials", 365)},
            "notable": top,
            "how_to_read": "Insiders buying with their own money is the stronger sign; they sell for many reasons (taxes, "
                           "diversifying, planned sales). Officials report up to 45 days late and in ranges. None of this is advice."}


# ---------------------------------------------------------------- executive branch (OGE 278-T)
def executive(who: Optional[str] = None) -> dict:
    """President, cabinet and senior officials: their trades, who traded most, reports that are scanned or on request."""
    f = ensure_exec()
    tr, d = f.snapshot()
    extra = _exec_extra(tr, d)
    filled = {t["source"] for t in extra}
    tr = tr + extra
    st, partial = _progress([f])
    st.append(opendata.status())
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
            "scanned": [{**x, "filled": x["source"] in filled, "ai": ai_read.state(x["source"])} for x in list(d.get("scanned") or []) if match(x)],
            "scanned_filled": sum(1 for x in d.get("scanned") or [] if x["source"] in filled), "ai_available": bool(ai_read.claude_bin()), "ai_reading": any(j["state"] == "reading" for j in ai_read.states().values()), "partial_reports": [x for x in list(d.get("partial") or []) if match(x)],
            "on_request": [r for r in (d.get("on_request") or []) if match(r)][:60], "failed": list(d.get("failed") or [])}


def ai_read_report(url: str) -> dict:
    """Start the AI reading one scanned report the app linked (House paper or executive 278-T)."""
    meta = None
    for f in [feed("executive")] + [x for (k, _), x in list(_feeds.items()) if k == "house"]:
        _, info = f.snapshot()
        for s in list(info.get("scanned") or []) + list(info.get("scanned_paper") or []):
            if s.get("source") == url:
                meta = {"name": s["name"], "filed": s["filed"], "chamber": "executive" if f.name == "Executive" else "house",
                        "district": s.get("district") or (s.get("title") or "")[:60] or None, "agency": s.get("agency")}
    if meta is None:
        raise KeyError("That report is not one of the scanned reports listed here")
    return ai_read.start(url, meta)


# ---------------------------------------------------------------- European Parliament
def eu_members(query: Optional[str] = None) -> dict:
    if query:
        return eu.member(query)
    return {"source": "European Parliament open data", "members": eu.meps()}


def uk_holdings(company: Optional[str] = None, wait: bool = False) -> dict:
    """UK MPs' declared holdings. While the register is still being read (about 40 s the first time) it returns
    the pages that have arrived, with `partial`; `wait=True` (the advisor's tool) returns only the full list."""
    rows, partial, done, total = uk.cached(), False, 0, 0
    if rows is None and wait:
        rows = uk.shareholdings()
    elif rows is None:
        partial = warm_uk()
        rows, done, total = uk.so_far()
        if not partial and uk.cached() is not None:            # it finished between the two looks
            rows = uk.cached()
    if company:
        q = company.lower()
        rows = [r for r in rows if q in (r.get("company") or "").lower()]
    return {"source": "UK Parliament, Register of Members' Financial Interests (category 7, shareholdings)",
            "note": "The UK publishes holdings above GBP 70,000 or 15% of a company, not individual trades.",
            "holdings": rows, "partial": partial, "progress": {"done": done, "total": total},
            "error": None if partial or rows or uk.cached() is not None else "The UK register did not answer; it is tried again in a few minutes."}


DEFAULT_COMPANIES = ["AAPL", "MSFT", "NVDA", "MU", "GOOGL", "AMZN", "META", "AVGO", "TSLA", "AMD", "TSM", "ORCL", "NFLX", "PLTR", "INTC", "LMT"]


def company(symbol: str, year: int, settings: Optional[dict] = None, quick: bool = False) -> dict:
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
    if quick:
        # The officials' part is in memory already: answer with it at once. The page asks again for the
        # insiders and holders, which take a web request (many, with the SEC source).
        out: dict = {"ticker": s, "gaps": [], "insider_trades": [], "institutions": [], "funds": [], "ownership": None,
                     "sources": {}, "insiders_pending": True}
        name = None
    else:
        with ThreadPoolExecutor(3) as ex:             # the parts come from different places: fetch them side by side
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
