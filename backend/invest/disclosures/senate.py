"""US Senate: Periodic Transaction Reports from the Senate's eFD site (efdsearch.senate.gov).

The site asks each visitor to accept its terms before searching (reports may not be
used for unlawful or commercial purposes, credit ratings, or soliciting money). This
reader only runs after the user ticks that box in Settings > Data sources, and then
accepts the terms on the user's behalf in its own session, like the site's button.

Electronic reports are HTML tables; paper reports are scanned images and are listed
with a link. Read live, kept in memory for this run only.
"""
from __future__ import annotations

import html
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from typing import Any, Optional

BASE = "https://efdsearch.senate.gov"
UA = "Mozilla/5.0"
TX = {"purchase": "buy", "sale (full)": "sell", "sale (partial)": "sell (partial)", "sale": "sell", "exchange": "exchange"}
OWNER = {"self": "self", "spouse": "spouse", "joint": "joint", "child": "dependent child", "dependent child": "dependent child"}
TYPES = {"stock": "stock", "stock option": "option", "other securities": "other", "corporate bond": "corporate bond",
         "municipal security": "government security", "non-public stock": "stock (not public)", "cryptocurrency": "crypto"}
_LINK = re.compile(r'href="(?P<href>/search/view/(?P<kind>ptr|paper)/[^"]+)"[^>]*>(?P<title>[^<]*)<')

_lock = threading.Lock()
_ptrs: dict[str, list[dict]] = {}


class NeedsTerms(RuntimeError):
    """The user has not accepted the Senate site's terms in Settings."""


def accepted(settings: Optional[dict]) -> bool:
    return bool(((settings or {}).get("sources") or {}).get("senate_terms_accepted"))


class _Table(HTMLParser):
    """Rows of the first <tbody> as lists of cell text; a ticker link keeps its text."""

    def __init__(self) -> None:
        super().__init__()
        self.rows: list[list[str]] = []
        self._in_body = self._in_cell = False
        self._row: Optional[list[str]] = None
        self._buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: Any) -> None:
        if tag == "tbody":
            self._in_body = True
        elif self._in_body and tag == "tr":
            self._row = []
        elif self._row is not None and tag == "td":
            self._in_cell, self._buf = True, []

    def handle_endtag(self, tag: str) -> None:
        if tag == "td" and self._in_cell and self._row is not None:
            self._row.append(" ".join("".join(self._buf).split()))
            self._in_cell = False
        elif tag == "tr" and self._row is not None:
            if self._row:
                self.rows.append(self._row)
            self._row = None
        elif tag == "tbody":
            self._in_body = False

    def handle_data(self, data: str) -> None:
        if self._in_cell:
            self._buf.append(data)


def _iso(d: str) -> str:
    m = re.match(r"(\d{1,2})/(\d{1,2})/(\d{4})", d.strip())
    return f"{m[3]}-{int(m[1]):02d}-{int(m[2]):02d}" if m else d.strip()


def _amount(s: str) -> tuple[Optional[int], Optional[int]]:
    nums = [int(x.replace(",", "")) for x in re.findall(r"\$([\d,]+)", s)]
    if not nums:
        return None, None
    return (nums[0], None) if "over" in s.lower() or len(nums) == 1 else (nums[0], nums[1])


def parse_ptr(page: str) -> list[dict]:
    """One electronic Senate PTR page -> trades. Columns: #, date, owner, ticker, asset, asset type, type, amount, comment."""
    t = _Table()
    t.feed(page)
    out = []
    for r in t.rows:
        if len(r) < 8:
            continue
        _, date, owner, tick, asset, kind, tx, amount = r[:8]
        lo, hi = _amount(amount)
        tick = tick.strip()
        out.append({"date": _iso(date), "owner": OWNER.get(owner.strip().lower(), owner.strip().lower() or "self"),
                    "ticker": tick.upper() if tick and tick != "--" and re.fullmatch(r"[A-Za-z.\-]{1,6}", tick) else None,
                    "asset": html.unescape(asset), "type": TYPES.get(kind.strip().lower(), kind.strip().lower() or "other"),
                    "tx": TX.get(tx.strip().lower(), tx.strip().lower()), "amount": amount, "amount_min": lo, "amount_max": hi,
                    "comment": (r[8] if len(r) > 8 and r[8] != "--" else None)})
    return out


def parse_results(data: list[list[str]]) -> list[dict]:
    """Search results ([first, last, office, link html, date received]) -> filings."""
    out = []
    for row in data:
        if len(row) < 5:
            continue
        first, last, office, link, received = row[:5]
        m = _LINK.search(link)
        if not m:
            continue
        name = " ".join(f"{html.unescape(first)} {html.unescape(last)}".split())
        out.append({"name": name, "last": html.unescape(last).split(",")[0].strip(), "office": html.unescape(office),
                    "url": BASE + m["href"], "paper": m["kind"] == "paper", "notified": _iso(received),
                    "title": html.unescape(m["title"]).strip()})
    return out


def _session():
    """A client that has accepted the terms (the same steps as the site's checkbox and button)."""
    import httpx
    c = httpx.Client(headers={"User-Agent": UA}, timeout=30, follow_redirects=True)
    home = c.get(f"{BASE}/search/home/").text
    tok = re.search(r'name="csrfmiddlewaretoken" value="([^"]+)"', home)
    if not tok:
        raise RuntimeError("Senate site layout changed: no terms form")
    c.post(f"{BASE}/search/home/", data={"prohibition_agreement": "1", "csrfmiddlewaretoken": tok[1]},
           headers={"Referer": f"{BASE}/search/home/"})
    return c


def trades(year: int, settings: Optional[dict]) -> dict:
    """Every Senate PTR filed in `year`, with its trades, in the House reader's row format."""
    if not accepted(settings):
        raise NeedsTerms("Accept the Senate site's terms in Settings > Data sources to read Senate reports.")
    c = _session()
    csrf = c.cookies.get("csrftoken", "")
    filings, start = [], 0
    while True:
        j = c.post(f"{BASE}/search/report/data/", headers={"X-CSRFToken": csrf, "Referer": f"{BASE}/search/"},
                   data={"start": str(start), "length": "100", "report_types": "[11]", "filer_types": "[]",
                         "submitted_start_date": f"01/01/{year} 00:00:00", "submitted_end_date": f"12/31/{year} 23:59:59",
                         "candidate_state": "", "senator_state": "", "office_id": "", "first_name": "", "last_name": "",
                         "draw": "1"}).json()
        page = parse_results(j.get("data") or [])
        filings += page
        start += 100
        if not page or start >= int(j.get("recordsTotal") or 0):
            break
        time.sleep(0.3)
    paper = [f for f in filings if f["paper"]]

    def one(f):
        with _lock:
            hit = _ptrs.get(f["url"])
        if hit is None:
            hit = parse_ptr(c.get(f["url"], headers={"Referer": f"{BASE}/search/"}).text)
            with _lock:
                _ptrs[f["url"]] = hit
        return [{**t, "name": f["name"], "last": f["last"], "district": "Senate", "notified": f["notified"], "filed": f["notified"],
                 "source": f["url"], "chamber": "senate", "date_suspect": t["date"] > f["notified"]} for t in hit]
    rows, failed = [], []
    with ThreadPoolExecutor(4) as ex:
        for f, fut in [(f, ex.submit(one, f)) for f in filings if not f["paper"]]:
            try:
                rows += fut.result()
            except Exception as e:
                failed.append({"name": f["name"], "error": type(e).__name__, "source": f["url"]})
    c.close()
    return {"filings": len(filings), "read": len(filings) - len(paper) - len(failed), "failed": failed, "trades": rows,
            "scanned_paper": [{"name": f["name"], "filed": f["notified"], "source": f["url"]} for f in paper]}
