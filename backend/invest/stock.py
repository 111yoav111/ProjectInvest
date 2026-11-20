"""Stock page data for the web app (PC server): price, pre/after-hours, ranges,
returns, fundamentals, analysts and news, from yfinance. Same shape as the
phone app's StockDetail / StockSeries (web/src/api.ts)."""
from __future__ import annotations

import datetime as dt
import logging
import math
import time
from typing import Optional

import pandas as pd

from .prices import normalize_currency, us_extended_eligible

log = logging.getLogger("invest.stock")

SERIES = {  # range -> (period, interval, prepost)
    "1D": ("1d", "5m", True), "5D": ("5d", "30m", False), "1M": ("1mo", "1d", False),
    "6M": ("6mo", "1d", False), "1Y": ("1y", "1d", False), "5Y": ("5y", "1wk", False),
}
STATE = {"REGULAR": "open", "PRE": "pre", "PREPRE": "closed", "POST": "post", "POSTPOST": "closed", "CLOSED": "closed"}


def _f(x) -> Optional[float]:
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(x) or math.isinf(x) else x


def ext_from_info(i: dict, price: float, div: float) -> Optional[dict]:
    """Pre-market / after-hours trade from Yahoo's quote fields (if any).
    PRE/PREPRE -> pre-market price; POST/POSTPOST/CLOSED -> after-hours price."""
    state = i.get("marketState", "") or ""
    if state.startswith("PRE"):
        session, key, tkey = "pre", "preMarketPrice", "preMarketTime"
    elif state.startswith("POST") or state == "CLOSED":
        session, key, tkey = "post", "postMarketPrice", "postMarketTime"
    else:
        return None
    p = _f(i.get(key))
    if not p or not price:
        return None
    v = p / div
    if abs(v / price - 1) < 1e-9:
        return None
    return {"session": session, "price": v, "change_pct": v / price - 1, "time": i.get(tkey)}


def detail(ticker: str, quotes) -> dict:
    """Everything the stock page shows. Built from whatever Yahoo answers: company details,
    price history, analysts and news are fetched separately, so one failing part (Yahoo's
    company-details server is the one that most often times out) never blanks the page.
    What is missing is listed in "gaps". Works the same on weekends: prices are the last close."""
    import yfinance as yf
    from . import yahoo_direct
    from .tools.yahoo import news, price_metrics
    t = yf.Ticker(ticker)
    gaps: list[str] = []
    try:
        i = t.info or {}
    except Exception as e:
        log.warning("company details failed for %s: %s", ticker, e)
        i = {}
    if not i or (i.get("quoteType") is None and i.get("shortName") is None):
        # Company details did not come (or Yahoo has none for this symbol): the chart's own header
        # still has the name, currency, exchange, 52-week range and today's high/low.
        try:
            m = yahoo_direct.quote(ticker)            # raises KeyError when the symbol does not exist
        except KeyError:
            raise KeyError(f"Ticker {ticker!r} not found")
        i = {"shortName": m["name"], "currency": m["currency"], "fullExchangeName": m["exchange"],
             "quoteType": m["type"], "fiftyTwoWeekLow": m["low_52w"], "fiftyTwoWeekHigh": m["high_52w"],
             "dayHigh": m["day_high"], "dayLow": m["day_low"], "volume": m["volume"], "regularMarketPrice": m["price"],
             "previousClose": m["prev_close"], "regularMarketTime": m["time"]}
        gaps.append("Company details, ratios and analyst data did not load from Yahoo this time; prices and news are shown.")
    cur_raw = i.get("currency")
    cur, _ = normalize_currency(cur_raw, None)
    div = 100.0 if cur_raw in ("ILA", "GBp", "GBX", "ZAc") else 1.0
    q = quotes.get([ticker]).get(ticker)
    price = q.price if q else (_f(i.get("currentPrice") or i.get("regularMarketPrice")) or 0) / div
    prev = q.prev_close if q else (_f(i.get("previousClose")) or 0) / div or None
    try:
        hist = t.history(period="2y", auto_adjust=True)["Close"].dropna()      # >1y so the 1-year return exists
    except Exception as e:
        log.warning("price history failed for %s: %s", ticker, e)
        hist = pd.Series(dtype=float)
        gaps.append("Price history did not load: returns and trend are missing.")
    m = price_metrics(hist / div) if len(hist) > 30 else {}
    lo, hi = _f(i.get("fiftyTwoWeekLow")), _f(i.get("fiftyTwoWeekHigh"))
    target = _f(i.get("targetMeanPrice"))
    about = i.get("longBusinessSummary") or ""
    pct = lambda v: None if v is None else v / 100                        # noqa: E731  (price_metrics gives percent numbers)
    # News comes in on weekends and holidays too: two routes, so a closed market or one slow server never hides it.
    headlines: list[dict] = []
    try:
        headlines = [{**h, "time": h.get("time")} for h in news(ticker, 6).get("headlines", [])]
    except Exception as e:
        log.info("news via yfinance failed for %s: %s", ticker, e)
    if not headlines:
        try:
            headlines = yahoo_direct.news(ticker, 6)
        except Exception as e:
            log.warning("news failed for %s: %s", ticker, e)
            gaps.append("News did not load this time.")
    try:
        mix = analyst_mix(ticker)
    except Exception:
        mix = {}
    return {
        "ticker": ticker, "name": i.get("longName") or i.get("shortName") or ticker,
        "exchange": i.get("fullExchangeName") or i.get("exchange"), "currency": cur,
        "kind": {"EQUITY": "stock", "ETF": "etf", "CRYPTOCURRENCY": "crypto"}.get(i.get("quoteType", ""), "other"),
        "sector": i.get("sector") or i.get("category"), "industry": i.get("industry"),
        "quote": {"price": price, "prev_close": prev, "change_pct": (price / prev - 1) if prev else None,
                  "market_state": STATE.get(i.get("marketState", ""), "closed") if i.get("quoteType") != "CRYPTOCURRENCY" else "24h",
                  "market_time": i.get("regularMarketTime"),
                  # Yahoo's quote fields first; else the 5-minute-bar trade the price cache found.
                  "ext": ext_from_info(i, price, div) or (q.ext if q else None)},
        "day": {"high": (_f(i.get("dayHigh")) or 0) / div or None, "low": (_f(i.get("dayLow")) or 0) / div or None,
                "volume": _f(i.get("volume"))},
        "range_52w": [lo / div, hi / div] if lo and hi else None,
        "stats": {"ret_1m": pct((m.get("ret_pct") or {}).get("1m")), "ret_3m": pct((m.get("ret_pct") or {}).get("3m")),
                  "ret_1y": pct((m.get("ret_pct") or {}).get("1y")), "off_high": (price / (hi / div) - 1) if hi else None,
                  "volatility": pct(m.get("volatility_ann_pct"))},
        "fundamentals": {"market_cap": _big(i.get("marketCap")), "pe_ttm": _f(i.get("trailingPE")), "pe_fwd": _f(i.get("forwardPE")),
                         "dividend_yield_pct": _f(i.get("dividendYield")), "beta": _f(i.get("beta")),
                         "about": about[:500] + ("…" if len(about) > 500 else ""),
                         "rev_growth": _f(i.get("revenueGrowth")), "op_margin": _f(i.get("operatingMargins")),
                         "net_margin": _f(i.get("profitMargins")), "debt_to_equity": _f(i.get("debtToEquity")),
                         "free_cash_flow": _big(i.get("freeCashflow"))},
        "analysts": {"n": i.get("numberOfAnalystOpinions"), "target_mean": target / div if target else None,
                     "upside_pct": (target / div / price - 1) if target and price else None,
                     "rating": i.get("recommendationKey"), **mix},
        "about": {"summary": about, "url": f"https://finance.yahoo.com/quote/{ticker}/profile", "source": "Yahoo Finance"}
                 if about else None,
        "profile": {"country": i.get("country"), "employees": i.get("fullTimeEmployees"), "website": i.get("website")},
        "technicals": technicals((hist / div).tolist()) if len(hist) > 30 else None,
        "news": [{"title": h["title"], "publisher": h.get("publisher"), "url": h["url"], "time": h.get("time")}
                 for h in headlines if h.get("title") and str(h.get("url", "")).startswith("http")],
        "gaps": gaps,
        "source": "Yahoo Finance via yfinance",
    }


def technicals(closes: list[float]) -> dict:
    """50/200-day averages, RSI(14) and a plain trend label (same rules as the phone app)."""
    last = closes[-1]
    sma = lambda n: sum(closes[-n:]) / n if len(closes) >= n else None      # noqa: E731
    s50, s200 = sma(50), sma(200)
    up = dn = 0.0
    for a, b in zip(closes, closes[1:]):        # Wilder's smoothing
        d = b - a
        up += (max(d, 0) - up) / 14
        dn += (max(-d, 0) - dn) / 14
    rsi = None if len(closes) <= 15 else (100.0 if dn == 0 else 100 - 100 / (1 + up / dn))
    trend = None
    if s50 and s200:
        trend = "up" if last > s50 > s200 else "down" if last < s50 < s200 else "mixed"
    return {"sma50": s50, "sma200": s200, "vs_sma50": last / s50 - 1 if s50 else None,
            "vs_sma200": last / s200 - 1 if s200 else None, "rsi14": rsi, "trend": trend}


def analyst_mix(ticker: str) -> dict:
    """Buy/hold/sell counts + latest up/downgrades (best effort)."""
    try:
        from .tools.yahoo import ratings
        r = ratings(ticker)
    except Exception:
        return {"mix": None, "recent": [], "buy_pct": None}
    a = r.get("analysts_now") or {}
    mix = {"strong_buy": a.get("strongBuy", 0), "buy": a.get("buy", 0), "hold": a.get("hold", 0),
           "sell": a.get("sell", 0), "strong_sell": a.get("strongSell", 0)} if a else None
    recent = [{"date": x.get("date"), "firm": x.get("firm"), "action": x.get("action"), "grade": x.get("grade")}
              for x in (r.get("recent_actions") or {}).get("latest", [])[:5]]
    return {"mix": mix, "recent": recent, "buy_pct": (r.get("share_buy_pct") or 0) / 100 if r.get("share_buy_pct") is not None else None}


def series(ticker: str, rng: str) -> dict:
    import yfinance as yf
    from . import ranges
    cut: Optional[float] = None                     # a typed span: keep only its days
    if rng in SERIES:
        period, interval, prepost = SERIES[rng]
    elif rng == "YTD" or ranges.parse(rng):
        start = ranges.start_date(rng, {})
        period, interval = ranges.fetch_for((dt.date.today() - start).days)
        prepost, cut = False, dt.datetime.combine(start, dt.time()).timestamp()
    else:
        raise ValueError(f"range must be one of {list(SERIES)} or a span like 90D, 6W, 18M, 2Y")
    t = yf.Ticker(ticker)
    try:
        df = t.history(period=period, interval=interval, prepost=prepost, auto_adjust=True)
        cur_raw = t.fast_info["currency"] if not df.empty else None
    except Exception as e:
        log.info("chart via yfinance failed for %s: %s", ticker, e)
        df, cur_raw = pd.DataFrame(), None
    if df.empty:
        # Second route (either Yahoo server). On weekends "1d" is the last session, like everywhere else.
        from . import yahoo_direct
        try:
            res = yahoo_direct.chart(ticker, period, interval, prepost)
        except KeyError:
            raise KeyError(f"No price history for {ticker}")
        q = (res.get("indicators") or {}).get("quote") or [{}]
        tz = (res.get("meta") or {}).get("exchangeTimezoneName") or "UTC"
        df = pd.DataFrame({"Close": q[0].get("close") or []},
                          index=pd.to_datetime(res.get("timestamp") or [], unit="s", utc=True).tz_convert(tz))
        cur_raw = (res.get("meta") or {}).get("currency")
        if df.empty:
            raise KeyError(f"No price history for {ticker}")
    cur, _ = normalize_currency(cur_raw, None)
    div = 100.0 if cur_raw in ("ILA", "GBp", "GBX", "ZAc") else 1.0
    pts = []
    reg_start, reg_end = None, None
    # Regular session = 09:30-16:00 exchange time for US stocks/ETFs: mark bars outside it. Other listings
    # (London, Tel Aviv, crypto) keep other hours or trade around the clock, so nothing is marked for them.
    if rng == "1D" and us_extended_eligible(ticker):
        idx = df.index
        reg = idx[(idx.hour * 60 + idx.minute >= 570) & (idx.hour * 60 + idx.minute < 960)]
        if len(reg):
            reg_start, reg_end = reg[0].timestamp(), reg[-1].timestamp() + 300
    for ts, row in df.iterrows():
        c = _f(row["Close"])
        if c is None:
            continue
        t_ = int(ts.timestamp())
        if cut is not None and t_ < cut:
            continue
        p = {"t": t_, "p": c / div}
        if reg_start is not None and (t_ < reg_start or t_ >= reg_end):
            p["ext"] = True
        pts.append(p)
    prev = None
    if rng == "1D":
        try:
            from .prices import prev_close
            prev = (_f(prev_close(t.fast_info)) or 0) / div or None
        except Exception:
            prev = None
    return {"range": rng, "currency": cur, "prev_close": prev, "points": pts, "fetched_at": time.time()}


def _big(x) -> Optional[str]:
    x = _f(x)
    if x is None:
        return None
    for d, s in ((1e12, "T"), (1e9, "B"), (1e6, "M")):
        if abs(x) >= d:
            return f"{x / d:.2f}{s}"
    return f"{x:.0f}"
