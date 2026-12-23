"""Sector page (PC server): the sector's index fund, big companies in it, the
benchmark and news. Same shape as SectorDetail in web/src/api.ts. The sector ->
ETF table is shared with the phone app: web/src/sectors.json."""
from __future__ import annotations

import json
import math
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from typing import Optional

import numpy as np
import pandas as pd

from .prices import normalize_currency
from .tools.yahoo import months_back

from . import config


@lru_cache(maxsize=1)
def table() -> dict:
    return json.loads((config.REPO_ROOT / "web" / "src" / "sectors.json").read_text(encoding="utf-8"))


def _f(x) -> Optional[float]:
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(x) or math.isinf(x) else x


def member_stats(px: pd.Series) -> dict:
    """Daily closes (one year+) -> change, 1m/3m/1y returns, yearly volatility."""
    px = px.dropna()
    if len(px) < 2:
        return {"price": _f(px.iloc[-1]) if len(px) else None, "change_pct": None, "ret_1m": None, "ret_3m": None,
                "ret_1y": None, "volatility": None}
    last = float(px.iloc[-1])

    def back(months):
        p = months_back(px, months)
        return _f(last / px.iloc[p] - 1) if p is not None else None

    r = np.log(px / px.shift(1)).dropna().iloc[-63:]
    return {"price": last, "change_pct": _f(last / px.iloc[-2] - 1), "ret_1m": back(1), "ret_3m": back(3),
            "ret_1y": back(12),
            "volatility": _f(r.std() * math.sqrt(252)) if len(r) > 10 else None}


def detail(name: str, quotes, extra: Optional[list[str]] = None) -> dict:
    import yfinance as yf
    from . import stock
    from .tools.yahoo import _info, news

    t = table()
    cfg = t["sectors"].get(name)
    bench = t["benchmark"]
    tickers = list(dict.fromkeys([*(cfg["leaders"] if cfg else []), *(extra or [])]))
    want = tickers + ([bench] if cfg and cfg["etf"] != bench else [])
    # Every part is its own Yahoo request: the year of closes, each company's name (one request per stock), the
    # sector fund's page and its news. All start at once; the page waits for the slowest, not for all in a row.

    def download() -> pd.DataFrame:
        if not want:
            return pd.DataFrame()
        got = yf.download(want, period="13mo", auto_adjust=False, progress=False, threads=True)["Close"]
        return got.to_frame(want[0]) if isinstance(got, pd.Series) else got

    def info_or_empty(tk: str) -> dict:
        try:
            return _info(tk)
        except Exception:
            return {}

    def etf_page() -> Optional[dict]:
        try:
            return stock.detail(cfg["etf"], quotes) if cfg else None
        except Exception:
            return None

    def more_news() -> list[dict]:
        try:
            return [{"title": h["title"], "publisher": h.get("publisher"), "url": h["url"], "time": None}
                    for h in news(cfg["etf"] if cfg else name, 6).get("headlines", [])
                    if h.get("title") and str(h.get("url", "")).startswith("http")]
        except Exception:
            return []
    ex = ThreadPoolExecutor(8)
    f_closes, f_etf, f_news = ex.submit(download), ex.submit(etf_page), ex.submit(more_news)
    f_info = {tk: ex.submit(info_or_empty, tk) for tk in tickers}
    ex.shutdown(wait=False)
    closes = f_closes.result()
    members = []
    for tk in tickers:
        if tk not in closes:
            continue
        s = member_stats(closes[tk])
        info = f_info[tk].result()
        cur, s["price"] = normalize_currency(info.get("currency") or "USD", s["price"])       # pence and agorot as pounds and shekels
        members.append({"ticker": tk, "name": (info.get("shortName") or tk), "currency": cur,
                        **{k: s[k] for k in ("price", "change_pct", "ret_3m", "ret_1y", "volatility")}})
    b = member_stats(closes[bench]) if cfg and bench in closes else None
    etf_detail = f_etf.result()
    headlines: list[dict] = []
    if etf_detail is not None:
        headlines = etf_detail.pop("news", [])
        etf_detail["news"] = []
    headlines += f_news.result()
    seen, uniq = set(), []
    for h in headlines:
        if h["title"] not in seen:
            seen.add(h["title"])
            uniq.append(h)
    return {
        "sector": name, "etf": {"ticker": cfg["etf"], "name": cfg["etf_name"]} if cfg else None,
        "etf_detail": etf_detail,
        "benchmark": {"ticker": bench, "ret_1m": b["ret_1m"], "ret_3m": b["ret_3m"], "ret_1y": b["ret_1y"]} if b else None,
        "members": members, "news": uniq[:8], "source": "Yahoo Finance via yfinance",
    }
