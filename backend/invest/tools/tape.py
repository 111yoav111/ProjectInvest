"""`tape`: trend, earnings reaction and short interest, from daily bars (the stock, its sector ETF and SPY in one
download), the S&P 500 panel the screener already caches, the day of the last results release (8-K Item 2.02's SEC
acceptance time, through the SEC gate) and FINRA's public short-interest files (one file per settlement date,
fetched once and cached). Labels: tools/signals.py.

  python -m invest.tools tape NVDA
"""
from __future__ import annotations

import calendar
import datetime as dt
import json
import time
from typing import Any, Optional

import numpy as np
import pandas as pd

from . import signals as S
from ._util import cache_dir, clean, r, yahoo_url

PANEL_MAX_AGE = 7 * 86400            # the S&P 500 panel used for the residual-volatility decile
FINRA = "https://cdn.finra.org/equity/otcmarket/biweekly/shrt{d}.csv"
FINRA_PAGE = "https://www.finra.org/finra-data/browse-catalog/equity-short-interest/data"
UA = "ProjectInvest/1.0 (personal, non-commercial)"


# --------------------------------------------------------------------------- pure parts (tests feed samples)
def momentum_12_1(px: pd.Series) -> Optional[float]:
    px = px.dropna()
    return float(px.iloc[-22] / px.iloc[-253] - 1) if len(px) > 253 else None


def to_high(px: pd.Series) -> Optional[float]:
    px = px.dropna()
    return float(px.iloc[-1] / px.iloc[-252:].max()) if len(px) >= 60 else None


def _resid_std(y: pd.Series, m: pd.Series) -> Optional[float]:
    d = pd.concat([y, m], axis=1).dropna()
    if len(d) < 50 or d.iloc[:, 1].var() == 0:
        return None
    beta = d.iloc[:, 0].cov(d.iloc[:, 1]) / d.iloc[:, 1].var()
    return float((d.iloc[:, 0] - beta * d.iloc[:, 1]).std())


def resid_top_decile(panel: Optional[pd.DataFrame], px: pd.Series, days: int = 63) -> Optional[bool]:
    """Is the stock's residual volatility (daily returns net of an equal-weighted S&P 500 market, last 3 months) in the
    top decile of the S&P 500's? None without a panel: never estimated from one stock."""
    if panel is None or panel.shape[1] < 100:
        return None
    rets = panel.sort_index().pct_change(fill_method=None).iloc[-days:]
    m = rets.mean(axis=1)
    vols = [v for v in (_resid_std(rets[c], m) for c in rets.columns) if v is not None]
    own = _resid_std(px.dropna().pct_change(fill_method=None).reindex(rets.index), m)
    if own is None or len(vols) < 100:
        return None
    return bool(own >= np.percentile(vols, 90))


def day0(accepted: str, sessions: pd.DatetimeIndex) -> Optional[pd.Timestamp]:
    """The first session that could react to a release accepted at `accepted` (UTC ISO time): after 16:00 New York
    time it is the next session."""
    from zoneinfo import ZoneInfo
    try:
        t = dt.datetime.fromisoformat(str(accepted).replace("Z", "+00:00"))
    except ValueError:
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    ny = t.astimezone(ZoneInfo("America/New_York"))
    d = ny.date() + (dt.timedelta(days=1) if ny.time() >= dt.time(16, 0) else dt.timedelta(0))
    later = sessions[sessions.normalize() >= pd.Timestamp(d)]
    return later[0] if len(later) else None


def reaction(px: pd.Series, bench: pd.Series, d0: pd.Timestamp) -> tuple[Optional[float], Optional[int]]:
    """(z-score of the 3-day return [day -1 .. day +1] net of the benchmark vs the stock's own 3-day history,
    trading days since day 0)."""
    d = pd.concat([px, bench], axis=1).dropna()
    if d0 not in d.index:
        return None, None
    i = d.index.get_loc(d0)
    since = len(d) - 1 - i
    if i < 2 or i + 1 >= len(d):
        return None, since
    three = d.pct_change(3, fill_method=None)
    net = three.iloc[:, 0] - three.iloc[:, 1]
    ev = float(net.iloc[i + 1])
    hist = net.drop(net.index[max(0, i - 2):i + 5]).dropna()
    if len(hist) < 100 or hist.std() == 0:
        return None, since
    return float((ev - hist.mean()) / hist.std()), since


def settlement_days(today: dt.date, months: int = 4) -> list[list[dt.date]]:
    """FINRA's settlement dates (mid-month and month end), newest first. Each is a group of candidate days: the base
    date and the 4 days before it (a weekend or holiday moves the date earlier). Only days at least 6 days old (the
    files are published about a week after settlement)."""
    out: list[list[dt.date]] = []
    y, m = today.year, today.month
    for _ in range(months):
        for base in (dt.date(y, m, calendar.monthrange(y, m)[1]), dt.date(y, m, 15)):
            group = [d for d in (base - dt.timedelta(days=b) for b in range(5))
                     if d.weekday() < 5 and d <= today - dt.timedelta(days=6)]
            if group:
                out.append(group)
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    return out


def parse_finra(text: str) -> dict[str, list]:
    """A FINRA short-interest file -> {symbol: [days to cover, short shares]}."""
    import csv
    import io
    rd = csv.DictReader(io.StringIO(text), delimiter="|")
    out: dict[str, list] = {}
    for row in rd:
        sym = (row.get("symbolCode") or "").strip()
        try:
            dtc = float(row.get("daysToCoverQuantity") or "")
        except ValueError:
            continue
        try:
            q = int(float(row.get("currentShortPositionQuantity") or 0))
        except ValueError:
            q = None
        if sym:
            out[sym] = [dtc, q]
    return out


# --------------------------------------------------------------------------- network parts
def _finra_file(d: dt.date) -> Optional[dict]:
    """One settlement date's file, fetched once and kept (compact) in the cache folder. None: not published."""
    import httpx
    f = cache_dir() / f"finra_si_{d:%Y%m%d}.json"
    miss = f.with_suffix(".miss")
    if f.exists():
        try:
            return json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            pass
    if miss.exists() and time.time() - miss.stat().st_mtime < 86400:
        return None
    resp = httpx.get(FINRA.format(d=f"{d:%Y%m%d}"), timeout=60, headers={"User-Agent": UA})
    if resp.status_code in (403, 404):
        miss.write_text("", encoding="utf-8")
        return None
    resp.raise_for_status()
    data = parse_finra(resp.text)
    if not data:
        miss.write_text("", encoding="utf-8")
        return None
    f.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
    return data


def short_series(ticker: str, today: dt.date, need: int = 3, max_fetch: int = 10) -> list[tuple[str, float]]:
    """The last `need` days-to-cover values for a US symbol, oldest first."""
    keys = [ticker, ticker.replace("-", "."), ticker.replace("-", "/"), ticker.replace("-", "")]
    found: list[tuple[str, float]] = []
    fetched = 0
    for group in settlement_days(today):
        for d in group:
            if not (cache_dir() / f"finra_si_{d:%Y%m%d}.json").exists():
                if fetched >= max_fetch:
                    return list(reversed(found))
                fetched += 1
            data = _finra_file(d)
            if data is None:
                continue
            row = next((data[k] for k in keys if k in data), None)
            if row is None:
                return list(reversed(found))        # a published file without the symbol: not on FINRA's list
            found.append((d.isoformat(), float(row[0])))
            break
        if len(found) >= need:
            break
    return list(reversed(found))


def _panel() -> Optional[pd.DataFrame]:
    from .. import config
    f = config.data_dir() / "cache" / "panel_sp500.pkl"
    if not f.exists() or time.time() - f.stat().st_mtime > PANEL_MAX_AGE:
        return None
    try:
        return pd.read_pickle(f)
    except Exception:
        return None


def _bars(tickers: list[str]) -> pd.DataFrame:
    import yfinance as yf
    df = yf.download(tickers, period="2y", auto_adjust=True, progress=False)["Close"]
    return df.to_frame(tickers[0]) if isinstance(df, pd.Series) else df


def _release(ticker: str, settings: Optional[dict]) -> tuple[Optional[str], Optional[str], Optional[str]]:
    """(acceptance time, filing index URL, why not) of the newest 8-K Item 2.02 (results release)."""
    from ..disclosures import sec
    from . import edgar
    try:
        ua = edgar.ua(settings)
    except sec.NeedsContact:
        return None, None, "earnings day: needs SEC contact in Settings"
    c, sub = edgar.submissions(ticker, ua)
    if c is None:
        return None, None, "no SEC filer (non-US listing)"
    rows = edgar.filings_since(c, sub, ua, dt.date.today() - dt.timedelta(days=200), max_pages=1)
    r8 = next((x for x in rows if x["form"] == "8-K" and "2.02" in str(x["items"] or "").split(",") and x["accepted"]), None)
    return (r8["accepted"], r8["index"], None) if r8 else (None, None, "no 8-K Item 2.02 in 200 days")


def tape(ticker: str, settings: Optional[dict] = None, mcap: Optional[float] = None, short_pct_yahoo: Optional[float] = None) -> dict:
    from .fresh import _ny
    from .move import _sector_etf
    from .yahoo import _info, _minor_div, price_metrics
    today = _ny().date()
    etf, etf_name = _sector_etf(ticker)
    df = _bars(list(dict.fromkeys([ticker, "SPY", *([etf] if etf else [])])))
    try:
        div = _minor_div(_info(ticker).get("currency"))
    except Exception:
        div = 1.0
    px = df[ticker].dropna() / div if ticker in df else pd.Series(dtype=float)
    bench_name = etf or "SPY"
    bench = df[bench_name].dropna() if bench_name in df else pd.Series(dtype=float)
    asof = str(px.index[-1])[:10] if len(px) else None
    out: dict[str, Any] = {"t": ticker}
    if len(px) >= 30:
        out["px"] = price_metrics(px, df["SPY"].dropna() if "SPY" in df else None)
    m, mb = momentum_12_1(px), momentum_12_1(bench)
    panel = _panel()
    rv = resid_top_decile(panel, px)
    out["trend"] = S.trend(None if m is None or mb is None else (m - mb) * 100, to_high(px), rv, asof, bench_name)
    if rv is None:
        out["trend_note"] = "residual-vol decile not judged: run `scan` (S&P 500 panel) within 7 days"
    acc, idx, why = _release(ticker, settings)
    if acc and len(px):
        d0 = day0(acc, px.index)
        z, since = reaction(px, bench, d0) if d0 is not None else (None, None)
        out["earn"] = S.earnings_reaction(z, since, mcap, str(d0)[:10] if d0 is not None else acc[:10])
    else:
        out["earn"] = S.sig(S.NONE, why or "no dated results release")
    us = "." not in ticker and not ticker.endswith("-USD") and "=" not in ticker and "^" not in ticker
    series = []
    if us:
        try:
            series = short_series(ticker, today)
        except Exception as e:
            out["si_note"] = f"FINRA file did not load ({type(e).__name__})"
    if len(series) >= 3:
        out["si"] = {**S.short_interest(series), "src": "finra"}
    elif short_pct_yahoo is not None:
        out["si"] = S.sig(S.NONE, f"Yahoo short interest {short_pct_yahoo}% of float; days to cover n/a", src="yahoo")
    else:
        out["si"] = S.sig(S.NONE, "short interest not available")
    out["src"] = [yahoo_url(ticker, "chart"), *([idx] if idx else []), *([FINRA_PAGE] if len(series) >= 3 else [])]
    if etf_name:
        out["sector"] = etf_name
    return clean(out)
