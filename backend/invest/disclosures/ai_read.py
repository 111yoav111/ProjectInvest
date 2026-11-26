"""Scanned reports read by the AI (PC only, when the user asks for one).

Some reports are only images: House paper filings and the President's 278-T reports. Their machine-read
text is garbled, so the app never guesses from it. On request, Claude Code reads the scanned pages (as
images) and returns the rows; every row is checked (dates, amount ranges, side) and anything unclear is
dropped, not guessed. The rows are marked "read by AI from the scan" and link to the official PDF.
The PDF is put in a private temporary folder for the reader and deleted right after. Kept in memory.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Optional

OK_HOSTS = ("https://disclosures-clerk.house.gov/", "https://extapps2.oge.gov/")
UA = "ProjectInvest/1.0 (open-source personal portfolio app)"
VIA = "read by AI from the scan"
TIMEOUT = 15 * 60
MAX_PDF = 40 * 1024 * 1024                       # a scanned report is a few MB; anything far bigger is not one
MAX_ROWS = 400
MAX_ASSET = 160
AMOUNT = re.compile(r"^(?:\$[\d,]+ ?- ?\$[\d,]+|Over \$[\d,]+|\$[\d,]+(?:\.\d\d)?)$", re.I)
TX = {"purchase": "buy", "sale": "sell", "sale (full)": "sell", "sale (partial)": "sell (partial)", "exchange": "exchange"}
OWNER = {None: "self", "": "self", "self": "self", "sp": "spouse", "spouse": "spouse", "jt": "joint", "joint": "joint",
         "dc": "dependent child", "dependent child": "dependent child", "child": "dependent child"}

SCHEMA = {"type": "object", "required": ["rows"], "properties": {
    "filer": {"type": ["string", "null"]},
    "rows": {"type": "array", "items": {"type": "object", "required": ["asset", "type", "date", "amount", "unclear"], "properties": {
        "n": {"type": ["integer", "null"]}, "owner": {"type": ["string", "null"]}, "asset": {"type": "string"},
        "ticker": {"type": ["string", "null"]}, "type": {"type": "string", "enum": ["purchase", "sale", "sale (partial)", "exchange"]},
        "date": {"type": ["string", "null"], "description": "MM/DD/YYYY as written"},
        "amount": {"type": "string", "description": "the amount range exactly as written, e.g. $1,001 - $15,000"},
        "unclear": {"type": "boolean", "description": "true when any part of this row cannot be read with certainty"}}}}}}

PROMPT = """Read the PDF file report.pdf in the current folder. It is a scanned US financial disclosure report of
securities transactions (a House Periodic Transaction Report or an OGE Form 278-T). Look at every page.
Return every transaction row exactly as written on the form: owner code if any (SP, JT, DC or blank), asset
description, ticker if one is written, transaction type, transaction date, and the amount range.
Rules: copy, do not interpret. Never guess a value you cannot read: set "unclear": true for that row.
Do not add rows that are not on the form. Do not include summary, header or certification text."""

_lock = threading.Lock()
_jobs: dict[str, dict[str, Any]] = {}            # url -> {"state": reading|done|error, "rows", "error", "unread", "at"}


def claude_bin() -> Optional[str]:
    from ..chat import claude_bin as cb
    return cb()


def state(url: str) -> Optional[dict]:
    with _lock:
        j = _jobs.get(url)
        return dict(j) if j else None


def version() -> tuple:
    """Changes when a report finishes being read (callers cache on it)."""
    with _lock:
        return tuple(sorted((u, len(j["rows"])) for u, j in _jobs.items() if j["state"] == "done"))


def all_rows() -> dict[str, list[dict]]:
    with _lock:
        return {u: list(j["rows"]) for u, j in _jobs.items() if j["state"] == "done"}


def states() -> dict[str, dict]:
    with _lock:
        return {u: {"state": j["state"], "error": j.get("error"), "rows": len(j.get("rows") or []), "unread": j.get("unread", 0)}
                for u, j in _jobs.items()}


def _iso(d: Optional[str]) -> Optional[str]:
    m = re.fullmatch(r"\s*(\d{1,2})/(\d{1,2})/(\d{4})\s*", d or "")
    if not m:
        return None
    mo, da, y = int(m[1]), int(m[2]), int(m[3])
    if not (1 <= mo <= 12 and 1 <= da <= 31 and 2000 <= y <= 2100):
        return None
    return f"{y}-{mo:02d}-{da:02d}"


def check(rows: list[dict], filed: str) -> tuple[list[dict], int]:
    """The rows the AI returned that pass every check, in the app's row format, and how many were dropped."""
    out, dropped = [], 0
    if not isinstance(rows, list):
        return [], 0
    for r in rows[:MAX_ROWS]:
        if not isinstance(r, dict):
            dropped += 1
            continue
        date, amount = _iso(r.get("date")), " ".join(str(r.get("amount") or "").split())
        tx = TX.get(str(r.get("type") or "").lower())
        asset = " ".join(str(r.get("asset") or "").split())
        # an asset name is short plain text: anything that looks like markup, a link or a long passage was not
        # copied from a form's asset column (a scan could carry text written to steer the reader)
        if len(asset) > MAX_ASSET or re.search(r"[<>`{}]|https?:|www\.", asset, re.I):
            dropped += 1
            continue
        if r.get("unclear") is not False or not date or not tx or not asset or not AMOUNT.match(amount):
            dropped += 1
            continue
        nums = [int(x.replace(",", "")) for x in re.findall(r"\$([\d,]+)", amount)]
        if len(nums) == 2 and nums[1] <= nums[0]:
            dropped += 1
            continue
        t = (r.get("ticker") or "").strip().upper()
        ticker = t if re.fullmatch(r"[A-Z][A-Z0-9.\-]{0,6}", t) else None
        out.append({"asset": asset, "ticker": ticker, "type": "stock" if ticker else "other", "tx": tx, "date": date,
                    "notified": filed, "filed": filed, "owner": OWNER.get(str(r.get("owner") or "").strip().lower(), "self"),
                    "amount": amount, "amount_min": nums[0] if nums else None,
                    "amount_max": nums[1] if len(nums) == 2 else None, "date_suspect": date > filed, "via": VIA})
    return out, dropped


def _run(url: str, meta: dict) -> None:
    import httpx
    tmp = Path(tempfile.mkdtemp(prefix="pi-scan-"))
    try:
        r = httpx.get(url, headers={"User-Agent": UA}, timeout=60, follow_redirects=True)
        r.raise_for_status()
        if not str(r.url).startswith(OK_HOSTS):            # a redirect elsewhere is not the official report
            raise ValueError("the report link led away from the official site")
        if len(r.content) > MAX_PDF or not r.content.startswith(b"%PDF"):
            raise ValueError("not a PDF report (or far too big for one)")
        (tmp / "report.pdf").write_bytes(r.content)
        from .. import agents
        from ..chat import claude_argv, guard_settings
        # The reader sees one image file and nothing else: the Read tool only, that one file, no MCP servers, normal
        # permissions whatever the user's default is, no secret in its environment but Claude's own sign-in.
        cmd = [*claude_argv(), "-p", PROMPT, "--output-format", "json", "--json-schema", json.dumps(SCHEMA),
               "--tools", "Read", "--allowedTools", "Read(./report.pdf)", "--no-session-persistence", "--strict-mcp-config",
               "--permission-mode", "default", "--settings", guard_settings()]
        model = os.environ.get("INVEST_AI_MODEL") or ""     # optional: a model for this job (default: Claude Code's own)
        if agents.MODEL_RE.match(model):
            cmd += ["--model", model]
        p = subprocess.run(cmd, cwd=tmp, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=TIMEOUT,
                           stdin=subprocess.DEVNULL, env=agents.cli_env("claude", dict(os.environ)))
        try:
            res = json.loads(p.stdout)
        except ValueError:
            raise RuntimeError((p.stderr or p.stdout).strip()[-200:] or f"the AI exited with {p.returncode}")
        if res.get("is_error") or p.returncode != 0:
            raise RuntimeError(f"the AI did not run: {str(res.get('result') or p.stderr)[:160]}")
        data = res.get("structured_output") or res.get("result")
        if isinstance(data, str):
            data = json.loads(re.search(r"\{[\s\S]*\}", data)[0])
        if not isinstance(data, dict):
            raise ValueError("the AI's answer was not the rows asked for")
        rows, dropped = check(data.get("rows") or [], meta["filed"])
        rows = [{**x, "name": meta["name"], "last": meta.get("last") or meta["name"].split()[-1], "district": meta.get("district"),
                 "agency": meta.get("agency"), "source": url, "doc_id": url, "chamber": meta["chamber"]} for x in rows]
        with _lock:
            _jobs[url] = {"state": "done", "rows": rows, "unread": dropped, "error": None, "at": time.time()}
    except Exception as e:
        with _lock:
            _jobs[url] = {"state": "error", "rows": [], "unread": 0, "error": f"{type(e).__name__}: {str(e)[:160]}", "at": time.time()}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def start(url: str, meta: dict) -> dict:
    """Read one scanned report with the AI in the background. meta: name, filed, chamber (+ district, agency, last)."""
    if not url.startswith(OK_HOSTS) or not url.lower().endswith(".pdf"):
        raise ValueError("only official House or OGE report PDFs can be read")
    if not claude_bin():
        raise ValueError("Claude Code is not installed on this computer, so the AI cannot read scans")
    with _lock:
        j = _jobs.get(url)
        if j and (j["state"] == "reading" or j["state"] == "done"):
            return dict(j)
        _jobs[url] = {"state": "reading", "rows": [], "unread": 0, "error": None, "at": time.time()}
    threading.Thread(target=_run, args=(url, meta), daemon=True).start()
    return {"state": "reading"}
