"""Lobbying: what a company reports spending to lobby Congress and the federal government, and on what.

Source: the Lobbying Disclosure Act database of the Senate Office of Public Records and the Clerk of the House,
REST API at lda.gov/api/v1 (public; without a key it allows 15 requests a minute, so every request goes through
one gate and answers are kept in memory). Terms (lda.gov/api/tos): cite the day the data was retrieved, and say
that the Senate Office of Public Records cannot vouch for analyses made from the data after retrieval.

What the numbers are (LDA guidance, revised 2025-02-28):
- every quarter, each lobbying firm reports its income from a client, and an organization with its own in-house
  lobbyists reports its total lobbying expenses, "including all payments to retained lobby firms";
- amounts are good-faith estimates rounded to the nearest $10,000; "less than $5,000" carries no figure.
So a quarter's total is the company's own expense report when it files one (adding its firms would count them
twice), else the sum of its firms' income. An amendment replaces the report it amends.

The client is matched by its exact registered name (letters, digits and spaces compared; "APPLE, INC." = "Apple
Inc."), never by a part of it: "WILMERHALE ON BEHALF OF APPLE INC." is another client.
Nothing is written to disk.
"""
from __future__ import annotations

import datetime as dt
import re
import threading
import time
import xml.etree.ElementTree as ET
from collections import Counter, deque
from typing import Any, Callable, Optional

API = "https://lda.gov/api/v1"
SITE = "https://lda.gov"
UA = "ProjectInvest/1.0 (open-source personal portfolio app)"      # says what it is: no browser disguise
PER_MINUTE = 14                     # the anonymous limit is 15 a minute: one spare
MAX_PAGES = 6                       # 25 reports a page; a quarter of a big company is 1-2 pages
TTL = 12 * 3600
DISCLAIMER = ("Senate Office of Public Records cannot vouch for the data or analyses derived from these data "
              "after the data have been retrieved from LDA.gov.")
PERIODS = {1: "first_quarter", 2: "second_quarter", 3: "third_quarter", 4: "fourth_quarter"}

# Short words for the issue codes (lda.gov/api/v1/constants/filing/lobbyingactivityissues/); others: the
# official name up to its first "/" or "(".
SHORT = {"TAX": "Taxes", "BUD": "Budget", "HCR": "Health", "TRD": "Trade", "TAR": "Tariffs", "FIN": "Finance",
         "CPT": "Patents & copyright", "CPI": "Computer industry", "ENG": "Energy", "ENV": "Environment",
         "LBR": "Labor & antitrust", "CSP": "Consumer safety", "COM": "Communications", "MMM": "Medicare/Medicaid",
         "FOO": "Food industry", "CAW": "Clean air & water", "FUE": "Fuel, gas & oil", "FAM": "Family issues",
         "WAS": "Waste", "MED": "Medical research", "DIS": "Disasters", "AVI": "Aviation", "TRU": "Trucking & shipping",
         "MAR": "Maritime", "RES": "Real estate", "FIR": "Firearms", "SCI": "Science & technology"}

# House committees whose jurisdiction (House Rule X) covers an issue code. This only decides which two facts are put
# side by side on the page; it says nothing about what anyone did. Committee codes as in the Clerk's MemberData.xml.
COMMITTEES = {
    "DEF": ["AS00"], "HOM": ["HM00"], "INT": ["IG00"], "BUD": ["AP00", "BU00"], "TAX": ["WM00"], "TRD": ["WM00"],
    "TAR": ["WM00"], "HCR": ["IF00", "WM00"], "MMM": ["IF00", "WM00"], "PHA": ["IF00"], "MED": ["IF00"],
    "TEC": ["IF00"], "COM": ["IF00"], "CPI": ["IF00", "SY00"], "CSP": ["IF00"], "ENG": ["IF00"], "FUE": ["IF00", "II00"],
    "UTI": ["IF00"], "ENV": ["IF00", "PW00"], "CAW": ["IF00", "PW00"], "AUT": ["IF00"], "MAN": ["IF00"], "CHM": ["IF00"],
    "NAT": ["II00"], "AGR": ["AG00"], "FOO": ["AG00", "IF00"], "BAN": ["BA00"], "FIN": ["BA00"], "INS": ["BA00"],
    "HOU": ["BA00"], "AER": ["PW00", "SY00"], "AVI": ["PW00"], "TRA": ["PW00"], "ROD": ["PW00"], "RRR": ["PW00"],
    "TRU": ["PW00"], "MAR": ["PW00"], "SCI": ["SY00"], "VET": ["VR00"], "EDU": ["ED00"], "LBR": ["ED00", "JU00"],
    "IMM": ["JU00"], "CPT": ["JU00"], "LAW": ["JU00"], "FIR": ["JU00"], "FOR": ["FA00"], "GOV": ["GO00"],
    "POS": ["GO00"], "SMB": ["SM00"],
}
MEMBER_DATA = "https://clerk.house.gov/xml/lists/MemberData.xml"

# A bill number: H.R. 1234, H.R.1234, HR 1234, S. 12, S.Res. 5, H.J.Res. 7 (not "U.S. 20", not "S. Rept").
_BILL = re.compile(r"(?:^|[^A-Za-z0-9.])(H\.?\s?R\.?|H\.?\s?J\.?\s?Res\.?|H\.?\s?Res\.?|H\.?\s?Con\.?\s?Res\.?|"
                   r"S\.?\s?J\.?\s?Res\.?|S\.?\s?Con\.?\s?Res\.?|S\.?\s?Res\.?|S\.)\s?(\d{1,5})(?![\d,]*\d)(?!\s*(?:%|percent))")


def norm(name: str) -> str:
    """'Apple, Inc.' -> 'APPLE INC': the same registered name whatever the punctuation and spacing."""
    return " ".join(re.sub(r"[^A-Z0-9&]+", " ", (name or "").upper()).split())


def bill_label(prefix: str, num: str) -> str:
    p = re.sub(r"[\s.]", "", prefix).upper()
    p = {"HR": "H.R.", "S": "S.", "HRES": "H.Res.", "SRES": "S.Res.", "HJRES": "H.J.Res.", "SJRES": "S.J.Res.",
         "HCONRES": "H.Con.Res.", "SCONRES": "S.Con.Res."}.get(p, p)
    return f"{p}{int(num)}"


def bills_in(text: str) -> list[str]:
    return list(dict.fromkeys(bill_label(m.group(1), m.group(2)) for m in _BILL.finditer(text or "")))


def issue_label(code: str, display: str) -> str:
    return SHORT.get(code) or re.split(r"[/(]", display or code)[0].strip() or code


def quarters(today: dt.date, n: int = 4) -> list[tuple[int, int]]:
    """The last n quarters whose reports are due (the 20th day after the quarter), newest first."""
    y, q = today.year, (today.month - 1) // 3 + 1
    out = []
    while len(out) < n:
        q -= 1
        if q == 0:
            y, q = y - 1, 4
        end_month = q * 3
        due = dt.date(y + (1 if q == 4 else 0), 1 if q == 4 else end_month + 1, 20)
        if today > due:
            out.append((y, q))
    return out


# ---------------------------------------------------------------- one gate for every request (15 a minute)
_lock = threading.Lock()
_sent: deque[float] = deque()


def _wait_turn() -> None:
    while True:
        with _lock:
            now = time.monotonic()
            while _sent and now - _sent[0] > 60:
                _sent.popleft()
            if len(_sent) < PER_MINUTE:
                _sent.append(now)
                return
            pause = 60 - (now - _sent[0]) + 0.05
        time.sleep(min(max(pause, 0.05), 5))


def _get(path: str, params: dict) -> dict:
    import httpx
    _wait_turn()
    r = httpx.get(f"{API}{path}", params=params, headers={"User-Agent": UA, "Accept": "application/json"}, timeout=30)
    if r.status_code == 429:
        raise RuntimeError("LDA.gov is limiting requests right now (HTTP 429)")
    r.raise_for_status()
    return r.json()


def _filings(name: str, year: int, q: int, get: Callable[[str, dict], dict]) -> list[dict]:
    rows: list[dict] = []
    for page in range(1, MAX_PAGES + 1):
        d = get("/filings/", {"client_name": name, "filing_year": year, "filing_period": PERIODS[q], "page_size": 25, "page": page})
        rows += d.get("results") or []
        if not d.get("next"):
            return rows
    raise RuntimeError(f"more than {MAX_PAGES * 25} reports for one quarter: not a single company's name")


# ---------------------------------------------------------------- the summary
def summarize(name: str, by_quarter: dict[tuple[int, int], list[dict]], today: dt.date) -> Optional[dict]:
    """Saved or live reports -> the section's facts, or None when the company reported no lobbying money."""
    want = norm(name)
    qs = sorted(by_quarter, reverse=True)
    totals, used, spellings, own_spelling = [], [], Counter(), None
    for yq in qs:
        latest: dict[tuple, dict] = {}
        for f in by_quarter[yq]:
            client = f.get("client") or {}
            if norm(client.get("name") or "") != want or str(f.get("filing_type") or "").startswith("R"):
                continue                   # another client, or a registration (no money, no quarter)
            k = ((f.get("registrant") or {}).get("id"), client.get("client_id") or client.get("id"))
            if k not in latest or str(f.get("dt_posted") or "") > str(latest[k].get("dt_posted") or ""):
                latest[k] = f              # an amendment replaces the report it amends
        reports = list(latest.values())
        own = [f for f in reports if f.get("expenses") is not None or norm((f.get("registrant") or {}).get("name") or "") == want]
        firms = [f for f in reports if f not in own]
        if own:
            amount = sum(float(f.get("expenses") or 0) for f in own)
            own_spelling = own_spelling or (own[0].get("client") or {}).get("name")
        else:
            amount = sum(float(f.get("income") or 0) for f in firms)
        totals.append({"year": yq[0], "quarter": yq[1], "amount": round(amount), "own_report": bool(own), "firms": len(firms)})
        used += reports
        spellings.update((f.get("client") or {}).get("name") for f in reports)
    total = sum(t["amount"] for t in totals)
    if total <= 0:
        return None
    issues: Counter = Counter()
    labels: dict[str, str] = {}
    bills: Counter = Counter()
    for f in used:
        seen_codes, seen_bills = set(), set()
        for a in f.get("lobbying_activities") or []:
            c = a.get("general_issue_code")
            if c:
                seen_codes.add(c)
                labels[c] = issue_label(c, a.get("general_issue_code_display") or c)
            seen_bills.update(bills_in(a.get("description") or ""))
        issues.update(seen_codes)          # how many reports list the issue (a report's money is not split by issue)
        bills.update(seen_bills)
    top = [c for c, _ in sorted(issues.items(), key=lambda kv: (-kv[1], kv[0]))[:3]]
    newest_own = max((f for f in used if f.get("expenses") is not None), key=lambda f: str(f.get("dt_posted") or ""), default=None)
    doc = (newest_own or max(used, key=lambda f: float(f.get("income") or 0))).get("filing_document_url")
    oldest, newest = totals[-1], totals[0]
    return {
        "client": own_spelling or spellings.most_common(1)[0][0],
        "total": total, "quarters": list(reversed(totals)),
        "period": f"Q{oldest['quarter']} {oldest['year']} to Q{newest['quarter']} {newest['year']}",
        "self_filer": any(t["own_report"] for t in totals),
        "firms": len({(f.get("registrant") or {}).get("id") for f in used if f.get("expenses") is None
                      and norm((f.get("registrant") or {}).get("name") or "") != want}),
        "issues": [{"code": c, "label": labels[c], "reports": issues[c]} for c in top],
        "bills": [b for b, _ in sorted(bills.items(), key=lambda kv: (-kv[1], kv[0]))[:3]],
        "reports": len(used),
        "document": doc if isinstance(doc, str) and doc.startswith(SITE + "/") else None,
        "search_url": f"{SITE}/filings/public/filing/search/",
        "retrieved": today.isoformat(), "source": "LDA.gov (Senate Office of Public Records, Clerk of the House)",
        "disclaimer": DISCLAIMER,
    }


_mem: dict[str, tuple[float, Any]] = {}
_mem_lock = threading.Lock()


def lobbying(name: str, today: Optional[dt.date] = None, get: Callable[[str, dict], dict] = _get) -> Optional[dict]:
    """The company's lobbying in the last 4 quarters with reports due, or None (none reported, or no such client)."""
    today = today or dt.date.today()
    want = norm(name)
    if len(want) < 3:
        return None
    qs = quarters(today)
    key = f"{want}|{qs[0]}"
    with _mem_lock:
        hit = _mem.get(key)
    if hit and time.time() - hit[0] < TTL:
        return hit[1]
    by = {yq: _filings(name, yq[0], yq[1], get) for yq in qs}
    val = summarize(name, by, today)
    with _mem_lock:
        _mem[key] = (time.time(), val)
    return val


# ---------------------------------------------------------------- House committees (the Clerk's member list)
_members: dict[str, Any] = {"at": 0.0, "data": None}


def parse_members(xml: bytes | str) -> dict:
    """MemberData.xml -> {"published", "committees": {code: name}, "seats": {"CA11": {"last", "name", "committees"}}}."""
    root = ET.fromstring(xml)
    names = {}
    for c in root.iter("committee"):
        code, full = c.get("comcode"), (c.findtext("committee-fullname") or "").strip()
        if code and full:
            names[code] = re.sub(r"^(Committee on (the )?|Permanent Select Committee on )", "", full)
    seats = {}
    for m in root.iter("member"):
        sd = (m.findtext("statedistrict") or "").strip().upper()
        info = m.find("member-info")
        last = (info.findtext("lastname") if info is not None else "") or ""
        if not sd or not last.strip():
            continue                       # a vacant seat
        codes = [c.get("comcode") for c in m.iter("committee") if c.get("comcode")]
        seats[sd] = {"last": last.strip(), "name": (info.findtext("official-name") or last).strip(), "committees": codes}
    return {"published": root.get("publish-date"), "committees": names, "seats": seats}


def members(fetch: Optional[Callable[[], bytes]] = None) -> dict:
    if _members["data"] is not None and time.time() - _members["at"] < 24 * 3600:
        return _members["data"]
    if fetch is None:
        import httpx

        def fetch() -> bytes:
            r = httpx.get(MEMBER_DATA, headers={"User-Agent": UA}, timeout=30, follow_redirects=True)
            r.raise_for_status()
            return r.content
    data = parse_members(fetch())
    _members.update(at=time.time(), data=data)
    return data


def _district(d: Optional[str]) -> Optional[str]:
    """'CA11', 'CA-11', 'AK00' -> 'CA11'; anything else (a senator's state, an agency) -> None."""
    m = re.fullmatch(r"([A-Z]{2})\s*-?\s*(\d{1,2})", (d or "").strip().upper())
    return f"{m.group(1)}{int(m.group(2)):02d}" if m else None


def overlap(people: list[dict], issues: list[dict], house: dict) -> list[dict]:
    """House members who traded the stock (from their own reports) and now sit on a committee whose jurisdiction
    covers one of the issues the company lobbied on. Two facts side by side; a seat counts only when the member in
    it now has the trader's last name."""
    out = []
    for p in people:
        sd = _district(p.get("district"))
        seat = house["seats"].get(sd or "")
        if not seat or seat["last"].lower() not in (p.get("name") or "").lower():
            continue
        hits = []
        for i in issues:
            coms = [c for c in COMMITTEES.get(i["code"], []) if c in seat["committees"]]
            hits += [(house["committees"].get(c, c), i["label"]) for c in coms]
        if hits:
            committees = list(dict.fromkeys(c for c, _ in hits))
            out.append({"name": p["name"], "district": sd, "buys": p.get("buys", 0), "sells": p.get("sells", 0),
                        "committees": committees, "issues": list(dict.fromkeys(i for _, i in hits))})
    return out
