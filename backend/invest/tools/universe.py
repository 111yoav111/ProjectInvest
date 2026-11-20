"""Stock universes for market-wide scans: S&P 500, Nasdaq-100, all US listed,
or the user's watchlist + holdings. Lists are cached in DATA_DIR for a week."""
from __future__ import annotations

import io
import json
import time
from pathlib import Path

import httpx
import pandas as pd

from .. import config

SP500_CSV = "https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv"
NDX_WIKI = "https://en.wikipedia.org/wiki/Nasdaq-100"
US_ALL = "https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt"
WEEK = 7 * 86400
UNIVERSES = ("sp500", "nasdaq100", "us_all", "watchlist")


def _dir() -> Path:
    p = config.data_dir() / "universe"
    p.mkdir(parents=True, exist_ok=True)
    return p


def yahoo_symbol(s: str) -> str:
    """BRK.B -> BRK-B (Yahoo's spelling)."""
    return s.strip().upper().replace(".", "-")


def _get(url: str) -> str:
    r = httpx.get(url, timeout=60, follow_redirects=True,
                  headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) ProjectInvest/0.1"})
    r.raise_for_status()
    return r.text


def load(name: str, refresh: bool = False) -> list[dict]:
    """-> [{ticker, name, sector, industry}] (sector/industry may be missing)."""
    if name not in UNIVERSES:
        raise ValueError(f"universe must be one of {UNIVERSES}")
    if name == "watchlist":
        return _watchlist()
    f = _dir() / f"{name}.json"
    if f.exists() and not refresh and time.time() - f.stat().st_mtime < WEEK:
        return json.loads(f.read_text(encoding="utf-8"))
    rows = {"sp500": _sp500, "nasdaq100": _ndx, "us_all": _us_all}[name]()
    f.write_text(json.dumps(rows), encoding="utf-8")
    return rows


def _sp500() -> list[dict]:
    df = pd.read_csv(io.StringIO(_get(SP500_CSV)))
    return [{"ticker": yahoo_symbol(r.Symbol), "name": r.Security, "sector": r._3, "industry": r._4}
            for r in df.itertuples()]


def _ndx() -> list[dict]:
    tables = pd.read_html(io.StringIO(_get(NDX_WIKI)))
    for t in tables:
        cols = {c.lower(): c for c in map(str, t.columns)}
        if "ticker" in cols and ("company" in cols or "security" in cols):
            name_col = cols.get("company") or cols.get("security")
            sec = next((cols[c] for c in cols if "sector" in c), None)
            ind = next((cols[c] for c in cols if "industry" in c), None)
            return [{"ticker": yahoo_symbol(str(r[cols["ticker"]])), "name": r[name_col],
                     "sector": r[sec] if sec else None, "industry": r[ind] if ind else None}
                    for _, r in t.iterrows()]
    raise RuntimeError("Nasdaq-100 table not found on Wikipedia (layout changed?)")


def _us_all() -> list[dict]:
    df = pd.read_csv(io.StringIO(_get(US_ALL)), sep="|", dtype=str).dropna(subset=["Symbol"])
    df = df[(df["ETF"] == "N") & (df["Test Issue"] == "N") & (df["Financial Status"].fillna("N").isin(["N", ""]))]
    df = df[~df["Symbol"].str.contains(r"[\$\^\.]", regex=True) & (df["Symbol"].str.len() <= 5)]
    # Drop warrants/units/rights/preferreds by name.
    df = df[~df["Security Name"].str.contains(r"Warrant|Unit|Right|Preferred|Depositary Shares? Rep", case=False, regex=True)]
    return [{"ticker": yahoo_symbol(s), "name": n} for s, n in zip(df["Symbol"], df["Security Name"])]


def _watchlist() -> list[dict]:
    from ..db import DB
    db = DB(config.db_path())
    try:
        return db.all("SELECT a.ticker, a.name, a.sector, a.industry FROM assets a WHERE a.ticker IN "
                      "(SELECT ticker FROM watchlist UNION SELECT DISTINCT ticker FROM transactions)")
    finally:
        db.close()
