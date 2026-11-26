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
FAMOUS = ["berkshire hathaway", "buffett", "icahn", "pershing square", "ackman", "elliott investment", "elliott associates",
          "third point", "trian", "valueact", "starboard value", "scion asset", "burry", "duquesne", "druckenmiller",
          "appaloosa", "tepper", "soros fund", "bridgewater", "baupost", "greenlight capital", "einhorn", "tiger global",
          "coatue", "ark investment", "saba capital", "jana partners", "cevian", "carl c. icahn", "carl icahn",
          "ken griffin", "citadel advisors", "renaissance technologies", "d. e. shaw", "two sigma", "point72", "cohen steven",
          "loeb daniel", "peltz", "dalio", "gates foundation", "melinda", "bezos", "musk elon", "zuckerberg", "huang jen"]
# Suggestions for the big-investor search (what to type: the name they file 13F under).
SUGGEST = ["Berkshire Hathaway", "Pershing Square", "Scion Asset Management", "Duquesne Family Office", "Appaloosa",
           "Bridgewater Associates", "Baupost Group", "Third Point", "Tiger Global", "ARK Investment Management",
           "Soros Fund Management", "Icahn"]

_lock = threading.Lock()
_f4: dict[str, list[dict]] = {}              # whale rows per Form 4 accession number (a filing never changes)
_feed = Feed("whales")
_13f: dict[str, list[dict]] = {}             # 13F holdings per accession number


def famous(name: str) -> bool:
    n = name.lower()
    return any(f in n for f in FAMOUS)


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
    """One Form 4 -> its open-market buys and its open-market sells (code P / S), each summed into one row, when worth
    at least `min_value`. Awards, option exercises, gifts and tax withholding are not trades and are left out."""
    rows = sec.parse_form4(xml, url)
    ticker, company = _issuer(xml)
    out = []
    for side, code in (("buy", "P"), ("sell", "S")):
        txs = [r for r in rows if r["code"] == code and r["value"]]
        value = sum(r["value"] for r in txs)
        if not txs or value < min_value:
            continue
        shares = sum(r["shares"] or 0 for r in txs)
        out.append({"kind": "trade", "side": side, "who": txs[0]["name"], "role": txs[0]["role"], "famous": famous(txs[0]["name"]),
                    "ticker": ticker, "company": company, "value": round(value, 2), "shares": shares,
                    "price": round(value / shares, 4) if shares else None, "date": max(r["date"] for r in txs), "filed": filed,
                    "plan": any(r["planned_10b5_1"] for r in txs), "url": url})
    return out


_NAME = re.compile(r"^(.*?)\s*(?:\(([^()]*)\)\s*)?\(CIK (\d+)\)\s*$")


def split_name(display: str) -> tuple[str, Optional[str], Optional[int]]:
    """"NVIDIA CORP  (NVDA)  (CIK 0001045810)" -> ("NVIDIA CORP", "NVDA", 1045810); a person has no ticker."""
    m = _NAME.match(display.strip())
    if not m:
        return display.strip(), None, None
    tick = (m.group(2) or "").split(",")[0].strip() or None
    return m.group(1).strip(), tick, int(m.group(3))


def stake_row(h: dict) -> Optional[dict]:
    """A Schedule 13D / 13G hit -> who filed, about which listed company. The company is the name with a ticker."""
    s = h.get("_source") or {}
    form = str(s.get("form") or "")
    names = [split_name(x) for x in s.get("display_names") or []]
    co = next((n for n in names if n[1]), None)
    if not co:
        return None
    filers = [n[0] for n in names if n is not co]
    if not filers:
        return None
    adsh = s.get("adsh") or str(h.get("_id", "")).split(":")[0]
    who = ", ".join(f.title() for f in filers[:3]) + (f" and {len(filers) - 3} more" if len(filers) > 3 else "")
    return {"kind": "stake", "form": "13D" if "13D" in form else "13G", "amended": form.endswith("/A"), "who": who,
            "famous": any(famous(f) for f in filers), "ticker": co[1], "company": co[0].title(), "filed": s.get("file_date") or "",
            "date": s.get("file_date") or "", "url": _index_url(co[2] or 0, adsh)}


def _read(feed: Feed, ua: str, days: list[str]) -> None:
    """Newest first: each day's 5% stakes (no file to open), then its Form 4s (each opened once per run; a refresh
    opens only the filings that are new since the last read)."""
    keep: set[str] = set()
    for day in days:
        seen: set[str] = set()
        start, total = 0, 1
        while start < total:
            total, hs = _search(ua, STAKE_FORMS, day, start)
            rows = []
            for h in hs:
                adsh = (h.get("_source") or {}).get("adsh") or str(h.get("_id", "")).split(":")[0]
                if adsh in seen:
                    continue
                seen.add(adsh)
                r = stake_row(h)
                if r:
                    rows.append(r)
            feed.add(rows, 0)
            start += len(hs) or total
        start, total = 0, 1
        while start < total:
            total, hs = _search(ua, ["4"], day, start)
            todo = []
            for h in hs:
                s, file = h.get("_source") or {}, str(h.get("_id", ""))
                adsh, name = file.split(":")[0], file.split(":", 1)[-1]
                ciks = s.get("ciks") or []
                if s.get("form") != "4" or not name.lower().endswith(".xml") or not ciks or adsh in seen:
                    continue
                seen.add(adsh)
                todo.append((adsh, name, int(ciks[-1]), s.get("file_date") or day))     # the company is the last filer
            keep.update(t[0] for t in todo)
            feed.expect(feed.total + len(todo))

            def one(t):
                adsh, name, cik, filed = t
                with _lock:
                    hit = _f4.get(adsh)
                if hit is None:
                    try:
                        xml = sec._get(f"https://www.sec.gov/Archives/edgar/data/{cik}/{adsh.replace('-', '')}/{name}", ua, "text")
                        hit = whale_rows(xml, _index_url(cik, adsh), filed)
                    except sec.NeedsContact:
                        raise
                    except Exception:
                        return []                   # one unreadable filing never stops the rest (it is asked again next read)
                    with _lock:
                        _f4[adsh] = hit
                return hit
            with ThreadPoolExecutor(6) as ex:
                for rows in ex.map(one, todo):
                    feed.add(rows)
            start += len(hs) or total
    with _lock:                                     # forget filings that left the window (memory stays small)
        for k in [k for k in _f4 if k not in keep]:
            del _f4[k]


def warm(settings: dict) -> None:
    """Start reading the whale filings early (when the Insiders page opens), so the tab is filled when it is shown."""
    try:
        whales(settings)
    except sec.NeedsContact:
        pass


def whales(settings: dict, days: int = 2) -> dict:
    """The latest whale filings (read in the background; rows arrive as they are found)."""
    ua = sec.user_agent(settings)
    stale = _feed.state in ("idle", "error") or (_feed.state == "ready" and time.time() - _feed.loaded_at > REFRESH)
    if stale:
        _feed.start(lambda f: _read(f, ua, business_days(ny_today(), days)))
    with _feed.lock:
        rows = list(_feed.rows)
        st = {"state": _feed.state, "done": _feed.done, "total": _feed.total, "error": _feed.error, "loaded_at": _feed.loaded_at}
    key = lambda r: (r["filed"], r.get("value") or 0)
    rows.sort(key=key, reverse=True)
    return {"rows": rows, "partial": st["state"] == "loading", "progress": st, "min_value": MIN_VALUE,
            "source": "https://www.sec.gov/edgar/search/", "famous": FAMOUS}


# ------------------------------------------------------------------ big investors (Form 13F)
def _strip(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def parse_13f(xml: str, dollars: bool = True) -> list[dict]:
    """A 13F information table -> one row per security (summed when listed several times: several managers or
    discretion types), options apart. `dollars`: filings from 2023 report values in dollars, older ones in thousands."""
    root = ET.fromstring(xml)
    agg: dict[tuple[str, str], dict] = {}
    for el in root.iter():
        if _strip(el.tag) != "infoTable":
            continue
        f = {_strip(c.tag): c for c in el}
        sh = {_strip(c.tag): (c.text or "").strip() for c in f.get("shrsOrPrnAmt", [])}
        text = lambda k: (f[k].text or "").strip() if k in f and f[k].text else ""
        cusip, pc = text("cusip").upper(), text("putCall").title()
        try:
            value = float(text("value") or 0) * (1 if dollars else 1000)
            shares = float(sh.get("sshPrnamt") or 0)
        except ValueError:
            continue
        r = agg.setdefault((cusip, pc), {"name": text("nameOfIssuer").title(), "class": text("titleOfClass"), "cusip": cusip,
                                         "value": 0.0, "shares": 0.0, "unit": sh.get("sshPrnamtType") or "SH", "put_call": pc or None})
        r["value"] += value
        r["shares"] += shares
    return list(agg.values())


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
        elif r["shares"] > p["shares"]:
            kind = "added"
        elif r["shares"] < p["shares"]:
            kind = "reduced"
        else:
            kind = "same"
        out.append({**r, "change": kind, "shares_before": p["shares"] if p else None,
                    "change_pct": round((r["shares"] / p["shares"] - 1) * 100, 1) if p and p["shares"] else None})
    held = {r["cusip"] for r in now if not r["put_call"]}
    gone = [{**p, "change": "sold out"} for c, p in prev.items() if c not in held]
    return out, sorted(gone, key=lambda x: -x["value"])


def fund_search(q: str, settings: dict) -> dict:
    """13F filers whose reports mention the name (the SEC's full-text search), grouped by filer."""
    ua = sec.user_agent(settings)
    url = f"{EFTS}?q={quote(chr(34) + q.strip() + chr(34))}&forms=13F-HR"
    _, hs = hits(sec._cached(f"fs:{q.lower()}", lambda: sec._get(url, ua)))
    out: dict[int, dict] = {}
    for h in hs:
        s = h.get("_source") or {}
        for disp in (s.get("display_names") or [])[:1]:
            name, _, cik = split_name(disp)
            if cik and cik not in out:
                out[cik] = {"cik": cik, "name": name.title(), "last_filed": s.get("file_date")}
    ql = q.lower().split()
    rows = sorted(out.values(), key=lambda r: (not all(w in r["name"].lower() for w in ql), r["name"]))
    return {"query": q, "matches": rows[:12], "suggest": SUGGEST}


def _holdings(cik: int, adsh: str, filed: str, ua: str) -> list[dict]:
    with _lock:
        if adsh in _13f:
            return _13f[adsh]
    base = f"https://www.sec.gov/Archives/edgar/data/{cik}/{adsh.replace('-', '')}"
    items = sec._get(f"{base}/index.json", ua)["directory"]["item"]
    xmls = [i["name"] for i in items if i["name"].lower().endswith(".xml") and i["name"].lower() != "primary_doc.xml"]
    if not xmls:
        raise RuntimeError("this 13F has no information table")
    rows = parse_13f(sec._get(f"{base}/{xmls[0]}", ua, "text"), dollars=filed >= "2023-01-03")
    with _lock:
        _13f[adsh] = rows
    return rows


def fund(cik: int, settings: dict) -> dict:
    """A filer's latest 13F holdings (by value, with weights) and the changes since its previous 13F."""
    ua = sec.user_agent(settings)
    sub = sec._cached(f"sub:{cik}", lambda: sec._get(f"https://data.sec.gov/submissions/CIK{cik:010d}.json", ua))
    r = sub["filings"]["recent"]
    reports = [(r["accessionNumber"][i], r["filingDate"][i], r["reportDate"][i]) for i in range(len(r["form"])) if r["form"][i] == "13F-HR"]
    amended = [r["filingDate"][i] for i in range(len(r["form"])) if r["form"][i] == "13F-HR/A"]
    if not reports:
        raise KeyError(f"{sub.get('name') or cik} has no 13F holdings report")
    latest = reports[0]
    with ThreadPoolExecutor(2) as ex:
        futs = [ex.submit(_holdings, cik, a, f, ua) for a, f, _ in reports[:2]]
        now = futs[0].result()
        before = futs[1].result() if len(futs) > 1 else []
    rows, gone = changes(now, before)
    total = sum(x["value"] for x in rows if not x["put_call"])
    for x in rows:
        x["weight"] = round(x["value"] / total * 100, 2) if total and not x["put_call"] else None
    rows.sort(key=lambda x: (x["put_call"] is not None, -x["value"]))
    return {"cik": cik, "name": (sub.get("name") or "").title(), "period": latest[2], "filed": latest[1],
            "previous_period": reports[1][2] if len(reports) > 1 else None, "total": total,
            "holdings": rows, "sold_out": gone, "amended_since": [d for d in amended if d > latest[1]],
            "url": _index_url(cik, latest[0]),
            "note": "Form 13F: US-listed holdings at the quarter's end, filed up to 45 days later. Long positions; options listed apart."}
