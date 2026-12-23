"""Market data behind one small interface, so the source can be swapped
(yfinance today; Finnhub or a paid vendor later) and tests run offline.

Only tickers the user actually holds or watches are ever fetched.
"""
from __future__ import annotations

import datetime as dt
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from typing import Optional, Protocol

import pandas as pd

log = logging.getLogger("invest.prices")

# Some exchanges quote in minor units (pence, agorot, cents). Normalize to major.
MINOR_UNITS = {"ILA": ("ILS", 100.0), "GBp": ("GBP", 100.0), "GBX": ("GBP", 100.0), "ZAc": ("ZAR", 100.0)}

KIND_MAP = {"EQUITY": "stock", "ETF": "etf", "CRYPTOCURRENCY": "crypto", "MUTUALFUND": "fund",
            "INDEX": "index", "CURRENCY": "fx", "FUTURE": "future"}


@dataclass
class Quote:
    ticker: str
    price: Optional[float]
    prev_close: Optional[float]
    currency: str
    fetched_at: float
    market_state: Optional[str] = None      # open | pre | post | night | closed | 24h (US-listed and crypto only)
    ext: Optional[dict] = None              # {"session": "pre"|"post"|"night", "price", "change_pct", "time"[, "source", "estimate"]}
    trade_time: Optional[float] = None      # epoch seconds of the last regular-session trade, from the same answer
    session: Optional[str] = None           # the exchange's own date of that trade: the session price and prev_close belong to
    day_low: Optional[float] = None         # that session's range
    day_high: Optional[float] = None

    @property
    def change_pct(self) -> Optional[float]:
        if self.price is None or not self.prev_close:
            return None
        return self.price / self.prev_close - 1.0

    def to_dict(self) -> dict:
        d = asdict(self)
        d["change_pct"] = self.change_pct
        return d


def normalize_currency(currency: Optional[str], value: Optional[float]) -> tuple[str, Optional[float]]:
    cur = currency or "USD"
    if cur in MINOR_UNITS:
        major, div = MINOR_UNITS[cur]
        return major, None if value is None else value / div
    return cur.upper(), value


def fx_ticker(frm: str, to: str) -> str:
    return f"{frm}{to}=X"


class PriceProvider(Protocol):
    name: str

    def quotes(self, tickers: list[str]) -> dict[str, Quote]: ...

    def history(self, tickers: list[str], start: str) -> pd.DataFrame:
        """Daily closes, index = dates, columns = tickers, in MAJOR currency units."""
        ...

    def meta(self, ticker: str) -> dict: ...


def prev_close(fi) -> Optional[float]:
    """The last REGULAR-session close. yfinance's fast_info["previousClose"] is built from bars that
    include pre/after-hours and is wrong outside trading hours (NVDA showed +3.6% on a -4.3% day);
    "regularMarketPreviousClose" is the exchange's own number. Fall back only if it is missing."""
    for key in ("regularMarketPreviousClose", "previousClose"):
        try:
            v = fi[key]
        except Exception:
            continue
        if v is not None and v == v and v > 0:
            return float(v)
    return None


BAD_PRINT = 4.0          # a close this many times above (or below) BOTH neighbours, which agree with each other, is a bad print
UNIT_JUMP = (80.0, 125.0)  # a day-to-day jump of about 100x is a units mix-up (shekels vs agorot, pounds vs pence) ...
UNIT_RUN_MAX = 1500        # ... when it jumps back by about 100x within this many bars: the run between is rescaled


def one_currency(i: dict) -> dict:
    """Yahoo's snapshot without the ratios it computed across two currencies (a price in shekels over sales in dollars:
    Teva in Tel Aviv, a price in dollars over sales in Taiwan dollars: TSM). They are wrong, so they are left out, never
    shown. A US listing's forward P/E stays: its estimates are per ADR in dollars."""
    fin = i.get("financialCurrency")
    cur = normalize_currency(i["currency"], None)[0] if i.get("currency") else None
    if not fin or not cur or fin == cur:
        return i
    out = {**i, "priceToSalesTrailing12Months": None, "enterpriseToEbitda": None, "enterpriseToRevenue": None, "priceToBook": None}
    if cur != "USD":
        out["forwardPE"] = None
    return out


def drop_bad_prints(s: pd.Series) -> pd.Series:
    """Yahoo's units mistakes, cleaned before anything is drawn or added up. Two kinds, both seen on ESLT.TA:
    - a run of days priced 100x off (14 Mar 2011 to Dec 2012: 1,918,000 where the days around say 19,000): a jump of
      about 100x that jumps back by about 100x later is a units mix-up, so the run between is scaled back. A real
      1-for-100 reverse split also jumps 100x but never back, and is left alone;
    - a single day far off (28 Feb 2011: 1,938,000 between 18,500 and 18,950): a close BAD_PRINT times above or below
      both neighbours, while they agree within 1.5x, is dropped. No listed stock quadruples and falls back the next day.
    Ported to the phone as dropBadPrints (local/yahoo.ts); tests pin both to the same sample."""
    v = s.dropna()
    if len(v) < 3:
        return s
    a = v.to_numpy(dtype="float64").copy()
    lo, hi = UNIT_JUMP
    i = 1
    while i < len(a):
        r = a[i] / a[i - 1] if a[i - 1] > 0 and a[i] > 0 else 1.0
        k = 100.0 if lo <= r <= hi else 0.01 if lo <= 1 / r <= hi else None
        if k:
            back = next((j for j in range(i + 1, min(len(a), i + UNIT_RUN_MAX)) if a[j - 1] > 0 and a[j] > 0
                         and lo <= (a[j - 1] / a[j] if k == 100.0 else a[j] / a[j - 1]) <= hi), None)
            if back is not None:
                a[i:back] = a[i:back] / k
                i = back
        i += 1
    bad = []
    for i in range(1, len(a) - 1):
        p, x, n = a[i - 1], a[i], a[i + 1]
        if p <= 0 or x <= 0 or n <= 0 or max(p, n) / min(p, n) > 1.5:
            continue
        if (x > BAD_PRINT * p and x > BAD_PRINT * n) or (x * BAD_PRINT < p and x * BAD_PRINT < n):
            bad.append(v.index[i])
    out = s.copy()
    out.loc[v.index] = a
    return out.drop(bad) if bad else out



# Double checks: two readings of the same thing from Yahoo must agree before either is used. Ported to the phone in
# local/yahoo.ts (unitFix, confirmQuote, confirmYield); tests pin both to the same samples.
def unit_fix(v: Optional[float], ref: Optional[float]) -> Optional[float]:
    """v brought to ref's units when it is about 100x off it (agorot vs shekels, pence vs pounds); otherwise v as is."""
    if not v or not ref or v <= 0 or ref <= 0:
        return v
    lo, hi = UNIT_JUMP
    r = v / ref
    return v / 100 if lo <= r <= hi else v * 100 if lo <= 1 / r <= hi else v


def confirm_quote(price: Optional[float], prev: Optional[float], third: Optional[float]) -> tuple[Optional[float], Optional[float]]:
    """A quote's price and previous close checked against each other. When one is about 100x off the other, a third
    reading from the same answer (today's open, low or latest bar) says which one is right; without one that settles
    it the previous close is dropped, so the app shows no day change rather than a made-up -99% or +9,900%."""
    if not price or not prev or unit_fix(prev, price) == prev:
        return price, prev
    if third and unit_fix(third, price) == third:
        return price, unit_fix(prev, price)
    if third and unit_fix(third, prev) == third:
        return unit_fix(price, prev), prev
    return price, None


def _exchange_days(ts: list, tz: Optional[str], off: float) -> pd.DatetimeIndex:
    """Each bar's day on its exchange's own calendar. By the time zone, not today's UTC offset: in winter that offset put
    every summer bar of an exchange that opens its day at midnight (currencies) one day early."""
    utc = pd.to_datetime(ts, unit="s", utc=True)
    try:
        if tz:
            return utc.tz_convert(tz).tz_localize(None).normalize()
    except Exception:
        log.debug("unknown time zone %s", tz)
    return (utc.tz_localize(None) + pd.Timedelta(seconds=off)).normalize()


def dividend_units(rate: Optional[float], last: Optional[float], yield_pct: Optional[float], raw_price: Optional[float],
                   div: float) -> tuple[Optional[float], Optional[float]]:
    """A yearly dividend and the last payment in the major unit. For most stocks quoted in pence, agorot or cents Yahoo
    already gives them in pounds, shekels or rand (BP.L, LUMI.TA, NPN.JO): divided only when the yield says they are in the
    price's own small unit. Same rule on the phone (dividendUnits)."""
    if div != 1 and rate and yield_pct and raw_price and 1 / 1.5 <= rate / raw_price * 100 / yield_pct <= 1.5:
        return rate / div, last / div if last else last
    return rate, last


def confirm_yield(yield_pct: Optional[float], rate: Optional[float], price: Optional[float]) -> Optional[float]:
    """A dividend yield (percent) double-checked against the yearly dividend over the price (same units). Yahoo's own
    yield is kept when the two agree within 1.5x; one 100x off is a fraction given as a percent, or a units mix-up;
    two that disagree for no such reason give no yield at all (never a guess)."""
    if not rate or not price or rate <= 0 or price <= 0:
        return yield_pct
    implied = rate / price * 100
    if yield_pct is None or yield_pct <= 0:
        return implied
    near = lambda a, b: 1 / 1.5 <= a / b <= 1.5        # noqa: E731
    if near(yield_pct, implied):
        return yield_pct
    if near(yield_pct * 100, implied):                  # a fraction given as a percent
        return yield_pct * 100
    if near(yield_pct, implied * 100):                  # 100x apart: a units mix-up on one side; no stock yields 25%+
        return yield_pct if yield_pct < 25 else implied
    return None


def confirm_pe(i: dict, pe_key: str, eps_key: str, price: float, cur: str) -> Optional[float]:
    """Yahoo's P/E double-checked against the price over its earnings per share, when both are in the same currency
    (the EPS of a company that reports in dollars but trades in shekels cannot check it). Kept when they agree within
    1.5x; otherwise the confirmed price over the EPS is used (Yahoo's P/E for stocks quoted in pence can be 100x off).
    A loss (EPS at or below 0) has no P/E."""
    pe, eps = _pos(i.get(pe_key), True), _pos(i.get(eps_key), True)
    if eps is None or not price or (i.get("financialCurrency") or cur) != cur:
        return pe
    if eps <= 0:
        return None
    implied = price / eps
    return pe if pe and 1 / 1.5 <= pe / implied <= 1.5 else implied


def _pos(x, signed: bool = False) -> Optional[float]:
    """A number from Yahoo's info, or None (missing, text, NaN; and, unless signed, zero or below)."""
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if v == v and (signed or v > 0) else None


def confirmed_upside(i: dict) -> Optional[float]:
    """Analysts' mean target over the price, as a fraction, from Yahoo's info (both in Yahoo's raw units), with the
    target brought to the price's units first when it is about 100x off."""
    price, target = _pos(i.get("currentPrice") or i.get("regularMarketPrice")), _pos(i.get("targetMeanPrice"))
    return unit_fix(target, price) / price - 1 if price and target else None

def _direct_closes(t: str, start: str) -> Optional[pd.Series]:
    """Daily closes since `start` for one ticker through the plain chart route (raw units: the caller
    converts minor units the same way as for the bulk download)."""
    from . import yahoo_direct
    try:                                    # daily bars for exactly these dates (a long "range" would give monthly ones)
        res = yahoo_direct.chart(t, interval="1d", period1=int(pd.Timestamp(start).timestamp()), period2=int(time.time()) + 86400)
    except Exception:
        return None
    closes = ((res.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    ts = res.get("timestamp") or []
    m = res.get("meta") or {}
    if (res.get("meta") or {}).get("currency"):     # the units of these closes, from the same answer (no extra lookup)
        YFinanceProvider._cur_cache.setdefault(t, res["meta"]["currency"])
    s = pd.Series(closes, index=_exchange_days(ts, m.get("exchangeTimezoneName"), m.get("gmtoffset") or 0), dtype="float64").dropna()
    s = s[~s.index.duplicated(keep="last")]
    return s[s.index >= pd.Timestamp(start)]


class _Breaker:
    """yfinance's route, paused for a while after it keeps failing.

    On some machines yfinance gets no answer from Yahoo at all (its own HTTP stack cannot connect, or Yahoo answers
    it with empty charts) while plain requests work. Then every refresh first waited for yfinance to fail, the
    terminal filled with its "possibly delisted" errors, and search (yfinance only) found nothing. After FAILS
    failures in a row the app goes straight to the direct route for PAUSE seconds, then gives yfinance another try.
    """
    FAILS, PAUSE = 3, 600.0

    def __init__(self) -> None:
        self.n, self.until = 0, 0.0
        self._lock = threading.Lock()

    def ok(self) -> bool:
        return time.time() >= self.until

    def worked(self) -> None:
        self.n = 0

    def failed(self) -> None:
        with self._lock:
            self.n += 1
            if self.n >= self.FAILS and self.ok():
                self.n, self.until = 0, time.time() + self.PAUSE
                log.warning("yfinance is getting no answers from Yahoo on this machine: using the direct route for %d minutes",
                            int(self.PAUSE // 60))


YF = _Breaker()


def _epoch(v) -> Optional[float]:
    """A trade time as epoch seconds (yfinance gives a Timestamp, the chart answer a number), or None."""
    try:
        x = float(v.timestamp()) if hasattr(v, "timestamp") else float(v) if v else None
    except (TypeError, ValueError):
        return None
    return x if x and x == x and x > 0 else None


def session_fields(meta: dict, raw_currency: Optional[str]) -> dict:
    """The regular session a chart answer's price belongs to: when it last traded, the exchange's date then, its range."""
    when = _epoch(meta.get("regularMarketTime"))
    off = meta.get("gmtoffset")
    day = None
    if when and isinstance(off, (int, float)) and off == off:
        day = (dt.datetime(1970, 1, 1) + dt.timedelta(seconds=when + off)).date().isoformat()
    lo, hi = (normalize_currency(raw_currency, meta.get(k))[1] for k in ("regularMarketDayLow", "regularMarketDayHigh"))
    return {"trade_time": when, "session": day, "day_low": lo, "day_high": hi}


def _num(fi, key: str) -> Optional[float]:
    """One optional field of yfinance's fast_info (it raises for a field Yahoo left out)."""
    try:
        v = fi[key]
        return float(v) if v is not None and v == v and v > 0 else None
    except Exception:
        return None


class YFinanceProvider:
    name = "yfinance"

    def __init__(self, workers: int = 8):
        self._act_cache: dict[str, tuple] = {}     # ticker -> (read at, splits/dividends columns, currency): _actions
        self._act_lock = threading.Lock()
        self.workers = workers
        self.errors: dict[str, str] = {}       # last failure per symbol, cleared when it works again

    def _one(self, t: str) -> Optional[Quote]:
        first = "paused"
        if YF.ok():
            q = self._yf_one(t)
            if isinstance(q, Quote):
                YF.worked()
                return q
            first = q
            d = self._direct_one(t, first)
            # yfinance's route counts as failing only when the other route did find the symbol: a typo or a delisted
            # stock fails on both and must not pause yfinance for everyone (that pause also stops search)
            if d is not None:
                YF.failed()
            return d
        return self._direct_one(t, first)

    def _yf_one(self, t: str) -> "Quote | str":
        """The quote through yfinance, or why it failed."""
        import yfinance as yf
        try:
            tk = yf.Ticker(t)
            fi = tk.fast_info
            # A symbol's currency never changes: asking yfinance for it costs a whole extra chart
            # request per symbol per refresh, so it is looked up once and remembered. Only currencies
            # that came with a real answer are remembered (a failed lookup is never cached).
            cur_raw = self._cur_cache.get(t)
            if not cur_raw:
                cur_raw = fi["currency"]
                if not cur_raw:
                    raise ValueError("no currency in the answer")
                self._cur_cache[t] = cur_raw
            cur, price = normalize_currency(cur_raw, fi["lastPrice"])
            _, prev = normalize_currency(cur_raw, prev_close(fi))
            if price is None or price != price:  # NaN
                raise ValueError("no price in the answer")
            price, prev = confirm_quote(price, prev, normalize_currency(cur_raw, _num(fi, "open"))[1])
            try:                    # read from the chart answer the price came in (no extra request)
                extra = session_fields(tk.get_history_metadata(), cur_raw)
            except Exception:
                extra = {}
            self.errors.pop(t, None)
            return Quote(t, float(price), float(prev) if prev else None, cur, time.time(), **extra)
        except Exception as e:  # network, rate limit, or yfinance's "possibly delisted" for a failed download
            return f"{type(e).__name__}: {str(e)[:100]}"

    def _direct_one(self, t: str, first: str) -> Optional[Quote]:
        # Second route: plain requests to either Yahoo server (yfinance pins some calls to one of them).
        from . import yahoo_direct
        try:
            d = yahoo_direct.quote(t)
            cur, price = normalize_currency(d["currency"], d["price"])
            _, prev = normalize_currency(d["currency"], d["prev_close"])
            price, prev = confirm_quote(price, prev, normalize_currency(d["currency"], d.get("day_low"))[1])
            self._cur_cache[t] = d["currency"]          # the currency that came with this answer
            self.errors.pop(t, None)
            log.debug("quote for %s via the direct route (yfinance: %s)", t, first)
            return Quote(t, float(price), float(prev) if prev else None, cur, time.time(),
                         **session_fields({"regularMarketTime": d.get("time"), "gmtoffset": d.get("gmtoffset"),
                                            "regularMarketDayLow": d.get("day_low"), "regularMarketDayHigh": d.get("day_high")}, d["currency"]))
        except KeyError:
            self.errors[t] = "Yahoo has no such symbol (check it: Tel Aviv .TA, London .L, crypto -USD)"
        except Exception as e:
            msg = str(e)[:160]
            self.errors[t] = msg if msg.startswith("Yahoo") else "Yahoo Finance did not answer: " + msg
        log.warning("quote failed for %s: %s", t, self.errors[t])
        return None

    def quotes(self, tickers: list[str]) -> dict[str, Quote]:
        if not tickers:
            return {}
        with ThreadPoolExecutor(min(self.workers, len(tickers))) as ex:
            res = list(ex.map(self._one, tickers))
        return {q.ticker: q for q in res if q is not None}

    def history(self, tickers: list[str], start: str) -> pd.DataFrame:
        import yfinance as yf
        if not tickers:
            return pd.DataFrame()
        df = pd.DataFrame()
        if YF.ok():
            try:
                df = yf.download(tickers, start=start, auto_adjust=False, progress=False, threads=True)["Close"]
                if isinstance(df, pd.Series):
                    df = df.to_frame(tickers[0])
                df.index = pd.to_datetime(df.index).tz_localize(None).normalize()
            except Exception as e:
                log.info("history download failed (%s): trying the direct route", e)
                df = pd.DataFrame()
            if df.empty or not df.notna().any().any():
                YF.failed()
            else:
                YF.worked()
        # Second route for the tickers the bulk download left empty (it fails as a whole when Yahoo
        # refuses that endpoint): one plain chart request each, side by side.
        empty = [t for t in tickers if t not in df.columns or not df[t].notna().any()]
        if empty:
            with ThreadPoolExecutor(min(self.workers, len(empty))) as ex:
                got = dict(zip(empty, ex.map(lambda t: _direct_closes(t, start), empty)))
            got = {t: v for t, v in got.items() if v is not None and len(v)}
            if got:
                extra = pd.DataFrame(got)
                df = extra if df.empty else df.drop(columns=[c for c in got if c in df.columns]).join(extra, how="outer")
        # Minor-unit tickers (e.g. .TA in agorot) need the same normalization as quotes.
        missing = [t for t in df.columns if t not in self._cur_cache]
        curs: dict[str, str] = {}
        if missing:                                   # look up unknown currencies side by side, not one by one
            with ThreadPoolExecutor(min(self.workers, len(missing))) as ex:
                curs = dict(zip(missing, ex.map(self._currency_cached, missing)))
        for t in df.columns:
            cur = curs[t] if t in curs else self._currency_cached(t)   # a failed lookup is not asked again here
            if t not in self._cur_cache:                # currency unread: the column may be in agorot/pence
                df.attrs["unsure"] = True               # (shown for now, never kept in a cache)
            if cur in MINOR_UNITS:
                df[t] = df[t] / MINOR_UNITS[cur][1]
            col = df[t].dropna()
            clean = drop_bad_prints(col)
            df.loc[clean.index, t] = clean              # a run priced 100x off is scaled back
            df.loc[col.index.difference(clean.index), t] = float("nan")   # a bad day becomes a gap, filled like any missing day
        return df

    _cur_cache: dict[str, str] = {}

    def _currency_cached(self, t: str) -> str:
        """Raw Yahoo currency (ILA, GBp...). Only a currency Yahoo actually gave is remembered: after a
        failed lookup "USD" (agorot for .TA) is used for this one call and the next call asks again (a network blip must
        not turn agorot into dollars until restart)."""
        if t in self._cur_cache:
            return self._cur_cache[t]
        import yfinance as yf
        cur = None
        if YF.ok():
            try:
                cur = yf.Ticker(t).fast_info["currency"]
            except Exception as e:
                YF.failed()
                log.debug("currency lookup via yfinance failed for %s: %s", t, e)
        if not cur:
            from . import yahoo_direct
            try:
                cur = yahoo_direct.quote(t)["currency"]
            except Exception as e:
                guess = "ILA" if t.upper().endswith(".TA") else "USD"   # Yahoo prices Tel Aviv in agorot
                log.warning("currency lookup failed for %s (%s assumed for now): %s", t, guess, e)
                return guess
        self._cur_cache[t] = cur
        return cur

    def _actions(self, ticker: str) -> tuple[pd.DataFrame, Optional[str]]:
        """A stock's whole daily history with its splits and dividends, and its currency as Yahoo names it: read once
        for both (splits and dividends are asked for together), kept 10 minutes. Raises on a failed read."""
        import yfinance as yf
        key = ticker.upper()
        with self._act_lock:
            hit = self._act_cache.get(key)
            if hit and time.time() - hit[0] < 600:
                return hit[1], hit[2]
        tk = yf.Ticker(ticker)
        h = tk.history(period="max", interval="1d", actions=True, auto_adjust=False, raise_errors=True)
        if h is None or h.empty:
            raise LookupError(f"no price history for {ticker}")
        raw = (getattr(tk, "history_metadata", None) or {}).get("currency")
        h = h[[c for c in ("Stock Splits", "Dividends") if c in h.columns]]     # only what is used: not decades of bars
        with self._act_lock:
            self._act_cache[key] = (time.time(), h, raw)
            for k in list(self._act_cache)[:-64]:
                self._act_cache.pop(k, None)
        return h, raw

    def splits(self, ticker: str) -> list[tuple[str, float]]:
        """Stock splits as (date, ratio): ("2024-06-10", 10.0) = each share became 10. Raises on a failed lookup.
        yfinance's `.splits` answers a failed read with no splits (it hides the error), which would be kept for a day
        as "never split": the history is read with raise_errors, and one with no prices at all counts as failed."""
        h, _ = self._actions(ticker)
        if "Stock Splits" not in h.columns:
            raise LookupError(f"no price history for {ticker}")
        sp = h["Stock Splits"]
        return [(pd.Timestamp(d).strftime("%Y-%m-%d"), float(r)) for d, r in sp.items() if r and float(r) > 0 and float(r) != 1.0]

    def dividends(self, ticker: str) -> tuple[str, list[tuple[str, float]]]:
        """Dividends per share as (ex-date, amount) in the major currency unit, and that currency. Raises on a failed
        lookup (none found is an empty list). Amounts are per today's share (the source adjusts them for splits)."""
        h, raw = self._actions(ticker)
        cur = normalize_currency(raw, None)[0]
        if "Dividends" not in h.columns:
            return cur, []
        return cur, [(pd.Timestamp(d).strftime("%Y-%m-%d"), float(normalize_currency(raw, float(a))[1]))
                     for d, a in h["Dividends"].items() if a and float(a) > 0]

    def search(self, query: str) -> list[dict]:
        return yf_search(query)

    def extended(self, tickers: list[str]) -> dict[str, pd.Series]:
        """Today's 5-minute closes incl. pre/after hours, all tickers in one request (one each on the direct route)."""
        import yfinance as yf
        if YF.ok():
            try:
                df = yf.download(tickers, period="1d", interval="5m", prepost=True, progress=False,
                                 auto_adjust=False, threads=True)["Close"]
                if isinstance(df, pd.Series):
                    df = df.to_frame(tickers[0])
                out = {t: df[t] for t in tickers if t in df and df[t].notna().any()}
                if out:
                    return out
            except Exception as e:
                log.info("extended-hours download failed (%s): trying the direct route", e)
        with ThreadPoolExecutor(min(self.workers, len(tickers))) as ex:
            got = dict(zip(tickers, ex.map(_direct_ext, tickers)))
        return {t: s for t, s in got.items() if s is not None}

    def meta(self, ticker: str) -> dict:
        import yfinance as yf
        try:
            i = yf.Ticker(ticker).info or {}
        except Exception as e:
            log.warning("meta failed for %s: %s", ticker, e)
            i = {}
        # Unknown stays None (not a guessed USD): Portfolio.ensure_asset takes it from the quote instead.
        cur = normalize_currency(i["currency"], None)[0] if i.get("currency") else None
        return {
            "ticker": ticker,
            "name": i.get("shortName") or i.get("longName") or ticker,
            "kind": KIND_MAP.get(i.get("quoteType", ""), "other"),
            "currency": cur,
            "exchange": i.get("exchange"),
            "sector": i.get("sector") or i.get("category")
            or {"CRYPTOCURRENCY": "Crypto", "ETF": "ETF", "MUTUALFUND": "Fund"}.get(i.get("quoteType", "")),
            "industry": i.get("industry"),
            "country": i.get("country"),
        }


def _direct_ext(t: str) -> Optional[pd.Series]:
    """Today's 5-minute closes incl. pre/after hours from one plain chart request (UTC times)."""
    from . import yahoo_direct
    try:
        r = yahoo_direct.chart(t, "1d", "5m", prepost=True)
        ts, cl = r.get("timestamp") or [], ((r.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
        n = min(len(ts), len(cl))
        if not n:
            return None
        return pd.Series([float("nan") if c is None else float(c) for c in cl[:n]], index=pd.to_datetime(ts[:n], unit="s", utc=True))
    except Exception:
        return None


def yf_search(query: str, limit: int = 8) -> list[dict]:
    """Symbol lookup ("apple" -> AAPL). Used by the add-holding form. yfinance first, then Yahoo's search directly."""
    import yfinance as yf
    res = None
    if YF.ok():
        try:
            res = yf.Search(query, max_results=limit, news_count=0).quotes
            YF.worked()
        except Exception as e:
            YF.failed()
            log.info("search via yfinance failed (%s): trying the direct route", str(e)[:120])
    if not res:
        from . import yahoo_direct
        try:
            res = yahoo_direct.search(query, limit)
        except Exception as e:
            log.warning("search failed: %s", str(e)[:160])
            return []
    return [{"ticker": r.get("symbol"), "name": r.get("shortname") or r.get("longname"),
             "exchange": r.get("exchDisp") or r.get("exchange"),
             "kind": KIND_MAP.get(r.get("quoteType", ""), "other")} for r in res if r.get("symbol")]


NY = "America/New_York"


def us_extended_eligible(t: str) -> bool:
    """US-listed stocks/ETFs trade pre-market and after hours (no exchange suffix)."""
    return "." not in t and "=" not in t and "^" not in t and not t.endswith(("-USD", "-EUR", "-GBP"))


from .us_calendar import session_at  # noqa: E402,F401  (with the exchange's holidays and early closes)


def us_market_state(now: Optional[pd.Timestamp] = None) -> str:
    return session_at((now or pd.Timestamp.now(tz=NY)).tz_convert(NY))


def ext_from_bars(closes: pd.Series, regular_close: Optional[float]) -> Optional[dict]:
    """Newest 5-minute bar outside 9:30-16:00 New York = the pre-market, after-hours or night-session trade."""
    closes = closes.dropna()
    if closes.empty or not regular_close:
        return None
    idx = closes.index.tz_convert(NY) if closes.index.tz is not None else closes.index.tz_localize("UTC").tz_convert(NY)
    t, c = idx[-1], float(closes.iloc[-1])
    session = session_at(t)
    if session == "open":
        return None
    if session == "closed":                              # a late print in the 20:00-21:00 pause, or a holiday's bars
        session = "post" if t.hour * 60 + t.minute >= 960 else "pre"
    return {"session": session, "price": c, "change_pct": c / regular_close - 1, "time": int(t.timestamp())}


class QuoteCache:
    """TTL cache in front of a provider. Thread-safe. Each ticker has at most one fetch in flight: a caller that
    needs a ticker someone is already fetching waits for that fetch, while callers that need DIFFERENT tickers
    fetch side by side (the stock page no longer waits behind a whole portfolio refresh)."""

    def __init__(self, provider: PriceProvider, ttl: float = 60.0, night=None):
        """Prices live only in memory for `ttl` seconds (so one refresh is not many requests).
        Nothing is written to disk: after a restart every price is asked for again."""
        self.provider = provider
        self.ttl = ttl
        self.night = night          # optional night-session prices (alpaca.Night): asked only when Yahoo has none
        self._q: dict[str, Quote] = {}
        self._asked: dict[str, float] = {}          # when its last good fetch began (fetched_at: when the answer came)
        self._miss: dict[str, float] = {}           # a symbol whose last fetch failed -> not asked again before this time
        self._lock = threading.Lock()
        self._inflight: dict[str, threading.Event] = {}               # ticker -> set when its fetch has ended
        self._ext: dict[str, tuple[float, Optional[dict]]] = {}     # last pre/after-hours trade per ticker
        self._splits: dict[str, tuple[float, str, list[tuple[str, float]]]] = {}   # (until, day asked, splits): asked once a day
        self._splits_unread: set[str] = set()       # never read since the app started: "no splits" is only a guess
        self._divs: dict[str, tuple[float, Optional[tuple[str, list[tuple[str, float]]]]]] = {}   # (until, (currency, dividends) or None: failed)

    MISS_UNKNOWN, MISS_FAILED = 300.0, 20.0

    def get(self, tickers: list[str], force: bool = False, retry: bool = False) -> dict[str, Quote]:
        """`retry`: ask again for a symbol that just failed (the user is typing it now). Otherwise a failed one is left
        alone for a moment (5 minutes when Yahoo does not know it): a delisted holding must not slow every page load."""
        tickers = list(dict.fromkeys(tickers))
        now = time.time()
        with self._lock:
            need = [t for t in tickers if force or ((t not in self._q or now - self._asked.get(t, 0.0) >= self.ttl - 1.0)
                                                    and (retry or now >= self._miss.get(t, 0.0)))]
            waits = {id(e): e for e in (self._inflight.get(t) for t in need) if e is not None}
            mine = [t for t in need if t not in self._inflight]
            done = threading.Event()
            for t in mine:
                self._inflight[t] = done
        if mine:
            try:
                fresh = self._fetch(mine)
                with self._lock:
                    self._q.update(fresh)
                    self._asked.update(dict.fromkeys(fresh, now))      # the page asks every `ttl`: counted from the start, every time is due
                    errs = getattr(self.provider, "errors", None) or {}
                    for t in mine:
                        if t in fresh:
                            self._miss.pop(t, None)
                        else:
                            unknown = "no such symbol" in str(errs.get(t, ""))
                            self._miss[t] = time.time() + (self.MISS_UNKNOWN if unknown else self.MISS_FAILED)
            finally:
                with self._lock:
                    for t in mine:
                        if self._inflight.get(t) is done:
                            del self._inflight[t]
                done.set()
        for e in waits.values():          # someone else's fetch of some of these: its answer is as fresh as ours
            e.wait()
        with self._lock:
            return {t: self._q[t] for t in tickers if t in self._q}

    def _fetch(self, tickers: list[str]) -> dict[str, Quote]:
        """Quotes, and for US stocks outside the regular session their pre/after-hours trade. The two downloads
        run side by side (the extended one is started for the symbols that look US-listed before the quotes
        say which are in dollars)."""
        fn = getattr(self.provider, "extended", None)
        state = us_market_state()
        now = time.time()
        guess = [t for t in tickers if us_extended_eligible(t)] if fn is not None else []
        # While nothing trades (20:00-21:00 and weekends) the last extended-hours price is reused for 30 minutes.
        reuse = {t: self._ext[t] for t in guess if state == "closed" and t in self._ext and now - self._ext[t][0] < 1800}
        need = [t for t in guess if t not in reuse] if state != "open" else []
        if not need:
            fresh = self.provider.quotes(tickers)
            bars: dict = {}
        else:
            ex = ThreadPoolExecutor(1)
            fut = ex.submit(fn, need)
            try:
                fresh = self.provider.quotes(tickers)
            finally:
                ex.shutdown(wait=False)
            try:
                bars = fut.result()
            except Exception as e:   # extended hours are a bonus; never break prices for it
                log.warning("extended-hours fetch failed: %s", e)
                bars = {}
        self._add_extended(fresh, state, reuse, bars or {}, now)
        return fresh

    def splits(self, tickers: list[str]) -> dict[str, list[tuple[str, float]]]:
        """Split dates and ratios per ticker (kept in memory for a day; a failed lookup is retried after
        10 minutes; meanwhile the list read before is kept, or "no splits" if there never was one). Crypto and FX have none and are not asked.
        A list asked on an earlier day is asked again: a split takes effect on its ex-date, and a list from
        yesterday cannot hold today's split while today's prices already count it (shares would be off by its ratio)."""
        fetch = getattr(self.provider, "splits", None)
        now, out, need = time.time(), {}, []
        day = dt.date.today().isoformat()
        with self._lock:
            for t in tickers:
                hit = self._splits.get(t)
                if hit and now < hit[0] and hit[1] == day:
                    out[t] = hit[2]
                elif fetch is None or t.endswith("-USD") or "=" in t:
                    out[t] = []
                else:
                    need.append(t)
        if need:
            def one(t: str):
                try:
                    return t, fetch(t), 86400.0, True
                except Exception:
                    old = self._splits.get(t)            # a failed re-read keeps the list read before
                    # Known only if read today: yesterday's list cannot hold a split that takes effect today.
                    return t, (old[2] if old else []), 600.0, old is not None and old[1] == day and t not in self._splits_unread
            with ThreadPoolExecutor(min(8, len(need))) as ex:
                for t, sp, ttl, known in ex.map(one, need):
                    out[t] = sp
                    with self._lock:
                        self._splits[t] = (now + ttl, day, sp)
                        (self._splits_unread.discard if known else self._splits_unread.add)(t)
        return out

    def splits_unread(self, tickers: list[str]) -> list[str]:
        """Of these, the ones whose splits could not be read yet (their share counts may be off until they are)."""
        with self._lock:
            return sorted(t for t in tickers if t in self._splits_unread)

    def dividends(self, tickers: list[str]) -> tuple[dict[str, tuple[str, list[tuple[str, float]]]], list[str]]:
        """Each ticker's (currency, dividends) and the tickers that could not be read. Kept in memory for a day (a failed
        lookup is asked again after 10 minutes); crypto and FX pay none and are not asked."""
        fetch = getattr(self.provider, "dividends", None)
        now, out, need = time.time(), {}, []
        with self._lock:
            for t in tickers:
                hit = self._divs.get(t)
                if hit and now < hit[0]:
                    if hit[1] is not None:
                        out[t] = hit[1]
                elif fetch is not None and not t.endswith("-USD") and "=" not in t:
                    need.append(t)
        failed = [t for t in tickers if t in self._divs and now < self._divs[t][0] and self._divs[t][1] is None]
        if need:
            def one(t: str):
                try:
                    return t, fetch(t), 86400.0
                except Exception:
                    return t, None, 600.0
            with ThreadPoolExecutor(min(8, len(need))) as ex:
                for t, got, ttl in ex.map(one, need):
                    with self._lock:
                        self._divs[t] = (now + ttl, got)
                    if got is None:
                        failed.append(t)
                    else:
                        out[t] = got
        return out, sorted(failed)

    def errors(self, tickers: list[str]) -> dict[str, str]:
        """Why the newest price is missing for these symbols (the last good one may still be shown)."""
        e = getattr(self.provider, "errors", {}) or {}
        return {t: e[t] for t in tickers if t in e}

    def _add_extended(self, quotes: dict[str, "Quote"], state: str, reuse: dict, bars: dict, now: float) -> None:
        """Market state + pre/after-hours trade for US stocks (from the download `_fetch` ran beside the quotes)."""
        for q in quotes.values():
            if q.ticker.endswith("-USD"):
                q.market_state = "24h"
        us = [t for t, q in quotes.items() if us_extended_eligible(t) and q.currency == "USD"]
        if not us or getattr(self.provider, "extended", None) is None:
            return
        for t in us:
            quotes[t].market_state = state
        if state == "open":
            return          # during the regular session there is no pre/after-hours trade to show: no download
        for t in us:
            q = quotes[t]
            if t in reuse:
                q.ext = reuse[t][1]
            elif t in bars:
                q.ext = ext_from_bars(bars[t], q.price)
                self._ext[t] = (now, q.ext)
        if state == "night" and self.night is not None:
            self._add_night([quotes[t] for t in us if not (quotes[t].ext and quotes[t].ext["session"] == "night")], now)

    def _add_night(self, qs: list["Quote"], now: float) -> None:
        """The night-session price from the optional add-on for the stocks Yahoo had none for."""
        qs = [q for q in qs if q.price]
        if not qs:
            return
        try:
            got = self.night([q.ticker for q in qs])
        except Exception as e:      # a bonus source: never break prices for it
            log.warning("night prices failed: %s", type(e).__name__)
            return
        for q in qs:
            v = got.get(q.ticker)
            if v:
                q.ext = {"session": "night", "price": v["price"], "change_pct": v["price"] / q.price - 1, "time": v["time"],
                         "source": "Alpaca", "estimate": bool(v.get("estimate"))}
                self._ext[q.ticker] = (now, q.ext)

    def fx(self, frm: str, to: str) -> Optional[float]:
        """Units of `to` per 1 `frm`."""
        if frm == to:
            return 1.0
        q = self.get([fx_ticker(frm, to)]).get(fx_ticker(frm, to))
        return q.price if q else None
