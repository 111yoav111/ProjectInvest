"""US President and executive branch: OGE Form 278-T (periodic transaction reports), read live.

Source: the U.S. Office of Government Ethics' public collection (extapps2.oge.gov), the
same API its search page uses. For the President, Vice President, cabinet and other
senior officials the PDF is posted directly; for the rest OGE asks for a request form
(OGE Form 201) and the app links to it rather than filing one.

Electronic reports (made in Integrity.gov) are read with pypdf. Scanned reports (the
President's are) have only rough machine-read text, so they are linked, not guessed.
By law (5 U.S.C. 13107) these reports may not be used for unlawful or commercial
purposes, credit ratings, or soliciting money. Read live, kept in memory for this run.
"""
from __future__ import annotations

import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor

API = "https://extapps2.oge.gov/201/Presiden.nsf/API.xsp/v3/rest"
UA = "ProjectInvest/1.0 (open-source personal portfolio app)"      # says what it is: no browser disguise
TTL = 6 * 3600
TX = {"purchase": "buy", "sale": "sell", "sale (partial)": "sell (partial)", "exchange": "exchange"}
_AMT = r"(?:Over \$[\d,]+|\$[\d,]+ - \$[\d,]+|\$[\d,]+ -|\$[\d,]+)"
_ROW = re.compile(r"^(?P<n>\d+)\s+(?P<asset>.+?)\s+(?P<tx>Purchase|Sale \(Partial\)|Sale|Exchange)\s+(?P<date>\d{2}/\d{2}/\d{4})\s+"
                  r"(?P<late>Yes|No)\s+(?P<amount>" + _AMT + r"(?:\s*\$[\d,]+)?)\s*$", re.S)
_TICK = re.compile(r"\(([A-Z][A-Z.\-]{0,5})\)(?=[^()]*$)")     # the last "(TICKER)" in the name

_lock = threading.Lock()
_index: dict[str, tuple[float, list[dict]]] = {}
_reports: dict[str, dict] = {}
_reader: list = []                       # one kept-alive pool for the reports: no new TLS handshake per PDF


def _iso(d: str) -> str:
    m = re.match(r"(\d{1,2})/(\d{1,2})/(\d{4})", d)
    return f"{m[3]}-{int(m[1]):02d}-{int(m[2]):02d}" if m else d


def _http(**kw):
    import httpx
    return httpx.Client(headers={"User-Agent": UA}, timeout=60, follow_redirects=True, **kw)


def _reports_client():
    import httpx
    with _lock:
        if not _reader:                    # as many connections as stream() reads at once (OGE resets above ~4)
            _reader.append(_http(limits=httpx.Limits(max_connections=3, max_keepalive_connections=3)))
        return _reader[0]


def parse_rows(data: list[dict]) -> list[dict]:
    """API rows -> filings. `direct` is True when the PDF is posted; otherwise `url` is OGE's request form."""
    out = []
    for r in data:
        m = re.search(r"href='([^']+)'", r.get("type") or "")
        label = re.sub(r"<[^>]+>", "", r.get("type") or "").replace("(Request this Document)", "").strip()
        name = " ".join((r.get("name") or "").split())
        last, _, first = name.partition(",")
        out.append({"name": f"{first.strip()} {last.strip()}".strip(), "sort_name": name, "title": (r.get("title") or "").strip(),
                    "agency": (r.get("agency") or "").strip(), "filed": (r.get("docDate") or "")[:10], "kind": label,
                    "url": m[1].replace("\\/", "/") if m else None, "direct": bool(m and "$FILE" in m[1])})
    return out


def index(query: str = "Transaction") -> list[dict]:
    """Every filing matching `query` in OGE's collection ("Transaction" = all 278-Ts, ~5,000), newest first."""
    with _lock:
        hit = _index.get(query)
    if hit and time.time() - hit[0] < TTL:
        return hit[1]
    with _http() as c:
        def page(start: int) -> dict:
            for i in range(4):
                try:
                    return c.get(API, params={"draw": 1, "start": start, "length": 100, "search[value]": query}).json()
                except Exception:
                    time.sleep(1 + i)
            raise ConnectionError("OGE did not answer")
        first = page(0)
        total = int(first.get("recordsFiltered") or 0)
        with ThreadPoolExecutor(3) as ex:                 # OGE resets connections above ~4 at once
            rest = list(ex.map(page, range(100, total, 100)))
    rows = parse_rows([r for p in [first, *rest] for r in p.get("data") or []])
    rows.sort(key=lambda r: r["filed"], reverse=True)
    with _lock:
        _index[query] = (time.time(), rows)
    return rows


def parse_278t(text: str) -> dict:
    """Text of one 278-T -> {"electronic": bool, "trades": [...]}. Scanned reports return electronic=False."""
    if "Integrity.gov" not in text and "Integrity" not in text:
        return {"electronic": False, "trades": []}
    lines = [ln.strip() for ln in text.replace("\x00", "").splitlines()]
    rows: list[str] = []
    notes: dict[int, str] = {}
    in_table = False
    for ln in lines:
        e = re.match(r"^Transactions (\d+) (.+)$", ln)
        if e:
            notes[int(e[1])] = e[2]
            in_table = False
            continue
        if ln.startswith("PART # ENDNOTE"):
            in_table = False
            continue
        if re.match(r"^# DESCRIPTION", ln):
            in_table = True
            continue
        if not in_table or not ln:
            continue
        if re.search(r" - Page \d+$", ln) or ln in ("RECEIVED OVER", "30 DAYS AGO", "AMOUNT") or ln.startswith("5 U.S.C."):
            if ln.startswith("5 U.S.C."):
                in_table = False
            continue
        done = bool(rows) and _ROW.match(rows[-1]) is not None
        if re.match(r"^\d+\s+\S", ln) and (not rows or done):
            rows.append(ln)
        elif rows and (not done or (rows[-1].endswith("-") and re.fullmatch(r"\$[\d,]+", ln))):
            rows[-1] += " " + ln          # a wrapped name or amount; page text after a complete row is not part of it
    trades = []
    for r in rows:
        m = _ROW.match(" ".join(r.split()))
        if not m:
            continue
        nums = [int(x.replace(",", "")) for x in re.findall(r"\$([\d,]+)", m["amount"])]
        over = m["amount"].startswith("Over")
        asset = " ".join(re.sub(r"\bSee Endnote\b", "", m["asset"]).split())
        t = _TICK.search(asset)
        trades.append({"asset": asset, "ticker": t[1] if t else None, "tx": TX.get(m["tx"].lower(), m["tx"].lower()),
                       "date": _iso(m["date"]), "notified_late": m["late"] == "Yes", "amount": " ".join(m["amount"].split()),
                       "amount_min": nums[0] if nums else None, "amount_max": None if over or len(nums) < 2 else nums[1],
                       "type": "stock" if t else "other", "owner": None, "comment": notes.get(int(m["n"])), "n": int(m["n"])})
    seen = {t.pop("n") for t in trades}
    return {"electronic": True, "trades": trades, "unread_rows": len(set(range(1, max(seen, default=0) + 1)) - seen)}


def read(url: str) -> dict:
    with _lock:
        hit = _reports.get(url)
    if hit is not None:
        return hit
    from . import pdftext
    b = b""
    c = _reports_client()
    for i in range(4):                         # OGE resets connections when asked too fast: back off and retry
        try:
            r = c.get(url)
            r.raise_for_status()
            b = r.content
            break
        except Exception:
            if i == 3:
                raise
            time.sleep(2 * (i + 1))
    r = parse_278t(pdftext.extract(b))
    with _lock:
        _reports[url] = r
    return r


def stream(feed, days: int = 400) -> None:
    """Trades from the directly posted 278-Ts of the last `days` days into `feed`, newest report first.

    The posted reports carry "278T" (or "278-T") in their file name, so two short searches list them in
    about a second and reading starts at once. The full list (about 50 requests) is fetched alongside: it
    adds the reports that are only released on request, and any posted report the short searches missed."""
    with _lock:
        for q in ("278T", "278-T"):
            _index.pop(q, None)                    # a refresh asks OGE for the short lists again (the full one is kept TTL)
    since = time.strftime("%Y-%m-%d", time.gmtime(time.time() - days * 86400))
    quick = {f["url"]: f for q in ("278T", "278-T") for f in index(q) if f["direct"] and f["filed"] >= since}
    direct = sorted(quick.values(), key=lambda f: f["filed"], reverse=True)
    scanned: list[dict] = []
    failed: list[dict] = []
    partial: list[dict] = []
    feed.expect(len(direct))
    feed.note(filings=len(direct), posted=len(direct), scanned=scanned, failed=failed, partial=partial,
              newest=direct[0]["filed"] if direct else None, on_request=[])
    late: list[dict] = []

    def rest() -> None:
        try:
            mine = [f for f in index() if f["filed"] >= since]
        except Exception:
            return
        late.extend(f for f in mine if f["direct"] and f["url"] not in quick)
        feed.note(filings=len({f["url"] for f in mine if f["direct"]} | set(quick)) + sum(1 for f in mine if not f["direct"]),
                  on_request=[{"name": f["name"], "title": f["title"], "agency": f["agency"], "filed": f["filed"], "source": f["url"]}
                              for f in mine if not f["direct"]][:200])
    side = threading.Thread(target=rest, daemon=True)
    side.start()

    def one(f):
        out: list[dict] = []
        try:
            r = read(f["url"])
            if not r["electronic"]:
                scanned.append({"name": f["name"], "title": f["title"], "agency": f["agency"], "filed": f["filed"], "source": f["url"]})
            else:
                if r.get("unread_rows"):
                    partial.append({"name": f["name"], "filed": f["filed"], "unread_rows": r["unread_rows"], "source": f["url"]})
                out = [{**t, "name": f["name"], "district": f["title"][:60], "agency": f["agency"], "notified": f["filed"],
                        "filed": f["filed"], "doc_id": f["url"], "source": f["url"], "chamber": "executive",
                        "date_suspect": t["date"] > f["filed"]} for t in r["trades"]]
        except Exception as e:
            failed.append({"name": f["name"], "error": type(e).__name__, "source": f["url"]})
        feed.add(out)
    with ThreadPoolExecutor(3) as ex:
        list(ex.map(one, direct))
        side.join()
        if late:                                   # posted reports the short searches did not list
            feed.expect(len(direct) + len(late))
            feed.note(posted=len(direct) + len(late))
            list(ex.map(one, late))
