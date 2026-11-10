"""Market-wide screener for "what should I buy now?".

Stage 1 (cheap, whole universe): price-based metrics from one bulk download.
Stage 2 (shortlist only): fundamentals + analyst view, fetched in parallel.
Output: a ranked shortlist with the raw numbers behind every score, so the
agent (and the user) can see WHY a name is there. The agent then runs the
full 8-area brief on the top few.
"""
from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

import numpy as np
import pandas as pd

from .. import config
from ._util import clean, pct, r
from .universe import load

STYLES = ("dip", "long_term", "momentum", "value")


def _panel(tickers: list[str], key: str) -> pd.DataFrame:
    """~14 months of daily closes for the universe, cached for 6 hours."""
    import yfinance as yf
    f = config.data_dir() / "cache" / f"panel_{key}.pkl"
    f.parent.mkdir(parents=True, exist_ok=True)
    if f.exists() and time.time() - f.stat().st_mtime < 6 * 3600:
        df = pd.read_pickle(f)
        if set(tickers) <= set(df.columns):
            return df[tickers]
    frames = []
    for i in range(0, len(tickers), 200):
        part = yf.download(tickers[i:i + 200], period="14mo", auto_adjust=True, progress=False, threads=True)["Close"]
        frames.append(part if isinstance(part, pd.DataFrame) else part.to_frame(tickers[i]))
    df = pd.concat(frames, axis=1)
    df = df.loc[:, ~df.columns.duplicated()]
    df.to_pickle(f)
    return df


def price_table(px: pd.DataFrame) -> pd.DataFrame:
    """Vectorized metrics, one row per ticker."""
    px = px.sort_index().ffill(limit=3)
    px = px.loc[:, px.notna().sum() >= 200]
    last = px.iloc[-1]

    def ret(n):
        return last / px.iloc[-n - 1] - 1

    d = pd.DataFrame({
        "ret_1m": ret(21), "ret_3m": ret(63), "ret_6m": ret(126), "ret_1y": ret(252) if len(px) > 252 else np.nan,
        "mom_12_1": px.iloc[-22] / px.iloc[-253] - 1 if len(px) > 253 else np.nan,
        "off_high": last / px.iloc[-252:].max() - 1,
        "vs_200d": last / px.iloc[-200:].mean() - 1,
        "vol": px.pct_change().iloc[-63:].std() * np.sqrt(252),
    })
    delta = px.diff().iloc[-60:]
    up = delta.clip(lower=0).ewm(alpha=1 / 14, adjust=False).mean().iloc[-1]
    dn = (-delta.clip(upper=0)).ewm(alpha=1 / 14, adjust=False).mean().iloc[-1]
    d["rsi"] = 100 - 100 / (1 + up / dn.replace(0, np.nan))
    d["last"] = last
    return d.replace([np.inf, -np.inf], np.nan)


def stage1(d: pd.DataFrame, style: str, k: int) -> pd.DataFrame:
    if style == "dip":
        # Long-term uptrend (12-1 momentum > 0) that recently pulled back 10-45%.
        m = d[(d.mom_12_1 > 0) & (d.off_high < -0.10) & (d.off_high > -0.45) & (d.ret_1m < 0.02)]
        score = (-m.off_high).rank(pct=True) + m.mom_12_1.rank(pct=True) + (50 - m.rsi).rank(pct=True)
    elif style == "momentum":
        m = d[(d.vs_200d > 0) & (d.mom_12_1 > 0)]
        score = m.mom_12_1.rank(pct=True) + m.ret_3m.rank(pct=True) - m.vol.rank(pct=True) * 0.5
    else:  # long_term / value: steady compounders first, fundamentals decide in stage 2
        m = d[d.ret_1y.notna()]
        score = (m.ret_1y / m.vol).rank(pct=True) + (-m.vol).rank(pct=True) * 0.5
    return m.assign(s1=score).sort_values("s1", ascending=False).head(k)


def _fund(t: str) -> dict:
    from .yahoo import _info
    try:
        i = _info(t)
    except Exception:
        return {}
    return {
        "name": i.get("shortName"), "sector": i.get("sector"), "industry": i.get("industry"),
        "mcap_b": (i.get("marketCap") or 0) / 1e9, "pe_fwd": i.get("forwardPE"), "peg": i.get("trailingPegRatio"),
        "rev_growth": i.get("revenueGrowth"), "op_margin": i.get("operatingMargins"), "roe": i.get("returnOnEquity"),
        "debt_eq": i.get("debtToEquity"), "fcf": i.get("freeCashflow"),
        "upside": (i["targetMeanPrice"] / i["currentPrice"] - 1) if i.get("targetMeanPrice") and i.get("currentPrice") else None,
        "rec": i.get("recommendationMean"),
    }


def quality_score(f: dict, style: str) -> tuple[float, list[str]]:
    """Transparent points, with the reasons listed. Missing data scores 0, never a guess."""
    pts, why = 0.0, []

    def add(cond, p, txt):
        nonlocal pts
        if cond:
            pts += p
            why.append(txt)

    g, om, roe, de, pe, up = (f.get(k) for k in ("rev_growth", "op_margin", "roe", "debt_eq", "pe_fwd", "upside"))
    add(g is not None and g > 0.10, 1.0, f"revenue +{pct(g)}%" if g is not None else "")
    add(g is not None and g > 0.25, 0.5, "fast growth")
    add(om is not None and om > 0.15, 1.0, f"op margin {pct(om)}%" if om is not None else "")
    add(roe is not None and roe > 0.15, 0.5, f"ROE {pct(roe)}%" if roe is not None else "")
    add(de is not None and de < 100, 0.5, "moderate debt")
    add(f.get("fcf") is not None and f["fcf"] > 0, 0.5, "positive FCF")
    add(up is not None and up > 0.15, 0.5, f"analysts see +{pct(up)}%" if up is not None else "")
    if style == "value":
        add(pe is not None and 0 < pe < 15, 1.5, f"fwd P/E {r(pe, 1)}" if pe else "")
    else:
        add(pe is not None and 0 < pe < 35, 0.5, f"fwd P/E {r(pe, 1)}" if pe else "")
    add(g is not None and g < 0, -1.0, "revenue shrinking")
    add(om is not None and om < 0, -1.0, "losing money")
    return pts, [w for w in why if w]


def run(universe: str = "sp500", style: str = "long_term", top: int = 12, avoid_sectors: Optional[list[str]] = None,
        shortlist: int = 45) -> dict:
    if style not in STYLES:
        raise ValueError(f"style must be one of {STYLES}")
    t0 = time.time()
    rows = load(universe)
    meta = {x["ticker"]: x for x in rows}
    tickers = list(meta)
    if universe == "us_all" and len(tickers) > 6000:
        tickers = tickers[:6000]
    px = _panel(tickers, universe)
    d = price_table(px)
    n_scanned = len(d)
    avoid = {s.lower() for s in (avoid_sectors or [])}
    if avoid:
        d = d[[str(meta.get(t, {}).get("sector") or "").lower() not in avoid for t in d.index]]
    cand = stage1(d, style, shortlist)
    with ThreadPoolExecutor(8) as ex:
        funds = dict(zip(cand.index, ex.map(_fund, cand.index)))
    out = []
    for t, row in cand.iterrows():
        f = funds.get(t) or {}
        if avoid and str(f.get("sector") or "").lower() in avoid:
            continue
        if f.get("mcap_b") is not None and f["mcap_b"] and f["mcap_b"] < 0.3:
            continue  # skip micro-caps: data is thin and spreads are wide
        q, why = quality_score(f, style)
        price_why = []
        if style == "dip":
            price_why.append(f"{pct(row.off_high)}% from 52w high, 12-1m trend {pct(row.mom_12_1):+}%")
        elif style == "momentum":
            price_why.append(f"12-1m momentum {pct(row.mom_12_1):+}%")
        out.append({
            "ticker": t, "name": (f.get("name") or meta.get(t, {}).get("name") or "")[:32],
            "sector": f.get("sector") or meta.get(t, {}).get("sector"),
            "score": r(q + float(row.s1), 2), "fundamental_pts": r(q, 1), "price_rank_pts": r(float(row.s1), 2),
            "why": price_why + why,
            "price": r(row["last"]), "ret_1m_pct": pct(row.ret_1m), "ret_1y_pct": pct(row.ret_1y),
            "off_high_pct": pct(row.off_high), "rsi": r(row.rsi, 0), "pe_fwd": r(f.get("pe_fwd"), 1),
            "mcap_b": r(f.get("mcap_b"), 1),
        })
    out.sort(key=lambda x: -(x["score"] or 0))
    return clean({
        "prices_through": str(px.index[-1])[:10], "prices_note": "Screen prices are daily closes cached up to 6 h: run `quote` on the names you keep.",
        "universe": universe, "style": style, "scanned": n_scanned, "shortlisted": len(cand),
        "results": out[:top], "seconds": round(time.time() - t0, 1),
        "method": {"dip": "uptrend (12-1m momentum > 0) now 10-45% below 52w high, then quality checks",
                   "momentum": "above 200-day average with strong 12-1m momentum, lower volatility preferred",
                   "long_term": "best risk-adjusted 1y return, then growth/margins/debt/valuation points",
                   "value": "steady names, then low forward P/E + quality points"}[style],
        "next_step": "Run `brief` on the top 3-5 before suggesting anything. A screen is a starting list, not advice.",
    })
