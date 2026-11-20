"""European Parliament: MEPs and their declarations of private interests.

The EU publishes holdings (shares in companies, with a description), not trades, once
per term and when they change. Members come from the Parliament's open-data API
(data.europarl.europa.eu). The declarations are PDFs on www.europarl.europa.eu: the
holdings part is shown as written there (the form is free text), with the link.

www.europarl.europa.eu turns away Python's HTTP clients by their name but serves the
standard `curl` tool, and its robots.txt allows these pages, so they are fetched with
the system's curl (one member at a time, only when you open one). Without curl the app
links the page instead. Read live, kept in memory for this run.
"""
from __future__ import annotations

import re
import shutil
import subprocess
import threading
import time
import unicodedata

API = "https://data.europarl.europa.eu/api/v2"
SITE = "https://www.europarl.europa.eu"
UA = "ProjectInvest/1.0 (open-source personal portfolio app)"      # says what it is: no browser disguise
TTL = 6 * 3600
OK_HOSTS = ("https://www.europarl.europa.eu/", "https://data.europarl.europa.eu/")
# The form has the same lettered parts in every language: (A) past jobs, (B) paid outside work, (C) boards,
# (D) holdings in companies, (E) support from third parties, (F) other private interests, (G) more information.
_PART = re.compile(r"^\(([A-G])\)\s+\S", re.M)
_ENTRY = re.compile(r"^\d{1,2}\.\s+(\S.*)$")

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
    """The declarations of private interests linked on an MEP's page, newest first (by the date in the link text)."""
    out, seen = [], set()
    for m in re.finditer(r'href="(?P<u>[^"]+\.pdf)"[^>]*>(?P<t>[\s\S]{0,1200}?)</a>', page_html):
        u = m["u"] if m["u"].startswith("http") else SITE + m["u"]
        title = " ".join(re.sub(r"<[^>]+>", " ", m["t"]).split())
        if u in seen or not u.startswith(OK_HOSTS) or not ("/DPI/" in u or "mepdif" in u or "private interests" in title.lower()):
            continue
        seen.add(u)
        d = re.search(r"(\d{2})-(\d{2})-(\d{4})", title)
        out.append({"url": u, "title": re.sub(r"\s*\(\d+ KB\)", "", title) or "Declaration", "date": f"{d[3]}-{d[2]}-{d[1]}" if d else ""})
    out.sort(key=lambda x: x["date"], reverse=True)
    return out


class Blocked(RuntimeError):
    """The Parliament's site did not serve the page to this app."""


REDIRECT_MARK = "\n@@projectinvest-redirect@@"


def _site(url: str) -> bytes:
    """One page or PDF from the Parliament's site, with the system's curl (see the module note).
    Redirects are followed here, one at a time, and only to the Parliament's own addresses."""
    curl = shutil.which("curl")
    for _ in range(4):
        if not url.startswith(OK_HOSTS):
            raise ValueError("not a European Parliament address")
        if not curl:
            raise Blocked("the `curl` tool is not installed, and the Parliament's site refuses Python's own HTTP client")
        # The redirect target is written after a marker at the end of the output (older curl builds, such as the one
        # in early Windows 10 releases, cannot write it to stderr).
        r = subprocess.run([curl, "-sS", "--fail", "--proto", "=https", "--max-time", "40", "--max-filesize", "20000000",
                            "-w", REDIRECT_MARK + "%{redirect_url}", "--", url], capture_output=True, timeout=60)
        if r.returncode != 0:
            raise Blocked(f"the Parliament's site did not serve the page ({r.stderr.decode(errors='ignore').strip()[:80] or 'curl error'})")
        body, _, nxt = r.stdout.rpartition(REDIRECT_MARK.encode())
        nxt = nxt.decode(errors="ignore").strip()
        if not nxt:
            return body
        url = nxt
    raise Blocked("the Parliament's site redirected too many times")


def parse_declaration(text: str) -> dict:
    """A declaration of private interests -> its numbered entries per lettered part (as written, any language)."""
    marks: list[tuple[str, int, int]] = []
    for m in _PART.finditer(text):
        if m[1] not in [x[0] for x in marks]:
            marks.append((m[1], m.start(), m.end()))
    parts: dict[str, list[str]] = {}
    for k, (letter, _, end) in enumerate(marks):
        body = text[end: marks[k + 1][1] if k + 1 < len(marks) else len(text)]
        entries: list[str] = []
        for ln in (x.strip() for x in body.splitlines()):
            e = _ENTRY.match(ln)
            if e:
                entries.append(e[1])
            elif entries and ln and not re.fullmatch(r"[A-Z]{2}", ln) and not ln.isupper() and len(entries[-1]) < 400:
                entries[-1] += " " + ln           # a wrapped line of the same entry
        parts[letter] = entries
    dates = re.findall(r"\b(\d{2})/(\d{2})/(\d{4})\b", text)
    return {"found": "D" in parts and len(parts) >= 4, "past_jobs": parts.get("A"), "paid_work": parts.get("B"),
            "boards": parts.get("C"), "holdings": parts.get("D"), "other_interests": parts.get("F"),
            "declared": f"{dates[-1][2]}-{dates[-1][1]}-{dates[-1][0]}" if dates else None}


def member(query: str) -> dict:
    """MEPs matching `query`, and for the first few, what their latest declaration of private interests says."""
    from . import pdftext
    q = _slug(query).replace("_", " ")
    found = [m for m in meps() if q and q in _slug(m["name"]).replace("_", " ")][:8]
    out, blocked = [], None
    for m in found[:3]:
        with _lock:
            hit = _decl.get(m["id"])
        if hit is None:
            hit = {"links": [], "declaration": None, "error": None}
            try:
                hit["links"] = declaration_links(_site(m["page"]).decode("utf-8", "ignore"))[:5]
                if hit["links"]:
                    hit["declaration"] = parse_declaration(pdftext.extract(_site(hit["links"][0]["url"])))
            except Blocked as e:
                blocked = hit["error"] = str(e)
            except Exception as e:
                hit["error"] = f"could not read the declaration ({type(e).__name__})"
            if not hit["error"]:
                with _lock:
                    _decl[m["id"]] = hit
        out.append({**m, **hit})
    return {"query": query, "members": out + [{**m, "links": [], "declaration": None, "error": None, "not_read": True} for m in found[3:]],
            "blocked": blocked, "source": "European Parliament (open data API, declarations of private interests)",
            "note": "No trade reports exist for MEPs. They declare outside work, board seats, and only holdings that could affect public policy or give significant influence, so most declare no holdings; that is not proof they own no shares. Shown as written, in the member's language."}
