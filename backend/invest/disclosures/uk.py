"""UK House of Commons: Register of Members' Financial Interests, category 7 "Shareholdings".

Official API (interests-api.parliament.uk), read live and kept in memory for a few hours.
The UK publishes holdings (shares above GBP 70,000 or 15% of a company), not individual trades.
"""
from __future__ import annotations

import threading
import time
from typing import Any

API = "https://interests-api.parliament.uk/api/v1/Interests"
SHAREHOLDINGS = 8
TTL = 6 * 3600
_lock = threading.Lock()
_cache: tuple[float, list[dict]] | None = None


def _field(fields: list[dict], name: str) -> Any:
    for f in fields or []:
        if f.get("name") == name:
            return f.get("value")
    return None


def cached() -> list[dict] | None:
    """The holdings if already read in this run (no network)."""
    with _lock:
        return _cache[1] if _cache and time.time() - _cache[0] < TTL else None


def shareholdings() -> list[dict]:
    global _cache
    with _lock:
        if _cache and time.time() - _cache[0] < TTL:
            return _cache[1]
    import httpx
    from concurrent.futures import ThreadPoolExecutor

    def page(skip: int) -> dict:
        r = httpx.get(API, params={"CategoryId": SHAREHOLDINGS, "Take": 20, "Skip": skip}, timeout=40)
        r.raise_for_status()
        return r.json()
    # The API serves 20 per request and each takes ~3 s: read the first, then all the others at once.
    first = page(0)
    total = first.get("totalResults") or 0
    with ThreadPoolExecutor(8) as ex:
        pages = [first, *ex.map(page, range(20, total, 20))]
    out = []
    for j in pages:
        for it in j.get("items") or []:
            m, f = it.get("member") or {}, it.get("fields") or []
            out.append({"name": m.get("nameDisplayAs"), "party": m.get("party"), "constituency": m.get("memberFrom"),
                        "company": _field(f, "OrganisationName") or it.get("summary"), "business": _field(f, "OrganisationDescription"),
                        "threshold": _field(f, "ShareholdingThreshold"), "since": _field(f, "RegistrableDate"),
                        "ended": _field(f, "EndDate"), "held_for": _field(f, "HeldOnBehalfOf"),
                        "registered": it.get("registrationDate"),
                        "source": f"https://interests-api.parliament.uk/api/v1/Interests/{it.get('id')}"})
    out.sort(key=lambda x: x.get("registered") or "", reverse=True)
    with _lock:
        _cache = (time.time(), out)
    return out
