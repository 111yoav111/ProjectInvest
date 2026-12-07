"""`move`: how unusual one day's move was, and what is timestamped inside its window.

  move NVDA --date 2026-11-20

- size: the day's return as a z-score against the stock's own daily volatility (the 60 sessions before the day),
  and how many of the 250 sessions before it moved as much;
- net of the market (the home market's index; the S&P 500 for US stocks) and of the sector (its US sector fund),
  plain difference and beta-adjusted;
- the window: from the previous session's close to this session's close (exchange time). Only what is timestamped
  inside it can be called a cause: the company's own SEC filings (accepted time) and headlines (published time).
  Nothing inside: "cause not confirmed".
"""
from __future__ import annotations

import datetime as dt
import math
from typing import Any, Callable, Optional

from ._util import clean, pct, r, yahoo_url

LOOKBACK = 60
# home market index and session close (exchange time) by ticker suffix; US listings have no suffix
MARKETS = {"": ("SPY", "S&P 500 (SPY)", "America/New_York", "16:00"),
           ".TA": ("^TA125.TA", "TA-125", "Asia/Jerusalem", "17:25"),
           ".L": ("^FTSE", "FTSE 100", "Europe/London", "16:30"),
           ".DE": ("^GDAXI", "DAX", "Europe/Berlin", "17:30"),
           ".PA": ("^FCHI", "CAC 40", "Europe/Paris", "17:30"),
           ".AS": ("^AEX", "AEX", "Europe/Amsterdam", "17:30"),
           ".T": ("^N225", "Nikkei 225", "Asia/Tokyo", "15:30"),
           ".HK": ("^HSI", "Hang Seng", "Asia/Hong_Kong", "16:00"),
           ".TO": ("^GSPTSE", "S&P/TSX", "America/Toronto", "16:00")}


def _std(x: list[float]) -> Optional[float]:
    if len(x) < 2:
        return None
    m = sum(x) / len(x)
    return math.sqrt(sum((v - m) ** 2 for v in x) / (len(x) - 1))


def stats(close: list[float], i: int, mkt: Optional[list[Optional[float]]] = None, sec: Optional[list[Optional[float]]] = None,
          open_: Optional[list[float]] = None, vol: Optional[list[float]] = None) -> dict:
    """Pure: the move of session i (series aligned on the stock's sessions, oldest first)."""
    if i < 1 or i >= len(close):
        raise ValueError("no session before this one: cannot measure the move")
    rets = [close[k] / close[k - 1] - 1 for k in range(1, len(close))]        # rets[k-1] = return of session k
    ret = rets[i - 1]
    prior = rets[max(0, i - 1 - LOOKBACK):i - 1]
    out: dict[str, Any] = {"move_pct": pct(ret, 2), "close": r(close[i]), "prev_close": r(close[i - 1])}
    sd = _std(prior)
    if sd and len(prior) >= 20:
        out["z"] = r(ret / sd, 1)
        out["daily_vol_pct"] = pct(sd, 2)
        out["z_basis"] = f"move / std of the {len(prior)} daily returns before the day"
    else:
        out["z"] = None
        out["z_note"] = "fewer than 20 sessions before the day: no z-score"
    year = rets[max(0, i - 1 - 250):i - 1]
    if year:
        out["as_big_in_prior"] = f"{sum(abs(x) >= abs(ret) for x in year)} of {len(year)} sessions"
    if open_:
        out["gap_pct"] = pct(open_[i] / close[i - 1] - 1, 2)
        out["open_to_close_pct"] = pct(close[i] / open_[i] - 1, 2)
    if vol and i >= 21:
        avg = sum(vol[i - 20:i]) / 20
        if avg:
            out["volume_vs_20d"] = r(vol[i] / avg, 1)

    def against(bench: Optional[list[Optional[float]]], name: str) -> None:
        if not bench or bench[i] is None or bench[i - 1] is None or not bench[i - 1]:
            out[name] = "not available"
            return
        b = bench[i] / bench[i - 1] - 1
        pairs = [(rets[k - 1], bench[k] / bench[k - 1] - 1) for k in range(max(1, i - LOOKBACK), i)
                 if bench[k] is not None and bench[k - 1]]
        row: dict[str, Any] = {"move_pct": pct(b, 2), "net_pct": pct(ret - b, 2)}
        if len(pairs) >= 20:
            xs, ys = [p[1] for p in pairs], [p[0] for p in pairs]
            mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
            var = sum((x - mx) ** 2 for x in xs)
            if var:
                beta = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / var
                res = [y - beta * x for x, y in zip(xs, ys)]
                abn = ret - beta * b
                row.update({"beta_60d": r(beta, 2), "beta_adj_net_pct": pct(abn, 2)})
                rs = _std(res)
                if rs:
                    row["beta_adj_z"] = r(abn / rs, 1)
        out[name] = row
    against(mkt, "market")
    against(sec, "sector")
    return out


def window(prev_day: str, day: str, tz: str, close_hm: str) -> dict:
    from zoneinfo import ZoneInfo
    z = ZoneInfo(tz)
    h, m = map(int, close_hm.split(":"))
    a = dt.datetime.combine(dt.date.fromisoformat(prev_day), dt.time(h, m), z)
    b = dt.datetime.combine(dt.date.fromisoformat(day), dt.time(h, m), z)
    return {"from": f"{a:%Y-%m-%d %H:%M} {tz}", "to": f"{b:%Y-%m-%d %H:%M} {tz}", "from_ts": a.timestamp(), "to_ts": b.timestamp()}


def _prices(tickers: list[str], start: dt.date, end: dt.date):
    import yfinance as yf
    return yf.download(tickers, start=start.isoformat(), end=end.isoformat(), auto_adjust=True, progress=False, group_by="column")


def _sector_etf(ticker: str) -> tuple[Optional[str], Optional[str]]:
    try:
        from .. import sector
        from .yahoo import _info
        name = _info(ticker).get("sector")
        row = sector.table()["sectors"].get(name) if name else None
        return (row["etf"], f"{name} ({row['etf']})") if row and row["etf"] != ticker else (None, None)
    except Exception:
        return None, None


def _news(ticker: str) -> list[dict]:
    from .yahoo import news
    return news(ticker, 25).get("headlines") or []


def _filings(ticker: str, a: float, b: float) -> tuple[list[dict], Optional[str]]:
    """The company's own SEC filings accepted inside the window (through the SEC gate, with the user's contact)."""
    from ..disclosures import sec
    from . import filing
    try:
        ua = filing._ua()
    except ValueError:
        return [], "SEC filings not checked: add the SEC contact in Settings > Data sources"
    try:
        c = sec.cik(ticker, ua)
        if c is None:
            return [], "no SEC filer for this ticker: SEC filings not checked"
        sub = sec._cached(f"sub:{c}", lambda: sec._get(f"https://data.sec.gov/submissions/CIK{c:010d}.json", ua))
    except Exception as e:
        return [], f"SEC filings did not load ({type(e).__name__})"
    rc = sub["filings"]["recent"]
    out = []
    for i in range(len(rc["form"])):
        acc_t = (rc.get("acceptanceDateTime") or [""] * len(rc["form"]))[i]
        try:
            ts = dt.datetime.fromisoformat(str(acc_t).replace("Z", "+00:00")).timestamp()
        except ValueError:
            continue
        if a < ts <= b:
            acc = rc["accessionNumber"][i]
            out.append({"form": rc["form"][i], "items": (rc.get("items") or [""] * len(rc["form"]))[i] or None,
                        "accepted_utc": str(acc_t)[:16].replace("T", " "),
                        "url": f"https://www.sec.gov/Archives/edgar/data/{c}/{acc.replace('-', '')}/{acc}-index.htm"})
    return out[:12], None


def explain(ticker: str, date: Optional[str] = None, prices: Callable = _prices, news: Callable = _news,
            filings: Callable = _filings, sector_etf: Callable = _sector_etf) -> dict:
    import pandas as pd
    suffix = "." + ticker.rsplit(".", 1)[1] if "." in ticker else ""
    bench, bench_name, tz, close_hm = MARKETS.get(suffix, MARKETS[""])
    gaps: list[str] = []
    if suffix not in MARKETS:
        gaps.append(f"no home-market index known for {suffix} listings: compared with the S&P 500 and US close time")
    etf, etf_name = (sector_etf(ticker) if not suffix else (None, None))
    day = dt.date.fromisoformat(date) if date else dt.date.today()
    df = prices([x for x in [ticker, bench, etf] if x], day - dt.timedelta(days=420), day + dt.timedelta(days=1))
    close = df["Close"] if isinstance(df.columns, pd.MultiIndex) else df
    if ticker not in close or close[ticker].dropna().empty:
        raise KeyError(f"no daily prices for {ticker}")
    px = close[ticker].dropna()
    px = px[px.index.date <= day]
    sessions = [d.date().isoformat() for d in px.index]
    if not sessions:
        raise KeyError(f"no session on or before {day}")
    if date and sessions[-1] != date:
        raise ValueError(f"{ticker} did not trade on {date} (the session before is {sessions[-1]}): pick a trading day")
    i = len(sessions) - 1
    idx = px.index
    col = lambda k, t: [None if pd.isna(v) else float(v) for v in df[k][t].reindex(idx)] if isinstance(df.columns, pd.MultiIndex) and t in df[k] else None  # noqa: E731
    s = stats([float(v) for v in px], i, col("Close", bench), col("Close", etf) if etf else None,
              col("Open", ticker), col("Volume", ticker))
    w = window(sessions[i - 1], sessions[i], tz, close_hm)
    if sessions[i] == dt.date.today().isoformat() and dt.datetime.now(dt.timezone.utc).timestamp() < w["to_ts"]:
        s["partial"] = "the session is still open: the move is not final"
    a, b = w.pop("from_ts"), w.pop("to_ts")
    try:
        feed = [h for h in news(ticker) if h.get("time")]
        heads = [h for h in feed if a < float(h["time"]) <= b]
        oldest = min((float(h["time"]) for h in feed), default=None)
        if oldest is None or oldest > a:
            # the feed holds only the newest headlines: a window older than its oldest one was never searched
            reach = dt.datetime.fromtimestamp(oldest, dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC") if oldest else None
            gaps.append(f"headlines reach back only to {reach}: the window's start was not searched" if reach
                        else "no dated headlines loaded: headlines not searched")
    except Exception as e:
        heads = []
        gaps.append(f"headlines did not load ({type(e).__name__})")
    fl, why = filings(ticker, a, b)
    if why:
        gaps.append(why)
    found = bool(heads or fl)
    out: dict[str, Any] = {
        "ticker": ticker, "session": sessions[i], "prev_session": sessions[i - 1], **s,
        "market_index": bench_name, "sector_fund": etf_name or "not available (non-US listing or sector not known)",
        "window": w,
        "in_window": {"sec_filings": fl,
                      "headlines": [{"time_utc": dt.datetime.fromtimestamp(float(h["time"]), dt.timezone.utc).strftime("%Y-%m-%d %H:%M"),
                                     "title": h.get("title"), "publisher": h.get("publisher"), "url": h.get("url")} for h in heads[:8]]},
        "cause_rule": "Name a cause only if its timestamp is inside `window` (a filing's accepted time, an article's "
                      "published time). Nothing inside: say 'cause not confirmed'. Headlines are leads, the filing is the source.",
        "cause_status": "candidates inside the window" if found else "cause not confirmed (nothing timestamped inside the window)",
        "sources": [yahoo_url(ticker, "history")],
    }
    if gaps:
        out["data_gaps"] = gaps
    return clean(out)
