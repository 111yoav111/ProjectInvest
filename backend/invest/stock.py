"""Stock page data for the web app (PC server): price, pre/after-hours, ranges,
returns, fundamentals, analysts and news, from yfinance. Same shape as the
phone app's StockDetail / StockSeries (web/src/api.ts)."""
from __future__ import annotations

import datetime as dt
import logging
import math
import time
from typing import Optional

import numpy as np
import pandas as pd

from .prices import confirm_pe, confirm_yield, dividend_units, normalize_currency, one_currency, unit_fix, us_extended_eligible, us_market_state
from .us_calendar import early_close

log = logging.getLogger("invest.stock")

SERIES = {  # range -> (period, interval, prepost)
    "1D": ("1d", "5m", True), "5D": ("5d", "30m", False), "1M": ("1mo", "1d", False),
    "6M": ("6mo", "1d", False), "1Y": ("1y", "1d", False), "5Y": ("5y", "1wk", False),
}
STATE = {"REGULAR": "open", "PRE": "pre", "PREPRE": "closed", "POST": "post", "POSTPOST": "closed", "CLOSED": "closed"}


def market_state(i: dict, ticker: str) -> str:
    """Yahoo's market state; a US listing it calls closed during 21:00-04:00 New York is in the night session."""
    if i.get("quoteType") == "CRYPTOCURRENCY":
        return "24h"
    st = STATE.get(i.get("marketState", ""), "closed")
    return "night" if st == "closed" and us_extended_eligible(ticker) and us_market_state() == "night" else st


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
    from concurrent.futures import ThreadPoolExecutor
    from . import yahoo_direct
    from .prices import drop_bad_prints
    from .tools.yahoo import news, price_metrics
    t = yf.Ticker(ticker)
    gaps: list[str] = []

    def read_news() -> list[dict]:
        # News comes in on weekends and holidays too: two routes, so a closed market or one slow server never hides it.
        try:
            got = [{**h, "time": h.get("time")} for h in news(ticker, 6).get("headlines", [])]
        except Exception as e:
            log.info("news via yfinance failed for %s: %s", ticker, e)
            got = []
        return got or yahoo_direct.news(ticker, 6)

    def mix_or_none() -> dict:
        try:
            return analyst_mix(ticker)
        except Exception:
            return {}
    # Separate Yahoo requests: prices and news are asked side by side with the company details (each on its own
    # Ticker), so the page waits for the slowest instead of all in a row. Analysts come after the details, and only for
    # a company: a fund has none, and Yahoo's refusal (404) would make yfinance renew its session under the other
    # requests still running.
    ex = ThreadPoolExecutor(3)
    f_hist = ex.submit(lambda: yf.Ticker(ticker).history(period="2y", auto_adjust=False))    # price only, as on the phone
    f_news = ex.submit(read_news)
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
    i = one_currency(i)                          # no ratio computed across two currencies
    f_mix = ex.submit(mix_or_none) if i.get("quoteType") == "EQUITY" else None
    ex.shutdown(wait=False)
    cur_raw = i.get("currency")
    cur, _ = normalize_currency(cur_raw, None)
    div = 100.0 if cur_raw in ("ILA", "GBp", "GBX", "ZAc") else 1.0
    q = quotes.get([ticker]).get(ticker)
    price = q.price if q else (_f(i.get("currentPrice") or i.get("regularMarketPrice")) or 0) / div
    prev = q.prev_close if q else (_f(i.get("previousClose")) or 0) / div or None
    try:
        hist = drop_bad_prints(f_hist.result()["Close"].dropna()).dropna()   # >1y so the 1-year return exists; Yahoo's units mistakes out
    except Exception as e:
        log.warning("price history failed for %s: %s", ticker, e)
        hist = pd.Series(dtype=float)
        gaps.append("Price history did not load: returns and trend are missing.")
    m = price_metrics(hist / div) if len(hist) > 30 else {}
    # Double checks (prices.unit_fix): Yahoo's other price fields must be in the price's units; one about 100x off
    # (pence vs pounds, agorot vs shekels) is brought back, so a range or a target never shows 100x off.
    lo, hi = (unit_fix((_f(i.get(k)) or 0) / div or None, price) for k in ("fiftyTwoWeekLow", "fiftyTwoWeekHigh"))
    target = unit_fix((_f(i.get("targetMeanPrice")) or 0) / div or None, price)
    raw_price = _f(i.get("currentPrice") or i.get("regularMarketPrice"))
    about = i.get("longBusinessSummary") or ""
    pct = lambda v: None if v is None else v / 100                        # noqa: E731  (price_metrics gives percent numbers)
    headlines: list[dict] = []
    try:
        headlines = f_news.result()
    except Exception as e:
        log.warning("news failed for %s: %s", ticker, e)
        gaps.append("News did not load this time.")
    mix = f_mix.result() if f_mix else {"mix": None, "recent": [], "buy_pct": None}
    return {
        "ticker": ticker, "name": i.get("longName") or i.get("shortName") or ticker,
        "exchange": i.get("fullExchangeName") or i.get("exchange"), "currency": cur,
        "kind": {"EQUITY": "stock", "ETF": "etf", "CRYPTOCURRENCY": "crypto"}.get(i.get("quoteType", ""), "other"),
        "sector": i.get("sector") or i.get("category"), "industry": i.get("industry"),
        "quote": {"price": price, "prev_close": prev, "change_pct": (price / prev - 1) if prev else None,
                  "market_state": market_state(i, ticker),
                  "market_time": i.get("regularMarketTime"),
                  # Yahoo's quote fields first; else the 5-minute-bar trade the price cache found.
                  "ext": ext_from_info(i, price, div) or (q.ext if q else None)},
        "day": {"high": unit_fix((_f(i.get("dayHigh")) or 0) / div or None, price),
                "low": unit_fix((_f(i.get("dayLow")) or 0) / div or None, price),
                "volume": _f(i.get("volume"))},
        "range_52w": [lo, hi] if lo and hi else None,
        "stats": {"ret_1m": pct((m.get("ret_pct") or {}).get("1m")), "ret_3m": pct((m.get("ret_pct") or {}).get("3m")),
                  "ret_1y": pct((m.get("ret_pct") or {}).get("1y")), "off_high": (price / hi - 1) if hi else None,
                  "volatility": pct(m.get("volatility_ann_pct"))},
        "fundamentals": {"market_cap": _big(i.get("marketCap")), "pe_ttm": confirm_pe(i, "trailingPE", "trailingEps", price, cur),
                         "pe_fwd": confirm_pe(i, "forwardPE", "forwardEps", price, cur),
                         "dividend_yield_pct": confirm_yield(_f(i.get("dividendYield")), _f(i.get("dividendRate")), raw_price), "beta": _f(i.get("beta")),
                         "about": about[:500] + ("…" if len(about) > 500 else ""),
                         "rev_growth": _f(i.get("revenueGrowth")), "op_margin": _f(i.get("operatingMargins")),
                         "net_margin": _f(i.get("profitMargins")), "debt_to_equity": _f(i.get("debtToEquity")),
                         # in the company's own reporting currency: left out when that is not the one this page shows
                         "free_cash_flow": _big(i.get("freeCashflow")) if i.get("financialCurrency") in (None, cur) else None},
        "analysts": {"n": i.get("numberOfAnalystOpinions"), "target_mean": target,
                     "upside_pct": (target / price - 1) if target and price else None,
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
    """Buy/hold/sell counts + latest up/downgrades (best effort). Reads only the two Yahoo parts it shows (the full
    `ratings` tool also reads company details, price targets and ESG scores: three more requests the page does not use)."""
    import yfinance as yf
    from .tools.yahoo import summarize_rating_actions
    t = yf.Ticker(ticker)
    mix, buy_pct, recent = None, None, []
    try:
        rs = t.recommendations_summary
        if rs is not None and len(rs):
            row = rs.iloc[0]
            a = {k: int(row[k]) for k in ("strongBuy", "buy", "hold", "sell", "strongSell") if k in row}
            if a:
                mix = {"strong_buy": a.get("strongBuy", 0), "buy": a.get("buy", 0), "hold": a.get("hold", 0),
                       "sell": a.get("sell", 0), "strong_sell": a.get("strongSell", 0)}
            n = sum(a.values())
            if n:                                   # the same rounding as the ratings tool: whole percent
                buy_pct = round(100 * (a.get("strongBuy", 0) + a.get("buy", 0)) / n) / 100
    except Exception:
        pass
    try:
        ud = t.upgrades_downgrades
        if ud is not None and len(ud):
            ud = ud[ud.index >= pd.Timestamp.now() - pd.Timedelta(days=120)]
            recent = [{"date": x.get("date"), "firm": x.get("firm"), "action": x.get("action"), "grade": x.get("grade")}
                      for x in summarize_rating_actions(ud)["latest"][:5]]
    except Exception:
        pass
    return {"mix": mix, "recent": recent, "buy_pct": buy_pct}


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
    from .prices import drop_bad_prints
    if interval in ("1d", "1wk", "1mo"):                    # a day priced 100x off by Yahoo is not drawn
        clean = drop_bad_prints(df["Close"])
        df = df.loc[clean.index]
        df["Close"] = clean
    pts = []
    # Regular session = 09:30-16:00 exchange time for US stocks/ETFs: mark bars outside it. Other listings
    # (London, Tel Aviv, crypto) keep other hours or trade around the clock, so nothing is marked for them.
    # By each bar's own clock: before the open there is no regular bar yet, and all of them are pre-market.
    mark = rng == "1D" and us_extended_eligible(ticker)
    for ts, row in df.iterrows():
        c = _f(row["Close"])
        if c is None:
            continue
        t_ = int(ts.timestamp())
        if cut is not None and t_ < cut:
            continue
        p = {"t": t_, "p": c / div}
        if mark and not 570 <= ts.hour * 60 + ts.minute < (780 if early_close(ts.date()) else 960):
            p["ext"] = True
        pts.append(p)
    prev = None
    if rng == "1D":
        try:
            from .prices import prev_close
            prev = (_f(prev_close(t.fast_info)) or 0) / div or None
        except Exception:
            prev = None
    # The exchange's UTC offset (seconds), so a daily bar can be read as its exchange's calendar day.
    try:
        off = df.index[-1].utcoffset() if len(df.index) else None
        utc_offset = int(off.total_seconds()) if off is not None else 0
    except Exception:
        utc_offset = 0
    return {"range": rng, "currency": cur, "prev_close": prev, "points": pts, "utc_offset": utc_offset, "fetched_at": time.time()}


OHLC_INTERVALS = ("1m", "5m", "15m", "30m", "1h", "1d", "1wk", "1mo")
OHLC_RANGES = {"1D": 1, "5D": 5, "1M": 31, "3M": 92, "6M": 183, "1Y": 365, "2Y": 731, "5Y": 1827, "10Y": 3653}
# Yahoo serves small bars only for recent days: ask for at most this many days of them.
OHLC_LIMITS = {"1m": 7, "5m": 60, "15m": 60, "30m": 60, "1h": 730}
OHLC_MAX_BARS = 20000
MINOR = ("ILA", "GBp", "GBX", "ZAc")


def _ratio(r: float) -> str:
    from fractions import Fraction
    f = Fraction(r).limit_denominator(1000)
    return f"{f.numerator}:{f.denominator}"


def ohlc(ticker: str, interval: str = "1d", rng: str = "1Y") -> dict:
    """Candles for the pro chart: {ticker, currency, interval, range, days, clamped, tz, gmtoffset,
    bars: {t: [...], o: [...], h: [...], l: [...], c: [...], v: [...]} (columns: a third smaller and much faster to
    encode than one object per bar), events: {dividends: [{t, amount}], splits: [{t, ratio}]}, prev_close, fetched_at}.
    Prices are split/dividend adjusted (auto_adjust) and in major units. Kept in memory only."""
    import yfinance as yf
    from . import ranges
    if interval not in OHLC_INTERVALS:
        raise ValueError(f"interval must be one of {', '.join(OHLC_INTERVALS)}")
    rng = ranges.normalize(rng)
    now = time.time()
    if rng == "MAX":
        days: Optional[int] = None
    elif rng == "YTD" or rng in OHLC_RANGES or ranges.parse(rng):
        days = (dt.date.today() - ranges.start_date(rng, OHLC_RANGES)).days
    else:
        raise ValueError(f"range must be one of {', '.join([*OHLC_RANGES, 'YTD', 'MAX'])} or a span like 90D, 6W, 18M, 2Y")
    limit = OHLC_LIMITS.get(interval)
    clamped = limit is not None and (days is None or days > limit)
    if clamped:
        days = limit
        start_ts = now - limit * 86400 + 3600           # a little inside Yahoo's "last N days" window
    elif rng == "1D":
        start_ts = None                                 # the last session, also on weekends (like series)
    elif days is not None:
        start_ts = dt.datetime.combine(dt.date.today() - dt.timedelta(days=days), dt.time()).timestamp()
    else:
        start_ts = None
    period = "1d" if rng == "1D" else "max"
    t = yf.Ticker(ticker)
    try:
        if start_ts is None:
            df = t.history(period=period, interval=interval, auto_adjust=True, actions=True)
        else:
            df = t.history(start=dt.datetime.fromtimestamp(start_ts, dt.timezone.utc), interval=interval,
                           auto_adjust=True, actions=True)
        cur_raw = t.fast_info["currency"] if not df.empty else None
    except Exception as e:
        log.info("ohlc via yfinance failed for %s: %s", ticker, e)
        df, cur_raw = pd.DataFrame(), None
    tz: Optional[str] = None
    gmtoffset = 0
    meta: dict = {}
    divs: list[tuple] = []                                  # (t, amount)
    splits: list[tuple] = []                                # (t, ratio)
    nan = float("nan")
    if not df.empty:
        idx = df.index
        if getattr(idx, "tz", None) is not None:
            tz = str(idx.tz)
            off = idx[-1].utcoffset()
            gmtoffset = int(off.total_seconds()) if off is not None else 0
        col = lambda c: df[c].to_numpy(dtype=float, na_value=nan) if c in df else np.full(len(df), nan)  # noqa: E731
        per_s = {"s": 1, "ms": 10**3, "us": 10**6, "ns": 10**9}[getattr(idx, "unit", "ns")]
        ts = np.asarray(pd.DatetimeIndex(idx).asi8, dtype=np.int64) // per_s       # epoch seconds
        o, h, l_, c, v = col("Open"), col("High"), col("Low"), col("Close"), col("Volume")
        dv, sp = col("Dividends"), col("Stock Splits")
        divs = [(int(ts[i]), float(dv[i])) for i in np.flatnonzero(dv > 0)]
        splits = [(int(ts[i]), float(sp[i])) for i in np.flatnonzero(sp > 0)]
    else:
        # Second route (either Yahoo server), as in series(). Its 1-hour bars are called "60m".
        from . import yahoo_direct
        y_int = "60m" if interval == "1h" else interval
        try:
            if start_ts is None:
                res = yahoo_direct.chart(ticker, period, y_int)
            else:
                res = yahoo_direct.chart(ticker, "max", y_int, period1=int(start_ts), period2=int(now))
        except KeyError:
            raise KeyError(f"No price history for {ticker}")
        meta = res.get("meta") or {}
        cur_raw = meta.get("currency")
        tz = meta.get("exchangeTimezoneName")
        gmtoffset = int(_f(meta.get("gmtoffset")) or 0)
        q = ((res.get("indicators") or {}).get("quote") or [{}])[0] or {}
        ts = np.asarray(res.get("timestamp") or [], dtype=np.int64)
        n = len(ts)

        def arr(k: str) -> np.ndarray:                       # Yahoo's lists may be short or hold nulls
            xs = [nan if x is None else x for x in (q.get(k) or [])][:n]
            return np.asarray(xs + [nan] * (n - len(xs)), dtype=float)
        o, h, l_, c, v = arr("open"), arr("high"), arr("low"), arr("close"), arr("volume")
        ev = res.get("events") or {}
        for e in (ev.get("dividends") or {}).values():
            if _f(e.get("amount")) and e.get("date") is not None:
                divs.append((int(e["date"]), _f(e["amount"])))
        for e in (ev.get("splits") or {}).values():
            num, den = _f(e.get("numerator")), _f(e.get("denominator"))
            if num and den and e.get("date") is not None:
                splits.append((int(e["date"]), num / den))
    div = 100.0 if cur_raw in MINOR else 1.0
    cur, _ = normalize_currency(cur_raw, None)
    # Vectorized: drop bars missing a price, keep the last bar of a repeated time, sort, keep the newest
    # OHLC_MAX_BARS. Prices are rounded to what a quote can carry (Yahoo sends float noise such as 270.8299865722656).
    ok = np.isfinite(o) & np.isfinite(h) & np.isfinite(l_) & np.isfinite(c)
    ts, o, h, l_, c, v = ts[ok], o[ok], h[ok], l_[ok], c[ok], v[ok]
    if not len(ts):
        raise KeyError(f"No price history for {ticker}")
    order = np.argsort(ts, kind="stable")
    ts, o, h, l_, c, v = ts[order], o[order], h[order], l_[order], c[order], v[order]
    last = np.append(ts[1:] != ts[:-1], True)               # the last of each run of equal times wins
    ts, o, h, l_, c, v = (x[last][-OHLC_MAX_BARS:] for x in (ts, o, h, l_, c, v))
    if interval in ("1d", "1wk", "1mo"):                    # Yahoo's units mistakes, as on the simple chart (drop_bad_prints)
        from .prices import drop_bad_prints
        k = (drop_bad_prints(pd.Series(c)).reindex(range(len(c))) / c).to_numpy()
        g = np.isfinite(k)
        if g.any():
            ts, v, k = ts[g], v[g], k[g]
            o, h, l_, c = (x[g] * k for x in (o, h, l_, c))
        hi, lo = np.maximum(o, c), np.minimum(o, c)         # a wick over 4x the bar's own body is the same mistake
        h, l_ = np.where(h > 4 * hi, hi, h), np.where(l_ < lo / 4, lo, l_)
    nd = 4 if float(np.nanmedian(np.abs(c))) / div >= 1 else 8
    rnd = lambda x: np.round(x / div, nd).tolist()            # noqa: E731
    bars = {"t": ts.astype(np.int64).tolist(), "o": rnd(o), "h": rnd(h), "l": rnd(l_), "c": rnd(c),
            "v": np.nan_to_num(v, nan=0.0).astype(np.int64).tolist()}
    events = {"dividends": [{"t": t_, "amount": a / div} for t_, a in sorted(set(divs))],
              "splits": [{"t": t_, "ratio": _ratio(r)} for t_, r in sorted(set(splits))]}
    prev = None
    if rng == "1D":
        try:
            from .prices import prev_close
            prev = _f(prev_close(t.fast_info))
        except Exception:
            prev = None
        if prev is None:
            prev = _f(meta.get("previousClose") or meta.get("chartPreviousClose"))
        prev = prev / div if prev else None
    return {"ticker": ticker, "currency": cur, "interval": interval, "range": rng, "days": days,
           "clamped": clamped, "tz": tz, "gmtoffset": gmtoffset, "bars": bars, "events": events,
           "prev_close": prev, "fetched_at": time.time()}


_earn_cache: dict[tuple[str, dt.date], tuple[float, dict]] = {}      # (until, answer) per ticker and day
CAL_TTL, CAL_TTL_FAILED = 6 * 3600, 300                 # an answer Yahoo failed to give is asked again in 5 minutes


def _keep(cache: dict, key: tuple[str, dt.date], out: dict) -> dict:
    now = time.time()
    for k in [k for k, (until, _) in cache.items() if until < now]:
        cache.pop(k, None)
    cache[key] = (now + (CAL_TTL_FAILED if out.get("failed") else CAL_TTL), out)
    return out


def earnings(ticker: str, today: Optional[dt.date] = None) -> dict:
    """Past and next earnings dates for the chart page: {"dates": ["YYYY-MM-DD", ...] (oldest first), "next": date or
    None, "in_days": int or None}. From Yahoo through yfinance; kept in memory for 6 hours (never on disk)."""
    today = today or dt.date.today()
    hit = _earn_cache.get((ticker, today))
    if hit and time.time() < hit[0]:
        return hit[1]
    import yfinance as yf
    failed = False
    t = yf.Ticker(ticker)
    days: set[dt.date] = set()
    try:
        df = t.get_earnings_dates(limit=24)
        for ts in (df.index if df is not None else []):
            days.add(pd.Timestamp(ts).date())
    except Exception as e:                      # not every listing has earnings (ETFs, crypto)
        log.info("earnings dates for %s: %s", ticker, e)
        failed = not isinstance(e, KeyError)     # KeyError: Yahoo answered, there are none
    try:
        cal = t.calendar
        for d in ((cal or {}).get("Earnings Date") or []) if isinstance(cal, dict) else []:
            days.add(pd.Timestamp(d).date())
    except Exception as e:
        log.info("earnings calendar for %s: %s", ticker, e)
        failed = failed or not isinstance(e, KeyError)
    dates = sorted(days)
    nxt = next((d for d in dates if d >= today), None)
    out = {"ticker": ticker, "dates": [d.isoformat() for d in dates], "next": nxt.isoformat() if nxt else None,
           "in_days": (nxt - today).days if nxt else None, **({"failed": True} if failed else {})}
    return _keep(_earn_cache, (ticker, today), out)


_cal_cache: dict[tuple[str, dt.date], tuple[float, dict]] = {}


def calendar(ticker: str, today: Optional[dt.date] = None) -> dict:
    """The stock page's calendar: the next and the last earnings day, and the dividend (yield, yearly amount, ex-date,
    pay date, last payment). {"earnings": {"next", "in_days", "last"}, "dividends": {...} or None (no dividend)}.
    From Yahoo through yfinance; kept in memory for 6 hours (never on disk)."""
    today = today or dt.date.today()
    hit = _cal_cache.get((ticker, today))
    if hit and time.time() < hit[0]:
        return hit[1]
    import yfinance as yf
    e = earnings(ticker, today)
    failed = bool(e.get("failed"))
    old = (today - dt.timedelta(days=400)).isoformat()                # older than that is not news about this company now
    past = [d for d in e["dates"] if old < d < today.isoformat()]
    try:
        i = yf.Ticker(ticker).info or {}
    except Exception as ex:                      # the dividend part is optional
        log.info("calendar info for %s: %s", ticker, ex)
        failed = True
        i = {}
    div = 100.0 if i.get("currency") in ("ILA", "GBp", "GBX", "ZAc") else 1.0     # amounts in major units (ILS, GBP)

    def day(k: str) -> Optional[str]:
        v = i.get(k)
        try:
            return dt.datetime.fromtimestamp(float(v), dt.timezone.utc).date().isoformat() if v else None
        except (TypeError, ValueError, OverflowError, OSError):
            return None
    rate, yld, last_v = _f(i.get("dividendRate")), _f(i.get("dividendYield")), _f(i.get("lastDividendValue"))
    dividends = None
    ex_day = max((d for d in (day("exDividendDate"), day("lastDividendDate")) if d), default=None)
    if rate or yld or (last_v and (ex_day is None or ex_day > old)):           # a dividend stopped years ago is not one
        raw_price = _f(i.get("currentPrice") or i.get("regularMarketPrice") or i.get("previousClose"))
        rate_u, last_u = dividend_units(rate, last_v, yld, raw_price, div)
        dividends = {"yield_pct": confirm_yield(yld, rate, raw_price), "rate": rate_u or None, "ex_date": day("exDividendDate"),
                     "pay_date": day("dividendDate"),
                     "last": {"date": day("lastDividendDate"), "amount": last_u} if last_u else None}
    out = {"ticker": ticker, "earnings": {"next": e["next"], "in_days": e["in_days"], "last": past[-1] if past else None},
           "dividends": dividends, **({"failed": True} if failed else {})}
    return _keep(_cal_cache, (ticker, today), out)


def _big(x) -> Optional[str]:
    x = _f(x)
    if x is None:
        return None
    for d, s in ((1e12, "T"), (1e9, "B"), (1e6, "M")):
        if abs(x) >= d:
            return f"{x / d:.2f}{s}"
    return f"{x:.0f}"
