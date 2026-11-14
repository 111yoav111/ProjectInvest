"""European Parliament: MEPs and their declarations of private interests.

The EU publishes holdings (shares in companies, with a description), not trades, once
per term and when they change. Members come from the Parliament's open-data API
(data.europarl.europa.eu). The declarations are PDFs on www.europarl.europa.eu: the
holdings part is shown as written there (the form is free text), with the link.

www.europarl.europa.eu refuses some networks (cloud servers); then the app says so
and links the page instead. Read live, kept in memory for this run.
"""
from __future__ import annotations

import io
import re
import threading
import time
import unicodedata
from typing import Optional

API = "https://data.europarl.europa.eu/api/v2"
SITE = "https://www.europarl.europa.eu"
UA = "Mozilla/5.0"
TTL = 6 * 3600
# The section of the declaration form on company holdings, and the start of the next section.
_HOLDINGS = re.compile(r"holdings?\s+in\s+any\s+company|participation\s+in\s+(?:the\s+)?capital|shareholding", re.I)
_NEXT = re.compile(r"^\s*(?:\(?[a-z]\)|[A-H]\.|\d+\.)\s+[A-Z]", re.M)

_lock = threading.Lock()
_meps: tuple[float, list[dict]] = (0.0, [])
_decl: dict[str, dict] = {}


def _client():
    import httpx
    return httpx.Client(headers={"User-Agent": UA}, timeout=30, follow_redirects=True)


def _slug(name: str) -> str:
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    return re.sub(r"[^A-Za-z]+", "_", s).strip("_").upper()


def parse_meps(data: list[dict]) -> list[dict]:
    out = []
    for m in data:
        mid = str(m.get("identifier") or "")
        name = f"{m.get('givenName', '')} {m.get('familyName', '')}".strip() or m.get("label") or ""
        if not mid:
            continue
        out.append({"id": mid, "name": " ".join(name.split()), "country": m.get("api:country-of-representation"),
                    "group": m.get("api:political-group"),
                    "page": f"{SITE}/meps/en/{mid}/{_slug(m.get('label') or name)}/declarations"})
    return out


def meps() -> list[dict]:
    """Every sitting MEP (about 720)."""
    global _meps
    with _lock:
        if time.time() - _meps[0] < TTL and _meps[1]:
            return _meps[1]
    with _client() as c:
        rows, off = [], 0
        while True:
            j = c.get(f"{API}/meps/show-current", params={"format": "application/ld+json", "offset": off, "limit": 500}).json()
            page = j.get("data") or []
            rows += page
            if len(page) < 500:
                break
            off += 500
    out = parse_meps(rows)
    with _lock:
        _meps = (time.time(), out)
    return out


def declaration_links(page_html: str) -> list[dict]:
    """PDF links on an MEP's declarations page, newest first as the page lists them."""
    out = []
    for m in re.finditer(r'href="(?P<u>[^"]+\.pdf)"[^>]*>(?P<t>[\s\S]{0,300}?)</a>', page_html):
        u = m["u"] if m["u"].startswith("http") else SITE + m["u"]
        title = " ".join(re.sub(r"<[^>]+>", " ", m["t"]).split())
        if "mepdif" in u or "DPI" in u or "private interests" in title.lower() or "DFI" in u:
            out.append({"url": u, "title": title or u.rsplit("/", 1)[-1]})
    seen, uniq = set(), []
    for d in out:
        if d["url"] not in seen:
            seen.add(d["url"])
            uniq.append(d)
    return uniq


def holdings_text(text: str, limit: int = 1500) -> Optional[str]:
    """The holdings section of a declaration, as written (None when the form has no such section)."""
    m = _HOLDINGS.search(text)
    if not m:
        return None
    rest = text[m.start():]
    nxt = _NEXT.search(rest, 40)
    part = rest[: nxt.start()] if nxt else rest[:limit]
    return " ".join(part.split())[:limit]


def member(query: str) -> dict:
    """MEPs matching `query`, and for the first few, their latest declaration's holdings section."""
    q = _slug(query).replace("_", " ")
    found = [m for m in meps() if q and q in _slug(m["name"]).replace("_", " ")][:8]
    out, blocked = [], False
    with _client() as c:
        for m in found[:3]:
            with _lock:
                hit = _decl.get(m["id"])
            if hit is None:
                hit = {"links": [], "holdings": None, "error": None}
                try:
                    r = c.get(m["page"])
                    if r.status_code == 403:
                        blocked, hit["error"] = True, "europarl.europa.eu refused this network: open the page to read it"
                    else:
                        hit["links"] = declaration_links(r.text)[:5]
                        if hit["links"]:
                            import pypdf
                            pdf = c.get(hit["links"][0]["url"]).content
                            text = "\n".join(p.extract_text() or "" for p in pypdf.PdfReader(io.BytesIO(pdf)).pages)
                            hit["holdings"] = holdings_text(text)
                except Exception as e:
                    hit["error"] = f"{type(e).__name__}"
                if not hit["error"]:
                    with _lock:
                        _decl[m["id"]] = hit
            out.append({**m, **hit})
    return {"query": query, "members": out + [{**m, "links": [], "holdings": None, "error": None} for m in found[3:]],
            "blocked": blocked, "source": "European Parliament (open data API, declarations of private interests)",
            "note": "MEPs declare holdings (and their value bands), not individual trades."}
