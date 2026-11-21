"""A second source for the reports the app cannot read itself: kadoa's open STOCK Act dataset.

kadoa.com publishes the latest ~5,000 disclosed trades (about three months) as an open dataset,
refreshed daily: https://github.com/kadoa-org/congress-trading-monitor (MIT). It is parsed from the
same official filings, including the ones this app does not read itself:
  - scanned paper House reports, and the President's scanned 278-T reports (image only),
  - Senate reports (the Senate site refuses some networks).
Only those rows are taken from it, each marked as coming through this dataset and linked to the
official PDF; everything the app reads itself still comes from the official site. Kept in memory.
"""
from __future__ import annotations

import re
import threading
import time
from typing import Any, Optional

URL = "https://raw.githubusercontent.com/kadoa-org/congress-trading-monitor/main/public/data/trades.json"
UA = "ProjectInvest/1.0 (open-source personal portfolio app)"
TTL = 3 * 3600                     # the dataset is refreshed once a day
VIA = "kadoa open dataset"
TX = {"purchase": "buy", "sale (full)": "sell", "sale": "sell", "sale (partial)": "sell (partial)", "exchange": "exchange"}
OWNER = {None: "self", "self": "self", "sp": "spouse", "spouse": "spouse", "jt": "joint", "joint": "joint",
         "dc": "dependent child", "child": "dependent child", "dependent child": "dependent child"}
TYPES = {"st": "stock", "stock": "stock", "op": "option", "stock option": "option", "ef": "ETF", "gs": "government security",
         "municipal security": "government security", "cs": "corporate bond", "corporate bond": "corporate bond", "hn": "hedge fund",
         "ot": "other", "other": "other", "ct": "crypto", "cryptocurrency": "crypto"}

_lock = threading.Lock()
_cache: dict[str, Any] = {"at": 0.0, "rows": None, "error": None, "busy": False}


def _ticker(r: dict) -> Optional[str]:
    t = (r.get("ticker") or "").strip().upper()
    if t and re.fullmatch(r"[A-Z][A-Z0-9.\-]{0,6}", t):
        return t
    m = re.search(r"\(([A-Z][A-Z.\-]{0,5})\)\s*$", r.get("asset_name") or "")
    return m[1] if m else None


def to_row(r: dict) -> Optional[dict]:
    """One dataset row in this app's row format (None when it lacks what a trade needs)."""
    date, filed = (r.get("transaction_date") or "")[:10], (r.get("filing_date") or "")[:10]
    tx = TX.get((r.get("transaction_type") or "").strip().lower())
    if not (re.fullmatch(r"\d{4}-\d{2}-\d{2}", date) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", filed) and tx):
        return None
    src = r.get("source_id") or ""
    chamber = "senate" if src == "senate_efd" else "executive" if src == "oge_executive" else "house"
    office = r.get("office") or ""
    d = re.search(r"\b([A-Z]{2})-(\d{2}|AL)\b", office)
    district = (f"{d[1]}{d[2] if d[2] != 'AL' else '00'}" if d else None) if chamber == "house" \
        else "Senate" if chamber == "senate" else (office.split("·")[0].strip() or r.get("agency") or "")[:60]
    name = " ".join(str(r.get("filer_name") or "").replace('"', "").split())
    ticker = _ticker(r)
    lo, hi = r.get("amount_range_low"), r.get("amount_range_high")
    kind = TYPES.get(str(r.get("asset_type") or "").strip().lower()) or ("stock" if ticker else "other")
    return {"name": name, "last": name.split()[-1] if name else "", "district": district, "agency": r.get("agency"),
            "asset": (r.get("asset_name") or "").strip(), "ticker": ticker, "type": kind, "tx": tx, "date": date,
            "notified": filed, "filed": filed, "owner": OWNER.get((r.get("owner") or "").strip().lower() or None, "self"),
            "amount": r.get("amount_range_label") or "", "amount_min": int(lo) if lo else None,
            "amount_max": int(hi) if hi and (not lo or hi > lo) else None, "source": r.get("doc_url") or "",
            "doc_id": r.get("doc_url") or r.get("id"), "chamber": chamber, "date_suspect": date > filed,
            "comment": r.get("comment"), "notified_late": bool(r.get("notification_received_over_30d")) if chamber == "executive" else None,
            "via": VIA}


def _load() -> None:
    import httpx
    try:
        r = httpx.get(URL, headers={"User-Agent": UA}, timeout=60, follow_redirects=True)
        r.raise_for_status()
        rows = [x for x in (to_row(t) for t in r.json() if isinstance(t, dict)) if x]
        with _lock:
            _cache.update(rows=rows, at=time.time(), error=None)
    except Exception as e:
        with _lock:
            _cache.update(error=f"{type(e).__name__}: {str(e)[:120]}", at=time.time())
    finally:
        with _lock:
            _cache["busy"] = False


def _refresh_if_stale() -> None:
    """Starts a background re-read when the copy in memory is old (call with _lock held)."""
    stale = time.time() - _cache["at"] > (TTL if _cache["rows"] is not None else 300)
    if stale and not _cache["busy"]:
        _cache["busy"] = True
        threading.Thread(target=_load, daemon=True).start()


def version() -> tuple:
    """Changes when the dataset is (re)loaded, so callers can cache what they build from it. Like rows(), it
    starts a background re-read when the copy is old."""
    with _lock:
        _refresh_if_stale()
        return (_cache["at"], id(_cache["rows"]))


def rows() -> list[dict]:
    """The dataset rows read so far (an empty list while the first read runs); refreshes in the background."""
    with _lock:
        _refresh_if_stale()
        return list(_cache["rows"] or [])


def status() -> dict:
    with _lock:
        return {"source": "Open dataset", "state": "loading" if _cache["busy"] and _cache["rows"] is None else
                "error" if _cache["error"] and _cache["rows"] is None else "ready",
                "done": 1 if _cache["rows"] is not None else 0, "total": 1, "error": _cache["error"] if _cache["rows"] is None else None,
                "rows": len(_cache["rows"] or []), "loaded_at": _cache["at"] or None}


def is_paper(doc: str) -> bool:
    """A scanned paper House report: its id is short and starts with 8 or 9 (…/ptr-pdfs/2026/9116403.pdf)."""
    m = re.search(r"/ptr-pdfs/\d{4}/(\d+)\.pdf$", doc or "")
    return bool(m and len(m[1]) <= 8 and m[1][0] in "89")
