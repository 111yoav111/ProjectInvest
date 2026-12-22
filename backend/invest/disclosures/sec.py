"""Company insiders straight from the SEC: Form 4 filings (officers, directors, 10% owners).

The SEC requires automated requests to say who is asking: a name and a contact email
in the User-Agent (https://www.sec.gov/os/accessing-edgar-data). They come from the
user's own Settings (Data sources); without them this module is not used and the app
falls back to Yahoo's list. At most 8 requests a second (the SEC allows 10).

Read live, kept in memory for this run only.
"""
from __future__ import annotations

import datetime as dt
import re
import threading
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Optional

# Form 4 transaction codes (SEC "General Instructions" 8): only P and S are open-market decisions.
CODES = {"P": "buy", "S": "sell", "A": "award", "M": "option exercise", "C": "conversion", "X": "option exercise",
         "F": "tax withholding", "G": "gift", "D": "returned to company", "J": "other", "W": "inheritance",
         "I": "discretionary", "K": "swap", "L": "small acquisition", "V": "voluntary report", "Z": "trust"}
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")

_lock = threading.Lock()
_cache: dict[str, tuple[float, Any]] = {}
_f4: dict[str, list[dict]] = {}          # parsed Form 4s by accession number (filings never change), this run only
_gate = threading.Lock()                 # the request clock only: never held while waiting or while a cache is read
_slot = [0.0]                            # monotonic time of the last request slot taken
GAP = 0.125                              # 8 requests a second at most (the SEC allows 10)
_client: list = []                       # one kept-alive connection pool: no new TLS handshake per filing
TTL = 3600
CACHE_MAX = 300                  # answers kept in memory (filing texts can be MBs each)


class NeedsContact(RuntimeError):
    """The SEC requires a contact name and email: set them in Settings > Data sources."""


def user_agent(settings: dict) -> str:
    src = (settings or {}).get("sources") or {}
    name, email = (src.get("sec_contact_name") or "").strip(), (src.get("sec_contact_email") or "").strip()
    if not name or not EMAIL.match(email):
        raise NeedsContact("Add a contact name and email in Settings > Data sources (the SEC requires it for automated requests).")
    return f"{name} {email}"


def _get(url: str, ua: str, kind: str = "json") -> Any:
    import httpx
    with _gate:                                    # take the next slot, 1/8 s after the one before
        now = time.monotonic()
        slot = _slot[0] = max(now, _slot[0] + GAP)
    if slot > now:
        time.sleep(slot - now)                     # wait outside every lock: cached filings stay instant meanwhile
    with _lock:
        if not _client:
            _client.append(httpx.Client(timeout=30, follow_redirects=True, limits=httpx.Limits(max_connections=8)))
        client = _client[0]
    r = client.get(url, headers={"User-Agent": ua, "Accept-Encoding": "gzip, deflate"})
    if r.status_code == 403:
        raise NeedsContact("The SEC refused the request (403): check the contact name and email in Settings > Data sources.")
    r.raise_for_status()
    return r.json() if kind == "json" else r.text


def _cached(key: str, fn):
    with _lock:
        hit = _cache.get(key)
    if hit and time.time() - hit[0] < TTL:
        return hit[1]
    v = fn()
    with _lock:
        now = time.time()
        _cache[key] = (now, v)
        if len(_cache) > CACHE_MAX:              # a long-running server: expired answers out, then the oldest
            for k in [k for k, (at, _) in _cache.items() if now - at >= TTL]:
                del _cache[k]
            for k in sorted(_cache, key=lambda k: _cache[k][0])[:max(0, len(_cache) - CACHE_MAX)]:
                del _cache[k]
    return v


def cik(ticker: str, ua: str) -> Optional[int]:
    table = _cached("tickers", lambda: _get("https://www.sec.gov/files/company_tickers.json", ua))
    t = ticker.upper().replace(".", "-")
    for row in table.values():
        if str(row.get("ticker", "")).upper() == t:
            return int(row["cik_str"])
    return None


def _text(el: Optional[ET.Element], path: str) -> Optional[str]:
    if el is None:
        return None
    x = el.find(path)
    if x is None:
        return None
    v = x.find("value")
    s = (v.text if v is not None else x.text) or ""
    return s.strip() or None


def _num(s: Optional[str]) -> Optional[float]:
    try:
        return float(s) if s not in (None, "") else None
    except ValueError:
        return None


def form4_owners(root: ET.Element) -> list[dict]:
    """Every reporting owner of a Form 4 (joint filings list several) with their roles, as filed."""
    owners = []
    for o in root.findall("reportingOwner"):
        rel = o.find("reportingOwnerRelationship")
        roles = []
        if _text(rel, "isDirector") in ("1", "true"):
            roles.append("Director")
        if _text(rel, "isOfficer") in ("1", "true"):
            roles.append(_text(rel, "officerTitle") or "Officer")
        if _text(rel, "isTenPercentOwner") in ("1", "true"):
            roles.append("10% owner")
        if _text(rel, "isOther") in ("1", "true"):
            roles.append(_text(rel, "otherText") or "Other")
        owners.append({"name": _text(o, "reportingOwnerId/rptOwnerName") or "?", "role": ", ".join(roles) or None})
    return owners


def parse_form4(xml: str, source: str = "") -> list[dict]:
    """One Form 4 (ownershipDocument XML) -> its non-derivative transactions (shares, not options)."""
    root = ET.fromstring(xml)
    owners = form4_owners(root)
    box = root.find("aff10b5One")                            # filings since 2023 tick this box for planned trades
    if box is not None:
        plan = _text(root, "aff10b5One") in ("1", "true")
    else:                                                    # older filings only say it in a footnote
        foot = " ".join((f.text or "") for f in root.iter("footnote")).lower()
        plan = "10b5-1" in foot and not re.search(r"\bnot\b[^.]{0,60}10b5-1", foot)
    rows = []
    for tx in root.findall("nonDerivativeTable/nonDerivativeTransaction"):
        code = _text(tx, "transactionCoding/transactionCode") or ""
        shares = _num(_text(tx, "transactionAmounts/transactionShares"))
        price = _num(_text(tx, "transactionAmounts/transactionPricePerShare"))
        for o in owners[:1]:                    # joint filings list the same trade once per owner: count it once
            rows.append({"date": _text(tx, "transactionDate") or "", "name": o["name"].title(), "role": o["role"],
                         "code": code, "kind": CODES.get(code, "other"),
                         "acquired": _text(tx, "transactionAmounts/transactionAcquiredDisposedCode") == "A",
                         "shares": shares, "price": price, "value": shares * price if shares and price else None,
                         "owned_after": _num(_text(tx, "postTransactionAmounts/sharesOwnedFollowingTransaction")),
                         "direct": _text(tx, "ownershipNature/directOrIndirectOwnership") != "I",
                         "security": _text(tx, "securityTitle"), "planned_10b5_1": plan, "source": source,
                         "text": None})
    return rows


def _form4_rows(c: int, acc: str, doc: str, ua: str) -> Optional[list[dict]]:
    """One filed Form 4's rows (read once per run: a filed Form 4 never changes); None when it cannot be read (then it
    is asked again next time, and the caller counts it: never shown as "no trades")."""
    raw = doc.split("/")[-1]                    # "xslF345X06/form4.xml" is the styled copy; the raw XML has the same name
    url = f"https://www.sec.gov/Archives/edgar/data/{c}/{acc.replace('-', '')}/{raw}"
    with _lock:
        hit = _f4.get(acc)
    if hit is not None:
        return hit
    try:
        rows = parse_form4(_get(url, ua, "text"), f"https://www.sec.gov/Archives/edgar/data/{c}/{acc.replace('-', '')}/{acc}-index.htm")
    except NeedsContact:
        raise
    except Exception:
        return None
    with _lock:
        _f4[acc] = rows
        if len(_f4) > 20000:                    # bounded: drop the oldest-read half
            for k in list(_f4)[:10000]:
                _f4.pop(k, None)
    return rows


def insider_trades(ticker: str, settings: dict, limit: int = 80) -> dict:
    """The latest `limit` Form 4 filings for this company, read in parallel (politely)."""
    ua = user_agent(settings)
    c = cik(ticker, ua)
    if c is None:
        raise KeyError(f"{ticker} has no SEC filer (not a US-listed company?)")
    sub = _cached(f"sub:{c}", lambda: _get(f"https://data.sec.gov/submissions/CIK{c:010d}.json", ua))
    r = sub["filings"]["recent"]
    docs = [(r["accessionNumber"][i], r["primaryDocument"][i], r["filingDate"][i]) for i in range(len(r["form"]))
            if r["form"][i] == "4"]
    year_ago = (dt.date.today() - dt.timedelta(days=365)).isoformat()
    cut = docs[limit - 1][2] if len(docs) > limit and docs[limit][2] >= year_ago else None   # the year has more than we read
    docs = docs[:limit]

    def one(d):
        return _form4_rows(c, d[0], d[1], ua)
    with ThreadPoolExecutor(6) as ex:
        got = list(ex.map(one, docs))
    rows = [row for rs in got if rs for row in rs]
    rows.sort(key=lambda x: x["date"], reverse=True)
    return {"cik": c, "name": sub.get("name"), "filings": len(docs), "failed": sum(rs is None for rs in got), "rows": rows, "cut": cut,
            "source": f"https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={c}&type=4&owner=include&count=40"}


def recent_filings(ticker: str, settings: dict, since: str, max_form4: int = 8) -> dict:
    """The portfolio page's Filings card: this company's 8-Ks filed since `since` (items as filed) and the open-market
    buys in its Form 4s filed since then (the newest `max_form4`, so one holding costs at most a few requests)."""
    ua = user_agent(settings)
    c = cik(ticker, ua)
    if c is None:
        return {"ticker": ticker, "filings": [], "buys": [], "unmatched": "not in the SEC's company list"}
    sub = _cached(f"sub:{c}", lambda: _get(f"https://data.sec.gov/submissions/CIK{c:010d}.json", ua))
    return recent_from(ticker, c, sub["filings"]["recent"], since, lambda acc, doc: _form4_rows(c, acc, doc, ua), max_form4)


def recent_from(ticker: str, c: int, r: dict, since: str, read4, max_form4: int = 8) -> dict:
    """recent_filings on an already-read submissions list (`read4(acc, doc)` reads one Form 4; None: it could not be
    read, counted in `failed`)."""
    n = len(r.get("form") or [])
    at = lambda k, i: (r.get(k) or [""] * n)[i] or ""                                         # noqa: E731
    url = lambda i: f"https://www.sec.gov/Archives/edgar/data/{c}/{at('accessionNumber', i).replace('-', '')}/{at('primaryDocument', i)}"  # noqa: E731
    filings = [{"form": at("form", i), "date": at("filingDate", i), "items": [x.strip() for x in at("items", i).split(",") if x.strip()],
                "url": url(i)} for i in range(n) if at("form", i).startswith("8-K") and at("filingDate", i) >= since]
    docs = [(at("accessionNumber", i), at("primaryDocument", i)) for i in range(n)
            if at("form", i) == "4" and at("filingDate", i) >= since][:max_form4]
    with ThreadPoolExecutor(4) as ex:
        got = list(ex.map(lambda d: read4(*d), docs))
    rows = [x for rs in got if rs for x in rs]
    buys = sorted((x for x in rows if x.get("code") == "P" and x.get("acquired") and x.get("date", "") >= since),
                  key=lambda x: x["date"], reverse=True)
    return {"ticker": ticker, "filings": filings, "buys": buys, "failed": sum(rs is None for rs in got)}
