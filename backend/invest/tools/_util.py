"""Shared helpers for the advisor data tools.

Design rule: every tool returns a SMALL, JSON-safe dict. Numbers are rounded,
lists are capped, and every block carries the URLs it came from, so the agent
can cite sources without spending tokens on raw data.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import time
from pathlib import Path
from typing import Any, Callable, Optional

from .. import config

SEC_UA_DEFAULT = "ProjectInvest/0.1 (personal research tool)"


def sec_user_agent() -> str:
    """SEC_USER_AGENT from the environment, else the project's contact (web/src/secContact.json), else a plain name."""
    config.load_dotenv()
    if os.environ.get("SEC_USER_AGENT"):
        return os.environ["SEC_USER_AGENT"]
    from ..disclosures.sec import project_contact
    c = project_contact()
    return f"{c[0]} {c[1]}" if c else SEC_UA_DEFAULT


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


def safe(fn: Callable[[], Any], what: str) -> Any:
    """Run one data fetch; on failure return an error marker instead of crashing
    the whole brief. Missing data must be visible, never silently filled."""
    try:
        return fn()
    except Exception as e:  # network, schema change, unknown ticker
        return {"error": f"{what}: {type(e).__name__}: {str(e)[:160]}"}


def yahoo_url(t: str, page: str = "") -> str:
    return f"https://finance.yahoo.com/quote/{t}/{page}".rstrip("/")
