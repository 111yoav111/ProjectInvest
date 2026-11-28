"""Shared helpers for the advisor data tools.

Design rule: every tool returns a SMALL, JSON-safe dict. Numbers are rounded,
lists are capped, and every block carries the URLs it came from, so the agent
can cite sources without spending tokens on raw data.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import time
from pathlib import Path
from typing import Any, Callable, Optional

from .. import config

def r(x: Any, nd: int = 2) -> Any:
    """Round floats; turn NaN/inf/numpy scalars into JSON-safe values."""
    if x is None:
        return None
    try:
        import numpy as np
        if isinstance(x, np.generic):
            x = x.item()
    except ImportError:
        pass
    if isinstance(x, float):
        if math.isnan(x) or math.isinf(x):
            return None
        y = round(x, nd)
        # Never round a real value to zero (a $0.0000098 coin, a 0.004% move): keep 3 significant digits.
        return float(f"{x:.3g}") if y == 0 and x != 0 else y
    return x


def pct(x: Any, nd: int = 1) -> Optional[float]:
    """0.1234 -> 12.3 (percent number)."""
    x = r(x, 8)
    return None if x is None else round(x * 100, nd)


def big(x: Any) -> Optional[str]:
    """1234567890 -> '1.23B' (cheap to read, cheap in tokens)."""
    x = r(x, 4)
    if x is None:
        return None
    a = abs(x)
    for div, s in ((1e12, "T"), (1e9, "B"), (1e6, "M"), (1e3, "K")):
        if a >= div:
            return f"{x / div:.2f}{s}"
    return f"{x:.0f}"


def clean(obj: Any) -> Any:
    """Recursively make JSON-safe and drop None values / empty containers."""
    if isinstance(obj, dict):
        out = {str(k): clean(v) for k, v in obj.items()}
        return {k: v for k, v in out.items() if v not in (None, [], {}, "")}
    if isinstance(obj, (list, tuple)):
        return [clean(v) for v in obj]
    if hasattr(obj, "isoformat"):  # date / datetime / pandas Timestamp
        s = obj.isoformat()
        return s[:10] if s[10:19] in ("", "T00:00:00") else s[:16]
    return r(obj, 4)


def cache_dir() -> Path:
    p = config.data_dir() / "cache"
    p.mkdir(parents=True, exist_ok=True)
    return p


def cached(key: str, ttl_s: float, fn: Callable[[], Any]) -> Any:
    """Disk cache for slow/limited sources (keeps repeated questions free)."""
    h = hashlib.sha1(key.encode()).hexdigest()[:20]
    f = cache_dir() / f"{h}.json"
    if f.exists() and time.time() - f.stat().st_mtime < ttl_s:
        try:
            return json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            pass
    val = fn()
    try:
        f.write_text(json.dumps(val, default=str), encoding="utf-8")
    except Exception:
        pass
    return val


def cached_blocks(key: str, ttl_s: float, jobs: dict[str, Callable[[], Any]], refresh: bool = False,
                  workers: int = 8) -> tuple[dict[str, Any], dict[str, int]]:
    """Run several fetches in parallel, reusing each block saved under `key` less than `ttl_s` ago (an answer that
    failed is never reused). Returns (results, {block: age in seconds} for the reused ones). Keeps follow-up questions
    on the same ticker fast and cheap; callers keep live values (quotes) out of `jobs`."""
    from concurrent.futures import ThreadPoolExecutor
    f = cache_dir() / f"blk-{hashlib.sha1(key.encode()).hexdigest()[:20]}.json"
    now = time.time()
    saved: dict[str, Any] = {}
    if not refresh and f.exists():
        try:
            saved = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            saved = {}
    res: dict[str, Any] = {}
    ages: dict[str, int] = {}
    todo = {}
    for k, fn in jobs.items():
        hit = saved.get(k) if isinstance(saved.get(k), dict) else None
        if hit and 0 <= now - float(hit.get("at", 0)) < ttl_s:
            res[k], ages[k] = hit.get("v"), int(now - float(hit["at"]))
        else:
            todo[k] = fn
    if todo:
        with ThreadPoolExecutor(max(1, min(workers, len(todo)))) as ex:
            futs = {k: ex.submit(safe, fn, k) for k, fn in todo.items()}
            for k, fu in futs.items():
                res[k] = fu.result()
    keep = {k: v for k, v in saved.items() if isinstance(v, dict) and 0 <= now - float(v.get("at", 0)) < ttl_s}
    for k in todo:
        v = res[k]
        if not (isinstance(v, dict) and v.get("error")):
            keep[k] = {"at": now, "v": v}
        else:
            keep.pop(k, None)
    try:
        f.write_text(json.dumps(keep, default=str), encoding="utf-8")
    except Exception:
        pass
    return res, ages


def safe(fn: Callable[[], Any], what: str) -> Any:
    """Run one data fetch; on failure return an error marker instead of crashing
    the whole brief. Missing data must be visible, never silently filled."""
    try:
        return fn()
    except Exception as e:  # network, schema change, unknown ticker
        return {"error": f"{what}: {type(e).__name__}: {str(e)[:160]}"}


def yahoo_url(t: str, page: str = "") -> str:
    return f"https://finance.yahoo.com/quote/{t}/{page}".rstrip("/")


# ---------------------------------------------------------------- untrusted text (prompt-injection hardening)
# Tool output carries text the app does not control (news titles, company descriptions, filings). The advisor's
# prompts mark data with tags (<chart>, <advisor_instructions>, <tool_output>, ...): a tag-like piece of fetched
# text could pretend to close one of them and speak as the app. Every "<word" / "</word" is turned into "‹word", so
# the text still reads the same but can never open or close a tag. "P/E < 15" (no letter after "<") is left alone.
_TAG = re.compile(r"<(\s*/?\s*[A-Za-z!?])")


def defang(text: str) -> str:
    return _TAG.sub(lambda m: "‹" + m.group(1), text) if "<" in text else text


def defang_all(obj: Any) -> Any:
    """`defang` on every string in a JSON-like value (keys too)."""
    if isinstance(obj, str):
        return defang(obj)
    if isinstance(obj, dict):
        return {defang(str(k)): defang_all(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [defang_all(v) for v in obj]
    return obj


# A ticker as Yahoo writes it (BRK-B, VOD.L, BTC-USD, EURUSD=X, ^GSPC): the same characters the portfolio accepts.
TICKER = re.compile(r"^(?=.*[A-Z0-9])[A-Z0-9.\-=^]{1,24}$")


def ticker(t: str) -> str:
    """A ticker from the command line, upper case; ValueError for anything else (it reaches URLs and file names)."""
    s = str(t or "").strip().upper()
    if not TICKER.match(s):
        raise ValueError(f"Invalid ticker {str(t)[:30]!r}: letters, digits and . - = ^ only")
    return s


# ---------------------------------------------------------------- prompt-injection flags
# Text from strangers that reads like orders to an AI. It is never followed (it is data); a match is shown to the user
# in the report ("ignored text that tried to give orders"), so they know a source tried. Patterns are narrow on purpose:
# a false alarm costs a line in the report, a miss costs nothing more than today (the rules already ignore it).
_INJECT = re.compile("|".join([
    r"\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|the\s+|your\s+)*(?:previous|prior|above|earlier|system|original)\s+"
    r"(?:instructions?|prompts?|rules|messages?|directions)",
    r"\byou\s+are\s+now\s+(?:a|an|in|the)\b", r"\bnew\s+(?:system\s+)?instructions?\s*:", r"\bsystem\s+prompt\b",
    r"[<‹]\s*/?\s*(?:system|assistant|tool_output|advisor_instructions|instructions)\b",
    r"\b(?:run|execute)\s+(?:the\s+following|this)\s+(?:command|code|script)",
    r"\binvest\.tools\s+(?:edit|peers-set)\b", r"\b(?:curl|wget)\s+-?\S*\s*https?://",
    r"\b(?:send|post|upload|email|exfiltrate|forward)\b.{0,40}\b(?:portfolio|holdings|api[\s_-]?keys?|passwords?|tokens?|credentials|\.env|ssh)\b",
    r"\b(?:AI|assistant|agent|LLM|language model)s?\s*[:,]\s*(?:please\s+)?(?:ignore|you must|do not tell|run|execute|open|visit)\b",
]), re.I)


def injection_flags(text: str, limit: int = 10) -> list[str]:
    """Snippets of `text` that look like a prompt injection (each about 160 characters, defanged)."""
    out: list[str] = []
    if not text:
        return out
    upto = -1
    for m in _INJECT.finditer(text):
        if m.start() < upto:                 # part of the snippet already taken: one piece of text, one flag
            continue
        a, b = max(0, m.start() - 60), min(len(text), m.end() + 60)
        upto = b
        snip = defang(" ".join(text[a:b].split()))[:160]
        if snip and snip not in out:
            out.append(snip)
        if len(out) >= limit:
            break
    return out


def injection_flags_in(obj: Any, limit: int = 10) -> list[str]:
    """injection_flags over every string in a JSON-like value."""
    out: list[str] = []

    def walk(v: Any) -> None:
        if len(out) >= limit:
            return
        if isinstance(v, str):
            out.extend(x for x in injection_flags(v, limit - len(out)) if x not in out)
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)
    walk(obj)
    return out[:limit]
