"""US House of Representatives: every Periodic Transaction Report (STOCK Act), read live.

Source: the Clerk of the House (disclosures-clerk.house.gov). Each year has an
index (a ZIP with XML) of every filing; type "P" is a Periodic Transaction
Report, a PDF listing trades made in the last 45 days. Electronic filings are
read here with pypdf; scanned paper filings have no text and are listed with a
link instead of a guess.

Nothing is written to disk: the parsed filings stay in memory for this run.
"""
from __future__ import annotations

import io
import logging
import re
import threading
import time
import zipfile
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Optional

log = logging.getLogger("invest.disclosures.house")

BASE = "https://disclosures-clerk.house.gov/public_disc"
UA = "Mozilla/5.0"
FIRST_YEAR = 2013            # electronic PTRs exist from 2013 on
INDEX_TTL = 3 * 3600

TX = {"P": "buy", "S": "sell", "S (partial)": "sell (partial)", "E": "exchange"}
OWNER = {"SP": "spouse", "JT": "joint", "DC": "dependent child"}
# Asset type codes: https://fd.house.gov/reference/asset-type-codes.aspx (the ones that matter for stocks first)
ASSET = {"ST": "stock", "OP": "option", "EF": "ETF", "MF": "mutual fund", "CS": "corporate bond", "GS": "government security",
         "OT": "other", "PS": "stock (not public)", "CT": "crypto", "AB": "asset-backed", "OL": "LLC", "RP": "real estate",
         "SA": "stock appreciation right", "PE": "private equity", "HN": "hedge fund", "BA": "bank account", "WU": "whole life insurance"}

# A range ("$1,001 - $15,000"), "Over $50,000,000", or sometimes one exact figure ("$2,722.50").
_AMOUNT = r"(?:\$[\d,]+\s*-\s*\$[\d,]+|Over\s+\$[\d,]+|\$[\d,]+\s*\+|Spouse/DC Over \$1,000,000|\$[\d,]+(?:\.\d\d)?)"
_ROW = re.compile(
    r"(?:^|\n)(?:(?P<owner>SP|JT|DC)\s+)?(?P<asset>(?:(?!\n(?:SP|JT|DC)\s)[\s\S])+?)\s*\[(?P<code>[A-Z]{2})\]\s*"
    r"(?P<tx>S \(partial\)|P|S|E)\s+(?P<date>\d{2}/\d{2}/\d{4})\s+(?P<notified>\d{2}/\d{2}/\d{4})\s+(?P<amount>" + _AMOUNT + r")")
_NOISE = re.compile(
    r"^(?:P\s+T\s+R|Clerk of the House.*|F\s+I\s*|Name:.*|Status:.*|State/District:.*|T\s*|ID Owner Asset Transaction|Type|Date Notification|Date|"
    r"Amount Cap\.|Gains >|\$200\?|F\s+S\s*:.*|S\s+O\s*:.*|D\s*:.*|C\s*:.*|L\s*:.*|\* For the complete list.*|I\s+V\s+D\s*|I\s+P\s+O\s*|\s*Yes\s+No|"
    r"C\s+S\s*|\s*I CERTIFY.*|my knowledge and belief.*|Digitally Signed:.*|Filing ID #\d+)$")


_SPLIT_A = re.compile(r"^(?:(?P<owner>SP|JT|DC)\s+)?(?P<head>[^\[]*?\S)\s+(?P<tx>S \(partial\)|P|S|E)\s+(?P<d1>\d{2}/\d{2}/\d{4})\s+"
                       r"(?P<d2>\d{2}/\d{2}/\d{4})\s+(?P<amt>" + _AMOUNT + r"|\$[\d,]+\s*-)\s*$")
_CODE = re.compile(r"\[[A-Z]{2}\]")


def _prose(line: str) -> bool:
    """A line of a filer's comment, not part of an asset name: ends a sentence, or reads like a sentence
    (asset names are Capitalized: "Regions Financial Corporation Depositary Shares, Each Representing a ...")."""
    if "[" in line:
        return False
    if (re.search(r"\.\s*$", line) or re.search(r"[a-z]\. [A-Z]", line)) and "(" not in line:
        return True
    return sum(1 for w in re.findall(r"[A-Za-z']+", line) if len(w) > 3 and w[0].islower()) >= 4


def _amount(s: str) -> tuple[Optional[int], Optional[int]]:
    nums = [round(float(x.replace(",", ""))) for x in re.findall(r"\$([\d,]+(?:\.\d\d)?)", s)]
    if not nums:
        return None, None
    return (nums[0], None) if len(nums) == 1 else (nums[0], nums[1])


def _date(s: str) -> str:
    m, d, y = s.split("/")
    return f"{y}-{m}-{d}"


def parse_ptr(text: str) -> dict:
    """Text of one electronic PTR -> {"name", "status", "district", "trades": [...]}."""
    # Some filings embed NUL characters in the form's labels ("F\x00\x00 S\x00: New"): drop them first.
    text = text.replace("\x00", "")
    head = {k: (re.search(rf"{k}:\s*(.+)", text) or [None, None])[1] for k in ("Name", "Status", "State/District")}
    # Keep only the trade lines: drop the form's labels, the comment lines under each trade and the signature.
    lines = [l.strip() for l in text.splitlines() if l.strip() and not _NOISE.match(l.strip())]
    # Some rows are printed interleaved: the transaction columns sit on the FIRST line of a name that
    # continues below ("International Business Machines P 06/16/2026 07/02/2026 $15,001 -" / "Corporation
    # Common Stock (IBM)" / "[ST]" / "$50,000"). Put them back in reading order: name [XX] TX date date amount.
    fixed: list[str] = []
    i = 0
    while i < len(lines):
        a_ = _SPLIT_A.match(lines[i])
        k = i + 1                                       # k: the line holding "[XX]"
        while a_ and k < len(lines) and k <= i + 4 and not _CODE.search(lines[k]):
            k += 1
        if a_ and k < len(lines) and _CODE.search(lines[k]):
            code_line, amount, end = lines[k], a_["amt"].strip(), k
            if amount.endswith("-"):                    # second half of the amount: after "[XX]", or on the next line
                m_hi = re.search(r"\]\s*(\$[\d,]+)\s*$", code_line)
                if m_hi:
                    amount, code_line = f"{amount} {m_hi[1]}", code_line[:m_hi.start(1)].rstrip()
                elif k + 1 < len(lines) and re.fullmatch(r"\$[\d,]+", lines[k + 1]):
                    amount, end = f"{amount} {lines[k + 1]}", k + 1
            name = " ".join([a_["head"], *lines[i + 1:k], code_line])
            fixed.append(f"{a_['owner'] or ''} {name} {a_['tx']} {a_['d1']} {a_['d2']} {amount}".strip())
            i = end + 1
        else:
            fixed.append(lines[i])
            i += 1
    body = "\n".join(fixed)
    trades = []
    for m in _ROW.finditer(body):
        # Comment lines of the previous trade ("1/16/26.", "...result of the spinoff.") can sit in front of the
        # asset name: drop leading lines that end a sentence and carry no ticker.
        parts = m["asset"].split("\n")
        while len(parts) > 1 and _prose(parts[0]):
            parts.pop(0)
        asset = re.sub(r"\s+", " ", " ".join(parts)).strip(" -")
        tick = re.search(r"\(([A-Z][A-Z0-9.\-]{0,7})\)\s*$", asset) or re.search(r"\(([A-Z][A-Z0-9.\-]{0,7})\)", asset)
        lo, hi = _amount(m["amount"])
        trades.append({"asset": asset, "ticker": tick[1] if tick else None, "type": ASSET.get(m["code"], m["code"]),
                       "tx": TX.get(m["tx"], m["tx"]), "date": _date(m["date"]), "notified": _date(m["notified"]),
                       "owner": OWNER.get(m["owner"] or "", "self"), "amount_min": lo, "amount_max": hi,
                       "amount": re.sub(r"\s+", " ", m["amount"])})
    return {"name": (head["Name"] or "").strip(), "status": (head["Status"] or "").strip(),
            "district": (head["State/District"] or "").strip(), "trades": trades}


# --------------------------------------------------------------------------- live reading, in memory
_lock = threading.Lock()
_index: dict[int, tuple[float, list[dict]]] = {}
_ptrs: dict[str, dict] = {}                    # DocID -> parsed filing (this run only)
_progress: dict[int, dict] = {}
# Reading a PDF is CPU work under Python's global lock: with many at once the rest of the app (prices, the
# company pages) stalls. Downloads run wide, parsing two at a time; and one year is read at a time.
_parse_slots = threading.Semaphore(2)
_year_lock = threading.Lock()


def _http(url: str, timeout: float = 30.0) -> bytes:
    import httpx
    r = httpx.get(url, headers={"User-Agent": UA}, timeout=timeout, follow_redirects=True)
    r.raise_for_status()
    return r.content


def index(year: int) -> list[dict]:
    """Every filing of the year (all types), from the Clerk's yearly index."""
    with _lock:
        hit = _index.get(year)
    if hit and time.time() - hit[0] < INDEX_TTL:
        return hit[1]
    z = zipfile.ZipFile(io.BytesIO(_http(f"{BASE}/financial-pdfs/{year}FD.zip", 60)))
    root = ET.fromstring(z.read(f"{year}FD.xml"))
    rows = []
    for m in root:
        r = {c.tag: (c.text or "").strip() for c in m}
        name = " ".join(x for x in (r.get("First"), r.get("Last"), r.get("Suffix")) if x)
        mo, d, y = (r.get("FilingDate") or "1/1/1900").split("/")
        rows.append({"doc_id": r.get("DocID"), "type": r.get("FilingType"), "name": name, "last": r.get("Last", ""),
                     "district": r.get("StateDst"), "filed": f"{y}-{int(mo):02d}-{int(d):02d}", "year": int(r.get("Year") or year)})
    with _lock:
        _index[year] = (time.time(), rows)
    return rows


def pdf_url(year: int, doc_id: str) -> str:
    return f"{BASE}/ptr-pdfs/{year}/{doc_id}.pdf"


def is_paper(doc_id: str) -> bool:
    """Scanned paper filings have short ids starting with 8 or 9; they carry no text to read."""
    return len(doc_id) <= 8 and doc_id[:1] in "89"


def read_ptr(year: int, doc_id: str) -> dict:
    with _lock:
        if doc_id in _ptrs:
            return _ptrs[doc_id]
    from pypdf import PdfReader
    raw = _http(pdf_url(year, doc_id))
    with _parse_slots:
        text = "\n".join(p.extract_text() or "" for p in PdfReader(io.BytesIO(raw)).pages)
    out = parse_ptr(text) if len(text) > 100 else {"trades": [], "scanned": True}
    with _lock:
        _ptrs[doc_id] = out
    return out


def trades(year: int, who: Optional[Callable[[dict], bool]] = None, workers: int = 12) -> dict:
    """All trades in the year's electronic PTRs (optionally only some filers). Reads in parallel;
    a filing that fails to download is listed in `failed`, never silently dropped."""
    with _year_lock:
        return _trades(year, who, workers)


def _trades(year: int, who: Optional[Callable[[dict], bool]], workers: int) -> dict:
    filings = [f for f in index(year) if f["type"] == "P" and (who is None or who(f))]
    paper = [f for f in filings if is_paper(f["doc_id"])]
    todo = [f for f in filings if not is_paper(f["doc_id"])]
    prog = {"year": year, "total": len(todo), "done": 0, "started": time.time()}
    with _lock:
        _progress[year] = prog
    out: list[dict] = []
    failed: list[dict] = []

    def one(f):
        try:
            p = read_ptr(year, f["doc_id"])
            rows = [{**t, "name": f["name"], "last": f["last"], "district": f["district"], "filed": f["filed"], "doc_id": f["doc_id"],
                     "source": pdf_url(year, f["doc_id"])} for t in p.get("trades", [])]
            return rows, None
        except Exception as e:
            return [], {"name": f["name"], "doc_id": f["doc_id"], "error": f"{type(e).__name__}: {str(e)[:80]}", "source": pdf_url(year, f["doc_id"])}
        finally:
            prog["done"] += 1

    with ThreadPoolExecutor(workers) as ex:
        for rows, err in ex.map(one, todo):
            out.extend(rows)
            if err:
                failed.append(err)
    for t in out:
        # A trade cannot happen after it was reported: such a date is a typo in the filing (e.g. 2026-12-26
        # reported 2026-01-21). Keep it as filed, flag it, and sort it by its report date instead.
        t["date_suspect"] = t["date"] > t["notified"]
    out.sort(key=lambda t: (min(t["date"], t["notified"]), t["filed"]), reverse=True)
    return {"year": year, "filings": len(filings), "read": len(todo) - len(failed), "trades": out, "failed": failed,
            "scanned_paper": [{"name": f["name"], "filed": f["filed"], "source": pdf_url(year, f["doc_id"])} for f in paper]}


def progress() -> dict[int, dict]:
    with _lock:
        return {y: dict(p) for y, p in _progress.items()}
