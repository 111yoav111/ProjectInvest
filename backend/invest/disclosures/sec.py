"""Company insiders straight from the SEC: Form 4 filings (officers, directors, 10% owners).

The SEC requires automated requests to say who is asking: a name and a contact email
in the User-Agent (https://www.sec.gov/os/accessing-edgar-data). They come from the
user's own Settings (Data sources); without them this module is not used and the app
falls back to Yahoo's list. At most 8 requests a second (the SEC allows 10).

Read live, kept in memory for this run only.
"""
from __future__ import annotations

import json
import re
import threading
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Optional

# Form 4 transaction codes (SEC "General Instructions" 8): only P and S are open-market decisions.
CODES = {"P": "buy", "S": "sell", "A": "award", "M": "option exercise", "C": "conversion", "X": "option exercise",
         "F": "tax withholding", "G": "gift", "D": "returned to company", "J": "other", "W": "inheritance",
         "I": "discretionary", "K": "swap", "L": "small acquisition", "V": "voluntary report", "Z": "trust"}
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")

_lock = threading.Lock()
_cache: dict[str, tuple[float, Any]] = {}
_f4: dict[str, list[dict]] = {}          # parsed Form 4s by accession number (filings never change), this run only
_last = [0.0]
TTL = 3600


class NeedsContact(RuntimeError):
    """The SEC requires a contact name and email: set them in Settings > Data sources."""


# The project's own contact (shared with the phone app): used when the user has not set one. Only a real mailbox the
# project owns goes there, never a made-up or personal address; while its email is empty, the user's is needed.
PROJECT_CONTACT_FILE = Path(__file__).resolve().parents[3] / "web" / "src" / "secContact.json"


def project_contact(path: Path = PROJECT_CONTACT_FILE) -> tuple[str, str] | None:
    try:
        c = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    name, email = str(c.get("name") or "").strip(), str(c.get("email") or "").strip()
    return (name, email) if name and EMAIL.match(email) else None


def user_agent(settings: dict, project: tuple[str, str] | None | bool = True) -> str:
    """The SEC's required contact: the user's own from Settings, else the project's (secContact.json)."""
    src = (settings or {}).get("sources") or {}
    name, email = (src.get("sec_contact_name") or "").strip(), (src.get("sec_contact_email") or "").strip()
    if name and EMAIL.match(email):
        return f"{name} {email}"
    fallback = project_contact() if project is True else (project or None)
    if fallback:
        return f"{fallback[0]} {fallback[1]}"
    raise NeedsContact("Add a contact name and email in Settings > Data sources (the SEC requires it for automated requests).")


def _get(url: str, ua: str, kind: str = "json") -> Any:
    import httpx
    with _lock:                                    # stay under the SEC's 10 requests per second
        wait = 0.125 - (time.time() - _last[0])
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.time()
    r = httpx.get(url, headers={"User-Agent": ua, "Accept-Encoding": "gzip, deflate"}, timeout=30, follow_redirects=True)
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
        _cache[key] = (time.time(), v)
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


def parse_form4(xml: str, source: str = "") -> list[dict]:
    """One Form 4 (ownershipDocument XML) -> its non-derivative transactions (shares, not options)."""
    root = ET.fromstring(xml)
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


def insider_trades(ticker: str, settings: dict, limit: int = 80) -> dict:
    """The latest `limit` Form 4 filings for this company, read in parallel (politely)."""
    ua = user_agent(settings)
    c = cik(ticker, ua)
    if c is None:
        raise KeyError(f"{ticker} has no SEC filer (not a US-listed company?)")
    sub = _cached(f"sub:{c}", lambda: _get(f"https://data.sec.gov/submissions/CIK{c:010d}.json", ua))
    r = sub["filings"]["recent"]
    docs = [(r["accessionNumber"][i], r["primaryDocument"][i], r["filingDate"][i]) for i in range(len(r["form"]))
            if r["form"][i] == "4"][:limit]

    def one(d):
        acc, doc, _ = d
        raw = doc.split("/")[-1]                # "xslF345X06/form4.xml" is the styled copy; the raw XML has the same name
        url = f"https://www.sec.gov/Archives/edgar/data/{c}/{acc.replace('-', '')}/{raw}"
        with _lock:                             # a filed Form 4 never changes: read each one once per run
            hit = _f4.get(acc)
        if hit is not None:
            return hit
        try:
            rows = parse_form4(_get(url, ua, "text"), f"https://www.sec.gov/Archives/edgar/data/{c}/{acc.replace('-', '')}/{acc}-index.htm")
            with _lock:
                _f4[acc] = rows
                if len(_f4) > 20000:              # bounded: drop the oldest-read half
                    for k in list(_f4)[:10000]:
                        _f4.pop(k, None)
            return rows
        except NeedsContact:
            raise
        except Exception:
            return []
    with ThreadPoolExecutor(6) as ex:
        rows = [row for rs in ex.map(one, docs) for row in rs]
    rows.sort(key=lambda x: x["date"], reverse=True)
    return {"cik": c, "name": sub.get("name"), "filings": len(docs), "rows": rows,
            "source": f"https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={c}&type=4&owner=include&count=40"}
