"""`bars`: compact candles for the advisor's chart sessions (token-light).

One CSV string instead of one JSON object per bar: "date,o,h,l,c,v" rows on the exchange's own clock
(the same clock the chart shows), rounded, and merged into at most `max_rows` rows (each merged row has the
first open, the highest high, the lowest low, the last close and the summed volume of its bars).
"""
from __future__ import annotations

import datetime as dt
from typing import Optional


def rows(t: list[int], o: list[float], h: list[float], l: list[float], c: list[float], v: list[int],
         offsets: list[int], intraday: bool, max_rows: int) -> tuple[str, int]:
    """CSV rows and how many bars each row holds (1 = not merged)."""
    n = len(t)
    k = max(1, -(-n // max(1, max_rows)))                  # ceil(n / max_rows)
    mid = sorted(abs(x) for x in c)[n // 2] if n else 1.0
    _fmt = (lambda x: f"{x:.2f}") if mid >= 1 else (lambda x: f"{x:.6g}")   # one precision for the whole answer
    out = ["date,o,h,l,c,v"]
    for a in range(0, n, k):
        b = min(n, a + k)
        when = dt.datetime.fromtimestamp(t[a] + offsets[a], dt.timezone.utc)
        out.append(",".join((when.strftime("%Y-%m-%d %H:%M" if intraday else "%Y-%m-%d"), _fmt(o[a]), _fmt(max(h[a:b])),
                             _fmt(min(l[a:b])), _fmt(c[b - 1]), str(sum(v[a:b])))))
    return "\n".join(out), k


def bars(ticker: str, interval: str = "1d", rng: str = "1Y", start: Optional[str] = None, end: Optional[str] = None,
         max_rows: int = 150) -> dict:
    from .. import stock
    max_rows = max(10, min(int(max_rows), 400))
    if start or end:                                         # a span by dates: fetch enough range to cover it
        d0 = dt.date.fromisoformat(start or end)
        rng = f"{max(2, (dt.date.today() - d0).days + 3)}D"
    r = stock.ohlc(ticker, interval, rng)
    b = r["bars"]
    tz = r.get("tz")
    try:
        from zoneinfo import ZoneInfo
        z = ZoneInfo(tz) if tz else None
    except Exception:
        z = None
    off = [int(z.utcoffset(dt.datetime.fromtimestamp(x, z)).total_seconds()) if z else int(r.get("gmtoffset") or 0) for x in b["t"]]
    keep = [i for i, x in enumerate(b["t"])
            if (not start or dt.datetime.fromtimestamp(x + off[i], dt.timezone.utc).date().isoformat() >= start)
            and (not end or dt.datetime.fromtimestamp(x + off[i], dt.timezone.utc).date().isoformat() <= end)]
    if not keep:
        if r.get("clamped"):
            raise KeyError(f"Yahoo keeps {interval} bars only for the last {r.get('days')} days: use a larger --interval for that span")
        raise KeyError(f"No {interval} bars for {ticker} in that span")
    pick = lambda col: [b[col][i] for i in keep]             # noqa: E731
    intraday = interval not in ("1d", "1wk", "1mo")
    csv, per = rows(pick("t"), pick("o"), pick("h"), pick("l"), pick("c"), pick("v"), [off[i] for i in keep], intraday, max_rows)
    return {"ticker": ticker, "interval": interval, "currency": r["currency"], "tz": tz, "bars": len(keep),
            "bars_per_row": per, "rows": csv}
