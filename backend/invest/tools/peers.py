"""Scan area #8: competitors and how they are doing, side by side.

Peers = Yahoo industry leaders (by market weight) for the company's industry,
plus/minus the user's own overrides (stored in settings: peers_overrides)."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from typing import Optional

import pandas as pd

from .. import config
from ..db import DB
from ..prices import confirmed_upside
from ._util import cached, clean, pct, r, yahoo_url
from .yahoo import _info, price_metrics


def overrides(db: Optional[DB] = None) -> dict:
    if db is None:                     # opened here, so closed here (no connection left behind per call)
        own = DB(config.db_path())
        try:
            return overrides(own)
        finally:
            own.close()
    return db.get_json("peers_overrides", {})


def set_overrides(ticker: str, add: list[str], remove: list[str], db: Optional[DB] = None) -> dict:
    if db is None:
        own = DB(config.db_path())
        try:
            return set_overrides(ticker, add, remove, own)
        finally:
            own.close()
    o = db.get_json("peers_overrides", {})
    cur = o.get(ticker, {"add": [], "remove": []})
    cur["add"] = sorted((set(cur["add"]) | {a.upper() for a in add}) - {x.upper() for x in remove})
    cur["remove"] = sorted((set(cur["remove"]) | {x.upper() for x in remove}) - {a.upper() for a in add})
    o[ticker] = cur
    db.set_json("peers_overrides", o)
    return cur


def find_peers(ticker: str, n: int = 6) -> dict:
    import yfinance as yf
    i = _info(ticker)
    key = i.get("industryKey")
    auto: list[str] = []
    if key:
        def top():
            tc = yf.Industry(key).top_companies
            if tc is None or not len(tc.index):         # a refused or empty answer is never kept for the week
                raise LookupError(f"Yahoo gave no top companies for the industry {key}")
            return list(tc.index)
        try:
            auto = cached(f"industry-v2:{key}", 7 * 86400, top)     # v2: older caches may hold a kept []
        except Exception:
            auto = []
    base = ticker.split(".")[0].upper()
    auto = [t for t in auto if t.upper() != ticker.upper() and t.split(".")[0].upper() != base]
    ov = overrides().get(ticker, {"add": [], "remove": []})
    chosen = [t for t in auto if t not in ov["remove"]][:n]
    for a in ov["add"]:
        if a not in chosen:
            chosen.append(a)
    return {"ticker": ticker, "industry": i.get("industry"), "industry_key": key, "peers": chosen,
            "auto": auto[:n], "user_added": ov["add"], "user_removed": ov["remove"]}


def compare(ticker: str, n: int = 6) -> dict:
    """Peer table: price momentum + growth/margins/valuation, computed here."""
    import yfinance as yf
    p = find_peers(ticker, n)
    tickers = [ticker] + p["peers"]
    with ThreadPoolExecutor(8) as ex:
        infos = dict(zip(tickers, ex.map(lambda t: _safe_info(t), tickers)))
    px = yf.download(tickers, period="14mo", auto_adjust=True, progress=False)["Close"]
    if isinstance(px, pd.Series):
        px = px.to_frame(tickers[0])
    rows = []
    for t in tickers:
        i = infos.get(t) or {}
        m = price_metrics(px[t].dropna()) if t in px else {}
        rows.append({
            "ticker": t, "name": (i.get("shortName") or "")[:28], "mcap_b": r((i.get("marketCap") or 0) / 1e9, 1) or None,
            "ret_3m_pct": (m.get("ret_pct") or {}).get("3m"), "ret_1y_pct": (m.get("ret_pct") or {}).get("1y"),
            "off_high_pct": m.get("off_52w_high_pct"),
            "rev_growth_pct": pct(i.get("revenueGrowth")), "op_margin_pct": pct(i.get("operatingMargins")),
            "pe_fwd": r(i.get("forwardPE"), 1), "analyst_upside_pct": pct(confirmed_upside(i)),
        })
    me, others = rows[0], rows[1:]

    def med(k):
        v = [x[k] for x in others if x.get(k) is not None]
        return r(float(pd.Series(v).median()), 1) if v else None

    keys = ("ret_3m_pct", "ret_1y_pct", "rev_growth_pct", "op_margin_pct", "pe_fwd")
    vs = {k: {"self": me.get(k), "peer_median": med(k)} for k in keys}
    # Who is pulling ahead: fastest revenue growth + best 3m momentum among peers.
    leaders = {
        "fastest_growth": max((x for x in others if x.get("rev_growth_pct") is not None), key=lambda x: x["rev_growth_pct"], default={}).get("ticker"),
        "best_3m": max((x for x in others if x.get("ret_3m_pct") is not None), key=lambda x: x["ret_3m_pct"], default={}).get("ticker"),
    }
    return clean({"ticker": ticker, "industry": p["industry"], "peers_source": "Yahoo industry leaders + your overrides",
                  "user_added": p["user_added"], "user_removed": p["user_removed"],
                  "no_peers": None if others else "Yahoo listed no industry peers this time; none compared",
                  "table": rows, "self_vs_peer_median": vs, "leaders": leaders,
                  "note": "Numbers only. Use web search for competitors' launches, wins, and losses.",
                  "sources": [yahoo_url(t) for t in tickers[:4]]})


def _safe_info(t: str) -> dict:
    try:
        return _info(t)
    except Exception:
        return {}
