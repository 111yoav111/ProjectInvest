"""Whale alerts and big investors, from the SEC's own filings only (no news, no social media, nothing guessed).

Whales: big open-market buys and sells (Form 4: the insider's or 10% owner's own signed report, due within 2 business
days of the trade) and new or changed stakes of 5% or more (Schedules 13D and 13G, filed by the investor). They are read
from the SEC's filing search a few minutes after they are filed, today and the business day before, newest first.

Big investors: the quarterly holdings report every fund managing over $100 million files (Form 13F): the latest one and
what changed since the one before. It is a snapshot of the quarter's end, filed up to 45 days later, US-listed holdings
only (long positions; options are listed apart), and it says so.

Like sec.py: requests carry the user's own contact (Settings > Data sources), at most 8 a second; read live and kept in
memory for this run only.
"""
from __future__ import annotations

import datetime as dt
import html
import math
import re
import threading
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Optional
from urllib.parse import quote

from . import sec
from .feed import Feed

EFTS = "https://efts.sec.gov/LATEST/search-index"
MIN_VALUE = 1_000_000                       # a whale: at least $1M in one filing (the page filters higher)
STAKE_FORMS = ["SC 13D", "SC 13D/A", "SC 13G", "SC 13G/A", "SCHEDULE 13D", "SCHEDULE 13D/A", "SCHEDULE 13G", "SCHEDULE 13G/A"]
REFRESH = 180                               # seconds between reads of the newest filings
# Well-known investors and funds, by the names they file under: highlighted, never the only ones shown.
FAMOUS = ["berkshire hathaway", "buffett warren", "pershing square", "ackman william", "elliott investment", "elliott associates", "elliott management",
          "third point", "trian fund", "trian partners", "valueact", "starboard value", "scion asset", "burry michael", "duquesne", "druckenmiller",
          "appaloosa", "tepper david", "soros fund", "bridgewater", "baupost", "greenlight capital", "einhorn david", "tiger global",
          "coatue", "ark investment", "saba capital", "jana partners", "cevian", "icahn carl", "icahn enterprises",
          "griffin kenneth", "citadel advisors", "renaissance technologies", "d. e. shaw", "two sigma", "point72", "cohen steven a",
          "loeb daniel s", "peltz nelson", "dalio ray", "gates foundation", "french gates melinda", "bezos jeffrey", "musk elon",
          "zuckerberg mark", "huang jen hsun"]
# Suggestions for the big-investor search (what to type: the name they file 13F under).
SUGGEST = ["Berkshire Hathaway", "Pershing Square", "Scion Asset Management", "Duquesne Family Office", "Appaloosa",
           "Bridgewater Associates", "Baupost Group", "Third Point", "Tiger Global", "ARK Investment Management",
           "Soros Fund Management", "Icahn"]

_lock = threading.Lock()
_f4: dict[str, list[dict]] = {}              # whale rows per Form 4 accession number (a filing never changes)
_feed = Feed("whales")
_13f: dict[str, dict] = {}                   # 13F reports per accession number
MAX_13F = 400                                # famous funds (40 x 2 quarters) + a dozen funds' histories (9 quarters) fit
_days: dict[str, list[dict]] = {}            # rows of past days read in full (a past day's filings are final)


_UPPER = {"LLC", "LP", "LLP", "LTD", "PLC", "NV", "SA", "AG", "SE", "II", "III", "IV", "USA", "US", "UK", "ETF", "REIT", "ADR", "NA"}


def nice_name(name: str) -> str:
    """An all-caps filer name for reading: words title-cased, but words with "&", an inner ".", a digit or an apostrophe, and
    legal forms (LLC, LP, PLC ...), kept exactly as filed. A name already in mixed case is left as filed."""
    if not name.isupper():
        return name
    out = []
    for w in name.split(" "):
        core = w.strip(",()")
        if not core or any(c in core for c in "&'0123456789") or "." in core.rstrip(".") or core.rstrip(".") in _UPPER:
            out.append(w)
        else:
            i = next((k for k, c in enumerate(w) if c.isalpha()), 0)
            out.append(w[:i] + w[i].upper() + w[i + 1:].lower())
    return " ".join(out)


def famous(name: str) -> bool:
    """Whole words of a well-known name, in the order filed ("Buffett Warren E", not any "Warren")."""
    n = " " + re.sub(r"[^a-z0-9]+", " ", name.lower()).strip() + " "
    return any(f" {re.sub(r'[^a-z0-9]+', ' ', f).strip()} " in n for f in FAMOUS)


def ny_today(now: Optional[dt.datetime] = None) -> dt.date:
    from zoneinfo import ZoneInfo
    return (now or dt.datetime.now(ZoneInfo("America/New_York"))).astimezone(ZoneInfo("America/New_York")).date()


def business_days(today: dt.date, n: int) -> list[str]:
    """Today and the business days before it (Saturday and Sunday skipped), newest first."""
    out, d = [], today
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d -= dt.timedelta(days=1)
    return out


def hits(j: dict) -> tuple[int, list[dict]]:
    """The SEC search's answer: a partial answer is an error (never shown as "nothing filed")."""
    h = j.get("hits") or {}
    if j.get("errorType") or j.get("timed_out") or (j.get("_shards") or {}).get("failed") or not isinstance(h.get("hits"), list):
        raise RuntimeError("SEC search: incomplete answer")
    return int((h.get("total") or {}).get("value") or len(h["hits"])), h["hits"]


def _search(ua: str, forms: list[str], day: str, start: int) -> tuple[int, list[dict]]:
    url = f"{EFTS}?forms={quote(','.join(forms))}&dateRange=custom&startdt={day}&enddt={day}&from={start}"
    return hits(sec._get(url, ua))


def _index_url(cik: int, adsh: str) -> str:
    return f"https://www.sec.gov/Archives/edgar/data/{cik}/{adsh.replace('-', '')}/{adsh}-index.htm"


def _issuer(xml: str) -> tuple[str, str]:
    root = ET.fromstring(xml)
    return ((root.findtext("issuer/issuerTradingSymbol") or "").strip().upper(), (root.findtext("issuer/issuerName") or "").strip())


def whale_rows(xml: str, url: str, filed: str, min_value: float = MIN_VALUE) -> list[dict]:
    """One Form 4 -> its buys and its sells (code P / S: open market or private), summed per side and per class of
    security, when worth at least `min_value`. Awards, option exercises, gifts and tax withholding are not trades.
    Joint filings (several owners, one trade) name every owner; the trade counts once."""
    rows = sec.parse_form4(xml, url)
    root = ET.fromstring(xml)
    owners = sec.form4_owners(root)
    names = [nice_name(o["name"]) for o in owners]
    who = ", ".join(names[:3]) + (f" and {len(names) - 3} more" if len(names) > 3 else "")
    roles = list(dict.fromkeys(r for o in owners for r in (o["role"] or "").split(", ") if r))
    ticker, company = _issuer(xml)
    out = []
    for side, code in (("buy", "P"), ("sell", "S")):
        txs = [r for r in rows if r["code"] == code and r["value"]]
        for sec_title in dict.fromkeys(r["security"] or "" for r in txs):       # Class A and Class C are not one price
            part = [r for r in txs if (r["security"] or "") == sec_title]
            value = sum(r["value"] for r in part)
            if value < min_value:
                continue
            shares = sum(r["shares"] or 0 for r in part)
            out.append({"kind": "trade", "side": side, "who": who, "joint": len(names) > 1, "role": ", ".join(roles) or None,
                        "famous": any(famous(n) for n in names), "ticker": ticker or None, "company": nice_name(company),
                        "security": sec_title or None, "value": round(value, 2), "shares": shares,
                        "price": round(value / shares, 4) if shares else None, "date": max(r["date"] for r in part),
                        "filed": filed, "plan": any(r["planned_10b5_1"] for r in part), "url": url})
    return out


_NAME = re.compile(r"^(.*?)\s*(?:\(([^()]*)\)\s*)?\(CIK (\d+)\)\s*$")


def split_name(display: str) -> tuple[str, Optional[str], Optional[int]]:
    """"NVIDIA CORP  (NVDA)  (CIK 0001045810)" -> ("NVIDIA CORP", "NVDA", 1045810); a person has no ticker."""
    m = _NAME.match(display.strip())
    if not m:
        return display.strip(), None, None
    tick = (m.group(2) or "").split(",")[0].strip() or None
    return m.group(1).strip(), tick, int(m.group(3))


_SUBJECT = re.compile(r"<SUBJECT-COMPANY>.*?<CIK>\s*(\d+)", re.S)


def subject_cik(header: str) -> Optional[int]:
    """The filing header's SUBJECT COMPANY (the company the 5% stake is in, as the filing itself labels it)."""
    m = _SUBJECT.search(html.unescape(header))
    return int(m.group(1)) if m else None


def stake_row(h: dict, subject: Optional[int]) -> Optional[dict]:
    """A Schedule 13D / 13G hit -> who filed, about which listed company. The company is the one the filing's header
    names as SUBJECT COMPANY (`subject`, its CIK): never guessed from the names, since a listed fund (Berkshire,
    BlackRock) files these too. No subject, or a subject without a ticker: no row."""
    s = h.get("_source") or {}
    form = str(s.get("form") or "")
    names = [split_name(x) for x in s.get("display_names") or []]
    co = next((n for n in names if subject and n[2] == subject), None)
    if not co or not co[1]:
        return None
    filers = [n[0] for n in names if n is not co]
    if not filers:
        return None
    adsh = s.get("adsh") or str(h.get("_id", "")).split(":")[0]
    who = ", ".join(nice_name(f) for f in filers[:3]) + (f" and {len(filers) - 3} more" if len(filers) > 3 else "")
    return {"kind": "stake", "form": "13D" if "13D" in form else "13G", "amended": form.endswith("/A"), "who": who,
            "famous": any(famous(f) for f in filers), "ticker": co[1], "company": nice_name(co[0]), "filed": s.get("file_date") or "",
            "date": s.get("file_date") or "", "url": _index_url(co[2] or 0, adsh)}


def _header_url(cik: int, adsh: str) -> str:
    return f"https://www.sec.gov/Archives/edgar/data/{cik}/{adsh.replace('-', '')}/{adsh}-index-headers.html"


def _pages(ua: str, forms: list[str], day: str):
    start, total = 0, 1
    while start < total:
        total, hs = _search(ua, forms, day, start)
        yield hs
        start += len(hs) or total


def _read(feed: Feed, ua: str, days: list[str]) -> None:
    """Newest first: each day's 5% stakes, then its Form 4s. Every filing is opened once per run (any CIK of the
    filing works in the archive path); a refresh opens only the filings that are new since the last read. A filing
    that cannot be read is counted and shown, never quietly left out."""
    keep: set[str] = set()
    failed = [0]
    feed.note(failed=0)

    def opened(key: str, fn):
        with _lock:
            hit = _f4.get(key)
        if hit is None:
            try:
                hit = fn()
            except sec.NeedsContact:
                raise
            except Exception:
                with _lock:
                    failed[0] += 1
                feed.note(failed=failed[0])
                return []                       # asked again on the next read
            with _lock:
                _f4[key] = hit
        return hit

    for n, day in enumerate(days):
        if n and day in _days:                      # a past day already read in full: no new search
            feed.add(_days[day], 0)
            continue
        got: list[dict] = []
        fails = failed[0]
        seen: set[str] = set()
        for hs in _pages(ua, STAKE_FORMS, day):
            todo = []
            for h in hs:
                s = h.get("_source") or {}
                adsh = s.get("adsh") or str(h.get("_id", "")).split(":")[0]
                ciks = s.get("ciks") or []
                if adsh in seen or not ciks:
                    continue
                seen.add(adsh)
                todo.append((h, adsh, int(ciks[0])))
            keep.update("s:" + t[1] for t in todo)
            feed.expect(feed.total + len(todo))

            def stake(t):
                h, adsh, cik = t
                return opened("s:" + adsh, lambda: [r for r in [stake_row(h, subject_cik(sec._get(_header_url(cik, adsh), ua, "text")))] if r])
            with ThreadPoolExecutor(6) as ex:
                for rows in ex.map(stake, todo):
                    feed.add(rows)
                    got += rows
        for hs in _pages(ua, ["4"], day):
            todo = []
            for h in hs:
                s, file = h.get("_source") or {}, str(h.get("_id", ""))
                adsh, name = file.split(":")[0], file.split(":", 1)[-1].rsplit("/", 1)[-1]
                ciks = s.get("ciks") or []
                if s.get("form") != "4" or not name.lower().endswith(".xml") or not ciks or adsh in seen:
                    continue
                seen.add(adsh)
                todo.append((adsh, name, int(ciks[0]), s.get("file_date") or day))
            keep.update(t[0] for t in todo)
            feed.expect(feed.total + len(todo))

            def one(t):
                adsh, name, cik, filed = t
                return opened(adsh, lambda: whale_rows(sec._get(f"https://www.sec.gov/Archives/edgar/data/{cik}/{adsh.replace('-', '')}/{name}", ua, "text"),
                                                       _index_url(cik, adsh), filed))
            with ThreadPoolExecutor(6) as ex:
                for rows in ex.map(one, todo):
                    feed.add(rows)
                    got += rows
        if n and failed[0] == fails:
            with _lock:
                _days[day] = got
    with _lock:
        for d in [d for d in _days if d not in days]:
            del _days[d]                                     # forget filings that left the window (memory stays small)
        for k in [k for k in _f4 if k not in keep]:
            del _f4[k]


def warm(settings: dict) -> None:
    """Start reading the whale filings early (when the Insiders page opens), so the tab is filled when it is shown.
    Only with the user's own SEC contact; without it nothing is asked."""
    try:
        whales(settings)
    except sec.NeedsContact:
        pass


def merged(rows: list[dict]) -> list[dict]:
    """One trade filed twice (a fund and its owner each file their own Form 4 for it): one row naming both."""
    out: dict[tuple, dict] = {}
    for r in rows:
        if r["kind"] != "trade":
            out[("s", r["url"])] = r
            continue
        k = (r["ticker"], r["side"], r["date"], r["shares"], r["price"], r.get("security"))
        if k in out:
            o = out[k] = dict(out[k])
            if r["who"] not in o["who"]:
                o["who"] = f"{o['who']}, {r['who']}"
                o["joint"] = True
            o["famous"] = o["famous"] or r["famous"]
        else:
            out[k] = r
    return list(out.values())


def whales(settings: dict, days: int = 2) -> dict:
    """The latest whale filings (read in the background; rows arrive as they are found)."""
    ua = sec.user_agent(settings)
    # after a failure: tried again in 5 minutes, not on every poll of the page (the SEC refusing or no network)
    stale = _feed.state == "idle" or (_feed.state == "error" and time.time() - _feed.loaded_at > 300) or \
        (_feed.state == "ready" and time.time() - _feed.loaded_at > REFRESH)
    if stale:
        _feed.start(lambda f: _read(f, ua, business_days(ny_today(), days)))
    with _feed.lock:
        rows = merged(list(_feed.rows))
        st = {"state": _feed.state, "done": _feed.done, "total": _feed.total, "error": _feed.error, "loaded_at": _feed.loaded_at,
              "failed": _feed.info.get("failed", 0)}
    rows.sort(key=lambda r: (r["filed"], r.get("value") or 0), reverse=True)
    return {"rows": rows, "partial": st["state"] == "loading", "progress": st, "min_value": MIN_VALUE,
            "source": "https://www.sec.gov/edgar/search/", "famous": FAMOUS}


# ------------------------------------------------------------------ big investors (Form 13F)
def _strip(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def parse_13f(xml: "str | ET.Element", dollars: bool = True) -> list[dict]:
    """A 13F information table -> one row per security (summed when listed several times: several managers or
    discretion types), options apart. `dollars`: filings from 2023 report values in dollars, older ones in thousands."""
    return table_rows(ET.fromstring(xml) if isinstance(xml, str) else xml, dollars)[0]


def table_rows(root: ET.Element, dollars: bool = True) -> tuple[list[dict], int, int]:
    """parse_13f on an already-parsed table: (rows, entries in the table, entries whose value or shares cannot be read).
    An unreadable entry is counted (the report warns about it), never quietly left out of the totals."""
    ns = root.tag[:root.tag.index("}") + 1] if root.tag.startswith("{") else ""
    agg: dict[tuple[str, str], dict] = {}
    entries = bad = 0
    items = list(root.iter(ns + "infoTable")) or [el for el in root.iter() if _strip(el.tag) == "infoTable"]   # any prefix
    for el in items:
        entries += 1
        f = {_strip(c.tag): c for c in el}
        sh = {_strip(c.tag): (c.text or "").strip() for c in f.get("shrsOrPrnAmt", [])}
        text = lambda k: (f[k].text or "").strip() if k in f and f[k].text else ""
        cusip, pc = text("cusip").upper(), text("putCall").title()
        try:
            value = float(text("value").replace(",", "") or 0) * (1 if dollars else 1000)
            shares = float((sh.get("sshPrnamt") or "").replace(",", "") or 0)
            if not (math.isfinite(value) and math.isfinite(shares)):      # "NaN" / "inf" read as numbers: not a value
                raise ValueError("not a finite number")
        except ValueError:
            bad += 1
            continue
        r = agg.setdefault((cusip, pc), {"name": nice_name(text("nameOfIssuer")), "class": text("titleOfClass"), "cusip": cusip,
                                         "value": 0.0, "shares": 0.0, "unit": sh.get("sshPrnamtType") or "SH", "put_call": pc or None})
        r["value"] += value
        r["shares"] += shares
    return list(agg.values()), entries, bad


def split_of(r: dict, p: dict) -> Optional[str]:
    """"4:1" (or "1:4") when the share count moved by a whole split ratio while the value stayed about the same: a stock
    split between the two quarters, not a buy or a sale."""
    import math
    if not (r["shares"] and p["shares"] and r["value"] and p["value"]) or r["shares"] == p["shares"]:
        return None
    ratio, vr = r["shares"] / p["shares"], r["value"] / p["value"]
    for k in (2, 3, 4, 5, 8, 10, 15, 20, 25, 50):
        for want, label in ((k, f"{k}:1"), (1 / k, f"1:{k}")):
            if abs(ratio / want - 1) < 0.005 and abs(math.log(vr)) < abs(math.log(ratio)) / 2:
                return label
    return None


def changes(now: list[dict], before: list[dict]) -> tuple[list[dict], list[dict]]:
    """Each holding's change since the quarter before (by CUSIP, long positions): new, added, reduced or the same; and
    what was sold out."""
    prev = {r["cusip"]: r for r in before if not r["put_call"]}
    out = []
    for r in now:
        p = None if r["put_call"] else prev.get(r["cusip"])
        if r["put_call"]:
            kind = None
        elif p is None:
            kind = "new"
        elif split_of(r, p):
            kind = "same"
        elif r["shares"] > p["shares"]:
            kind = "added"
        elif r["shares"] < p["shares"]:
            kind = "reduced"
        else:
            kind = "same"
        sp = split_of(r, p) if p else None
        out.append({**r, "change": kind, "shares_before": p["shares"] if p else None, "split": sp,
                    "change_pct": round((r["shares"] / p["shares"] - 1) * 100, 1) if p and p["shares"] and not sp else None})
    held = {r["cusip"] for r in now if not r["put_call"]}
    gone = [{**p, "change": "sold out"} for c, p in prev.items() if c not in held]
    return out, sorted(gone, key=lambda x: -x["value"])


def fund_search(q: str, settings: dict) -> dict:
    """13F filers whose reports mention the name (the SEC's full-text search), grouped by filer."""
    ua = sec.user_agent(settings)
    if q.strip().isdigit():                     # a filer number (CIK): that filer, opened directly
        return {"query": q, "matches": [{"cik": int(q.strip()), "name": f"CIK {int(q.strip())}", "last_filed": None}], "suggest": SUGGEST}
    url = f"{EFTS}?q={quote(chr(34) + q.strip() + chr(34))}&forms=13F-HR"
    _, hs = hits(sec._cached(f"fs:{q.lower()}", lambda: sec._get(url, ua)))
    out: dict[int, dict] = {}
    for h in hs:
        s = h.get("_source") or {}
        for disp in (s.get("display_names") or [])[:1]:
            name, _, cik = split_name(disp)
            if cik and cik not in out:
                out[cik] = {"cik": cik, "name": name.title(), "last_filed": s.get("file_date")}
    # The search reads the reports' text, which includes the companies a fund holds: filers named like the query
    # come first, and when there are any, filers that only hold a company of that name are left out.
    ql = q.lower().split()
    named = lambda r: all(w in r["name"].lower() for w in ql)
    rows = sorted(out.values(), key=lambda r: (not named(r), r["name"]))
    if any(named(r) for r in rows):
        rows = [r for r in rows if named(r)]
    return {"query": q, "matches": rows[:12], "suggest": SUGGEST}


def _xml(base: str, name: str, ua: str) -> ET.Element:
    return ET.fromstring(sec._get(f"{base}/{name}", ua, "text"))


def _report(cik: int, adsh: str, filed: str, ua: str) -> dict:
    """One 13F filing: its cover page (amendment type, declared row count and total) and its information table (the
    XML whose root is informationTable, whatever its file name). Kept per accession (a filing never changes)."""
    with _lock:
        if adsh in _13f:
            return _13f[adsh]
    base = f"https://www.sec.gov/Archives/edgar/data/{cik}/{adsh.replace('-', '')}"
    items = sec._get(f"{base}/index.json", ua)["directory"]["item"]
    names = sorted((i["name"] for i in items if i["name"].lower().endswith(".xml")), key=lambda n: n.lower() != "primary_doc.xml")
    cover: dict[str, Any] = {}
    table = None
    for n in names:
        root = _xml(base, n, ua)
        tag = _strip(root.tag)
        if tag == "edgarSubmission":
            for el in root.iter():
                t = _strip(el.tag)
                if t in ("amendmentType", "tableEntryTotal", "tableValueTotal", "isAmendment") and el.text:
                    cover[t] = el.text.strip()
        elif tag == "informationTable":
            table = root
            break
    if table is None:
        raise RuntimeError("this 13F has no information table")
    dollars = filed >= "2023-01-03"
    rows, entries, bad = table_rows(table, dollars)            # the table as parsed: no second serialize-and-parse
    warn = []
    if bad:
        warn.append(f"the {filed} filing has {bad} row{'s' if bad > 1 else ''} whose value or shares could not be read (left out of the totals)")
    if cover.get("tableEntryTotal") and str(entries) != cover["tableEntryTotal"].split(".")[0]:
        warn.append(f"the {filed} filing says {cover['tableEntryTotal']} rows but its table has {entries}")
    raw = sum(r["value"] for r in rows) / (1 if dollars else 1000)
    try:
        declared = float(cover.get("tableValueTotal") or 0)
    except ValueError:
        declared = 0
    if declared and abs(raw - declared) > max(declared * 0.005, 1000):
        warn.append(f"the {filed} filing's stated total differs from its table's sum")
    prices = sorted(r["value"] / r["shares"] for r in rows if r["unit"] == "SH" and r["shares"] and not r["put_call"])
    if prices and not 0.05 <= prices[len(prices) // 2] <= 100_000:
        warn.append(f"the {filed} filing's values look off by a factor of 1,000 (a filer's units mistake): check it")
    rep = {"rows": rows, "entries": entries, "warnings": warn,
           "type": (cover.get("amendmentType") or "").upper(), "declared_rows": cover.get("tableEntryTotal"),
           "declared_value": cover.get("tableValueTotal"), "dollars": dollars}
    with _lock:
        _13f[adsh] = rep
        if len(_13f) > MAX_13F:                  # bounded: a big fund's table is thousands of rows; drop the oldest-read half
            for k in list(_13f)[:MAX_13F // 2]:
                _13f.pop(k, None)
    return rep


def _merge(a: list[dict], b: list[dict]) -> list[dict]:
    """A NEW HOLDINGS amendment adds positions to the report it amends."""
    out = {(r["cusip"], r["put_call"]): dict(r) for r in a}
    for r in b:
        k = (r["cusip"], r["put_call"])
        if k in out:
            out[k]["value"] += r["value"]
            out[k]["shares"] += r["shares"]
        else:
            out[k] = dict(r)
    return list(out.values())


def _quarter(cik: int, filings: list[tuple], period: str, ua: str) -> tuple[list[dict], list[str], list[str]]:
    """The holdings at one quarter's end: its 13F-HR, then its amendments in filing order (a RESTATEMENT replaces the
    report, NEW HOLDINGS adds to it). Returns (rows, amendments applied, warnings)."""
    mine = sorted((f for f in filings if f[3] == period), key=lambda f: f[2])
    base = [f for f in mine if f[0] == "13F-HR"][-1:]
    if not base:
        return [], [], []
    rows, applied, filing_warn, notes = [], [], [], []
    for form, adsh, filed, _ in base + [f for f in mine if f[0] == "13F-HR/A" and f[2] >= base[0][2]]:
        try:
            rep = _report(cik, adsh, filed, ua)
        except Exception as e:                  # the report itself unreadable: no holdings for this quarter
            if form == "13F-HR":
                raise RuntimeError(f"the {period} 13F (filed {filed}) could not be read: {e}") from e
            notes.append(f"an amendment filed {filed} could not be read ({e}): check the filing")   # counted and shown
            continue
        if form == "13F-HR":
            rows, filing_warn = rep["rows"], list(rep["warnings"])
        elif rep["type"].startswith("RESTATEMENT"):
            rows, filing_warn = rep["rows"], list(rep["warnings"])      # the replaced filing's warnings go with it
            applied.append(f"{filed} (restatement)")
        elif rep["type"].startswith("NEW HOLDINGS"):
            rows = _merge(rows, rep["rows"])
            filing_warn += rep["warnings"]
            applied.append(f"{filed} (new holdings)")
        else:
            notes.append(f"an amendment filed {filed} could not be applied: check the filing")
    return rows, applied, filing_warn + notes


def _filings(cik: int, ua: str, need: int = 2) -> tuple[str, list[tuple]]:
    """All of a filer's 13F-HR and 13F-HR/A filings as (form, accession, filed, period): the recent list, plus the
    older pages when the recent list has fewer than `need` quarters (it holds about a year of a busy filer's filings)."""
    sub = sec._cached(f"sub:{cik}", lambda: sec._get(f"https://data.sec.gov/submissions/CIK{cik:010d}.json", ua))
    if not isinstance(sub, dict) or "filings" not in sub:
        raise RuntimeError("the SEC sent no filing list")

    def take(r: dict) -> list[tuple]:
        return [(r["form"][i], r["accessionNumber"][i], r["filingDate"][i], r["reportDate"][i])
                for i in range(len(r["form"])) if r["form"][i] in ("13F-HR", "13F-HR/A")]
    out = take(sub["filings"]["recent"])
    for f in sub["filings"].get("files") or []:
        if len({x[3] for x in out if x[0] == "13F-HR"}) >= need:
            break
        out += take(sec._cached(f"subf:{f['name']}", lambda n=f["name"]: sec._get(f"https://data.sec.gov/submissions/{n}", ua)))
    return nice_name(sub.get("name") or ""), out


def fund(cik: int, settings: dict) -> dict:
    """A filer's holdings at the latest quarter's end (by value, with weights, amendments applied) and the changes
    since the quarter before."""
    ua = sec.user_agent(settings)
    name, filings = _filings(cik, ua)
    periods = sorted({f[3] for f in filings if f[0] == "13F-HR"}, reverse=True)
    if not periods:
        raise KeyError(f"{name or cik} has no 13F holdings report")
    with ThreadPoolExecutor(2) as ex:
        futs = [ex.submit(_quarter, cik, filings, p, ua) for p in periods[:2]]
        try:
            now, applied, warn = futs[0].result()
        except Exception as e:
            raise ValueError(str(e)) from e     # shown on the page as it is, not a bare server error
        try:
            before: Optional[list[dict]] = futs[1].result()[0] if len(futs) > 1 else []
        except Exception as e:                  # the quarter before unreadable: the holdings still show, changes unknown
            before = None
            warn = warn + [f"the quarter before could not be read ({e}), so the changes are not shown"]
    if before is None:
        rows, gone = [{**r, "change": None, "shares_before": None, "split": None, "change_pct": None} for r in now], []
    else:
        rows, gone = changes(now, before)
    total = sum(x["value"] for x in rows if not x["put_call"])
    for x in rows:
        x["weight"] = round(x["value"] / total * 100, 2) if total and not x["put_call"] else None
    rows.sort(key=lambda x: (x["put_call"] is not None, -x["value"]))
    first = max((f for f in filings if f[0] == "13F-HR" and f[3] == periods[0]), key=lambda f: f[2])
    return {"cik": cik, "name": name, "period": periods[0], "filed": first[2],
            "previous_period": periods[1] if len(periods) > 1 else None, "total": total,
            "holdings": rows, "sold_out": gone, "amended_since": applied, "warnings": warn,
            "url": _index_url(cik, first[1]),
            "note": "Form 13F: US-listed holdings at the quarter's end, filed up to 45 days later. Long positions; options listed apart. Positions given confidential treatment are left out until the SEC releases them."}


# ------------------------------------------------------------------ one position over the quarters (a fund's page)
HIST_Q = 8                                   # quarters shown; one more is read so the oldest shown has its change
DAY = 86400
_hist: dict[int, Feed] = {}                  # per filer: its quarters as read (each filing is kept per accession in _13f)


def _long(rows: Optional[list[dict]], cusip: str) -> Optional[dict]:
    return next((r for r in rows or [] if r["cusip"] == cusip and not r["put_call"]), None)


def position_history(quarters: list[dict], cusip: str, n: int = HIST_Q) -> list[dict]:
    """One holding (by CUSIP, long position) at each quarter's end, oldest first: shares, value, and what changed since the
    quarter before (new, added, cut, sold, the same, or a split). `quarters` are {period, filed, rows}; rows None = not
    read (yet, or it failed): that quarter and the change after it are unknown, never guessed."""
    qs = sorted(quarters, key=lambda q: q["period"])
    out = []
    for i, q in enumerate(qs):
        read, before = q["rows"] is not None, qs[i - 1] if i else None
        known = before is not None and before["rows"] is not None
        r, p = _long(q["rows"], cusip), _long(before["rows"], cusip) if known else None
        change, sp, pct = None, None, None
        if read and known:
            if r and not p:
                change = "new"
            elif r and p:
                sp = split_of(r, p)
                change = "same" if sp or r["shares"] == p["shares"] else "added" if r["shares"] > p["shares"] else "cut"
                if change in ("added", "cut") and p["shares"]:
                    pct = round((r["shares"] / p["shares"] - 1) * 100, 1)
            elif p:
                change = "sold"
        out.append({"period": q["period"], "filed": q["filed"], "read": read, "shares": r["shares"] if r else 0 if read else None,
                    "value": r["value"] if r else 0 if read else None, "change": change, "change_pct": pct, "split": sp})
    return out[-n:]


def _hist_read(feed: Feed, cik: int, ua: str) -> None:
    """The filer's last HIST_Q + 1 quarters, newest first, amendments applied (_quarter); a quarter that cannot be read is
    counted and left unknown."""
    _, filings = _filings(cik, ua, HIST_Q + 1)
    periods = sorted({f[3] for f in filings if f[0] == "13F-HR"}, reverse=True)[:HIST_Q + 1]
    feed.expect(len(periods))
    failed = [0]
    feed.note(failed=0)

    def one(p: str) -> dict:
        filed = max(f[2] for f in filings if f[0] == "13F-HR" and f[3] == p)
        try:
            rows, applied, warn = _quarter(cik, filings, p, ua)
        except sec.NeedsContact:
            raise
        except Exception:
            with _lock:
                failed[0] += 1
            feed.note(failed=failed[0])
            rows, applied, warn = None, [], []
        return {"period": p, "filed": filed, "rows": rows, "applied": applied, "warnings": warn}
    with ThreadPoolExecutor(2) as ex:
        for q in ex.map(one, periods):
            feed.add([q])


def fund_history(cik: int, cusip: str, settings: dict) -> dict:
    """One holding of a fund over its last HIST_Q quarters. Read in the background the first time (all the fund's quarters
    at once, so its other holdings open at once too); the answer is partial while quarters arrive."""
    ua = sec.user_agent(settings)
    cusip = cusip.strip().upper()
    with _lock:
        feed = _hist.get(cik)
        if feed is None:
            for k in [k for k, f in _hist.items() if not f.busy()][:max(0, len(_hist) - 11)]:
                del _hist[k]                                     # a dozen funds at most (memory stays small)
            feed = _hist[cik] = Feed("13F history")
    if feed.state in ("idle", "error") or (feed.state == "ready" and feed.age() > DAY):
        feed.start(lambda f: _hist_read(f, cik, ua))
    rows, info = feed.snapshot()
    st = feed.status()
    qs = position_history(rows, cusip)
    shown = {q["period"] for q in qs}
    mine = sorted((r for r in rows if r["period"] in shown), key=lambda r: r["period"])
    return {"cik": cik, "cusip": cusip, "quarters": qs, "partial": st["state"] == "loading", "done": st["done"], "total": st["total"],
            "failed": info.get("failed", 0), "error": st["error"] if st["state"] == "error" else None,
            "amended": [a for r in mine for a in r["applied"]], "warnings": [w for r in mine for w in r["warnings"]]}


# ------------------------------------------------------------------ famous funds holding one stock (the stock page)
_fam = Feed("famous funds")
_fam_ciks: list[tuple] = [()]
_fam_index: list[tuple] = [((), {})]          # (the feed's key, by_issuer of every fund's rows): built once per change
_LEGAL = {"INC", "CORP", "CORPORATION", "CO", "COMPANY", "LTD", "LIMITED", "PLC", "THE", "NEW", "LLC", "LP", "NV", "SA", "AG", "SE"}
_NOT_COMMON = re.compile(r"-(?:P[A-Z]?|WT?|WS|UN?|RT?)$")       # preferred, warrants, units, rights under the same filer


def issuer_key(name: str) -> str:
    """An issuer's name for comparing the SEC's company list with a 13F table: case, punctuation, a state tag (/DE/)
    and legal forms aside. "Apple Inc." and "APPLE INC" match; "BANK AMER CORP" and "Bank of America Corp" do not."""
    s = re.sub(r"/[A-Z]{2,}/?", " ", name.upper())
    return " ".join(w for w in re.sub(r"[^A-Z0-9&]+", " ", s).split() if w not in _LEGAL)


def by_issuer(rows: list[dict]) -> dict[str, set[str]]:
    """The CUSIPs the rows use, per issuer_key of the name they file under."""
    out: dict[str, set[str]] = {}
    for r in rows:
        if r["cusip"]:
            out.setdefault(issuer_key(r["name"]), set()).add(r["cusip"])
    return out


def cusip_for(ticker: str, title: str, tickers: list[str], rows: "list[dict] | dict[str, set[str]]") -> tuple[Optional[str], str]:
    """The stock's CUSIP from the 13F tables themselves: the one CUSIP that the rows naming this issuer (exactly as the
    SEC's company list does) use for a long share position. None when the company lists another share class (GOOG and
    GOOGL, BRK-A and BRK-B: the class cannot be told from the name), when no row names it, or when they disagree.
    `rows` may be given as by_issuer(rows), built once for many stocks."""
    if any(t != ticker and not _NOT_COMMON.search(t) for t in tickers):
        return None, "several share classes"
    key = issuer_key(title)
    found = set((rows if isinstance(rows, dict) else by_issuer(rows)).get(key, ())) if key else set()
    if len(found) != 1:
        return None, "no filing names it" if not found else "the filings disagree"
    return found.pop(), ""


def _company(ticker: str, ua: str) -> Optional[tuple[str, list[str]]]:
    """The SEC's own company list: the name it files under and every ticker of that filer."""
    table = sec._cached("tickers", lambda: sec._get("https://www.sec.gov/files/company_tickers.json", ua))
    t = ticker.upper().replace(".", "-")
    me = next((r for r in table.values() if str(r.get("ticker", "")).upper() == t), None)
    if not me:
        return None
    return str(me.get("title") or ""), [str(r["ticker"]).upper() for r in table.values() if r.get("cik_str") == me.get("cik_str")]


def _fam_read(feed: Feed, ciks: tuple, settings: dict) -> None:
    feed.expect(len(ciks))
    failed = [0]
    feed.note(failed=0)

    def one(c: int) -> Optional[dict]:
        try:
            d = fund(c, settings)
        except sec.NeedsContact:
            raise
        except Exception:
            with _lock:
                failed[0] += 1
            feed.note(failed=failed[0])
            return None
        return {"cik": c, "name": d["name"], "period": d["period"], "filed": d["filed"], "url": d["url"],
                "rows": [{k: h[k] for k in ("cusip", "name", "value", "shares", "weight", "change", "change_pct", "split")}
                         for h in d["holdings"] if not h["put_call"] and h["unit"] == "SH"]}
    with ThreadPoolExecutor(3) as ex:
        for r in ex.map(one, ciks):
            feed.add([r] if r else [])


def famous_holders(ticker: str, ciks: list[int], settings: dict) -> dict:
    """Which of the famous funds (`ciks`, the page's list) held this stock at their latest quarter's end, and how it changed.
    Their 13Fs are read once in the background (kept a day in memory) and shared by every stock page; holders show as the
    funds arrive. Matched by CUSIP only, and the CUSIP only when the filings name the company unambiguously."""
    ua = sec.user_agent(settings)
    co = _company(ticker, ua)
    if not co:                                                  # not a US filer (a fund, crypto, a foreign listing): nothing read
        return {"ticker": ticker, "partial": False, "progress": {"done": 0, "total": 0, "failed": 0}, "cusip": None, "holders": [],
                "unmatched": "not in the SEC's company list"}
    key = tuple(dict.fromkeys(int(c) for c in ciks))[:40]
    stale = _fam.age() > (600 if _fam.snapshot()[1].get("failed") else DAY)     # a fund that could not be read: asked again soon
    if not _fam.busy() and (_fam.state in ("idle", "error") or stale or _fam_ciks[0] != key):
        _fam_ciks[0] = key
        _fam.start(lambda f: _fam_read(f, key, settings))
    k = (id(_fam), _fam.key())                                  # taken before the rows: a later change only means a rebuild
    funds, info = _fam.snapshot()
    st = _fam.status()
    base = {"ticker": ticker, "partial": st["state"] == "loading",
            "progress": {"done": st["done"], "total": st["total"], "failed": info.get("failed", 0)}}
    if _fam_index[0][0] != k:                                   # names are matched once per change, not once per stock page
        _fam_index[0] = (k, by_issuer([r for f in funds for r in f["rows"]]))
    cusip, why = cusip_for(ticker.upper().replace(".", "-"), co[0], co[1], _fam_index[0][1])
    holders = []
    for f in funds:
        r = next((r for r in f["rows"] if r["cusip"] == cusip), None) if cusip else None
        if r:
            holders.append({"cik": f["cik"], "name": f["name"], "period": f["period"], "filed": f["filed"], "url": f["url"],
                            **{k: r[k] for k in ("value", "shares", "weight", "change", "change_pct", "split")}})
    holders.sort(key=lambda h: -h["value"])
    return {**base, "cusip": cusip, "holders": holders, "unmatched": why or None}
