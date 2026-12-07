"""A company's SEC filing list, for the research tools (redflags, tape's earnings day, insiders). Every request goes
through the SEC gate in disclosures/sec.py (the user's own contact, at most 8 requests a second); without a contact
the callers say "needs SEC contact" and label nothing. Kept in memory only."""
from __future__ import annotations

import datetime as dt
import threading
from typing import Any, Callable, Optional

ARCHIVE = "https://www.sec.gov/Archives/edgar/data"
_flights: dict[str, threading.Lock] = {}
_flights_lock = threading.Lock()


def _once(key: str, fn: Callable[[], Any]) -> Any:
    """One fetch per key at a time: `brief` asks for the same filing list from tape, health, redflags and the insider
    signal at once; the first caller fetches (into sec's memory cache), the others wait and then read that cache,
    instead of each spending a slot of the SEC gate on the same (large) document."""
    with _flights_lock:
        lock = _flights.setdefault(key, threading.Lock())
    with lock:
        return fn()


def ua(settings: Optional[dict] = None) -> str:
    """The SEC User-Agent from Settings; raises sec.NeedsContact without one."""
    from ..disclosures import sec
    if settings is None:
        from .. import config
        from ..db import DB
        from ..settings import get_settings
        db = DB(config.db_path())
        try:
            settings = get_settings(db)
        finally:
            db.close()
    return sec.user_agent(settings)


def _rows(block: dict, cik: int) -> list[dict]:
    n = len(block.get("form") or [])
    col = lambda k: block.get(k) or [""] * n          # noqa: E731
    out = []
    for i in range(n):
        acc = col("accessionNumber")[i]
        base = f"{ARCHIVE}/{cik}/{acc.replace('-', '')}"
        out.append({"form": col("form")[i], "filed": col("filingDate")[i], "report": col("reportDate")[i] or None,
                    "accepted": col("acceptanceDateTime")[i] or None, "items": col("items")[i] or None, "acc": acc,
                    "url": f"{base}/{col('primaryDocument')[i]}", "index": f"{base}/{acc}-index.htm"})
    return out


def submissions(ticker: str, ua_: str) -> tuple[Optional[int], dict]:
    """(CIK, the submissions JSON) or (None, {}) when the symbol has no SEC filer (non-US listings)."""
    from ..disclosures import sec
    c = _once("tickers", lambda: sec.cik(ticker, ua_))
    if c is None:
        return None, {}
    return c, _once(f"sub:{c}", lambda: sec._cached(f"sub:{c}", lambda: sec._get(f"https://data.sec.gov/submissions/CIK{c:010d}.json", ua_)))


def filings_since(cik: int, sub: dict, ua_: str, since: dt.date, max_pages: int = 3) -> list[dict]:
    """The filings newer than `since`, newest first: the "recent" list, plus older pages when it does not reach back
    that far (large filers: at most `max_pages` more requests)."""
    from ..disclosures import sec
    f = sub.get("filings") or {}
    rows = _rows(f.get("recent") or {}, cik)
    oldest = min((r["filed"] for r in rows if r["filed"]), default="")
    pages = sorted(f.get("files") or [], key=lambda x: x.get("filingTo", ""), reverse=True)
    for p in pages[:max_pages]:
        if not oldest or oldest <= since.isoformat() or not p.get("name"):
            break
        key = f"subpage:{p['name']}"
        doc = _once(key, lambda p=p, key=key: sec._cached(key, lambda: sec._get(f"https://data.sec.gov/submissions/{p['name']}", ua_)))
        more = _rows(doc, cik)
        rows += more
        oldest = min((r["filed"] for r in more if r["filed"]), default=oldest)
    return sorted((r for r in rows if r["filed"] and r["filed"] >= since.isoformat()), key=lambda r: r["filed"], reverse=True)


def text(url: str, ua_: str) -> str:
    """A filing document as plain text (HTML tags and entities dropped)."""
    import html
    import re
    from ..disclosures import sec
    raw = sec._get(url, ua_, "text")
    s = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw)
    s = html.unescape(re.sub(r"<[^>]+>", " ", s))
    return re.sub(r"\s+", " ", s)


def sic(sub: dict) -> Optional[int]:
    try:
        return int(sub.get("sic") or 0) or None
    except (TypeError, ValueError):
        return None


def needs_contact(what: str) -> dict[str, Any]:
    from .signals import NONE, sig
    return sig(NONE, f"{what}: needs SEC contact in Settings")
