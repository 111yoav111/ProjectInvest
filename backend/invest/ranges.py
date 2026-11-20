"""Chart time ranges: the fixed buttons (1D … MAX) and any span the user types ("90D", "6W", "18M", "2Y")."""
from __future__ import annotations

import datetime as dt
import re
from typing import Optional

UNIT_DAYS = {"D": 1, "W": 7, "M": 30.44, "Y": 365.25}
MAX_DAYS = 50 * 366


def parse(r: str) -> Optional[int]:
    """Days in a typed range ("18M" -> 548), or None when it is not one. Up to 50 years."""
    m = re.fullmatch(r"\s*(\d{1,3})\s*([DWMY])\s*", (r or "").upper())
    if not m or int(m[1]) <= 0:
        return None
    days = int(int(m[1]) * UNIT_DAYS[m[2]] + 0.5)        # halves round up, like Math.round on the phone (2Y = 731)
    return days if days <= MAX_DAYS else None


def normalize(r: str) -> str:
    """"18m", "18 M" -> "18M"; other values upper-cased."""
    m = re.fullmatch(r"\s*(\d{1,3})\s*([dwmyDWMY])\s*", r or "")
    return f"{int(m[1])}{m[2].upper()}" if m else (r or "").strip().upper()


def start_date(r: str, fixed: dict[str, Optional[int]], today: Optional[dt.date] = None) -> dt.date:
    """The first day a range covers. Raises ValueError for a range that is neither a button nor a typed span."""
    today = today or dt.date.today()
    r = normalize(r)
    if r == "YTD":
        return dt.date(today.year, 1, 1)
    days = fixed.get(r) if r in fixed else parse(r)
    if days is None:
        raise ValueError(f"range must be one of {', '.join(fixed)} or a span like 90D, 6W, 18M, 2Y")
    return today - dt.timedelta(days=days)


# For a price chart of a typed span: Yahoo serves fixed periods, so fetch the smallest one that covers
# the span (with a bar size that keeps the chart detailed but light), then cut it to the span.
_FETCH = [(5, "5d", "30m"), (31, "1mo", "1d"), (92, "3mo", "1d"), (183, "6mo", "1d"), (366, "1y", "1d"),
          (731, "2y", "1d"), (1827, "5y", "1wk"), (3653, "10y", "1wk"), (MAX_DAYS, "max", "1mo")]


def fetch_for(days: int) -> tuple[str, str]:
    """(Yahoo period, bar size) for a span of `days`."""
    for limit, period, interval in _FETCH:
        if days <= limit:
            return period, interval
    return "max", "1mo"
