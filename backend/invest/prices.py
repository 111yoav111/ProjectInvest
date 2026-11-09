"""Market data behind one small interface, so the source can be swapped
(yfinance today; Finnhub or a paid vendor later) and tests run offline.

Only tickers the user actually holds or watches are ever fetched.
"""
from __future__ import annotations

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


class YFinanceProvider:
    name = "yfinance"

    def __init__(self, workers: int = 8):
        self.workers = workers

    def _one(self, t: str) -> Optional[Quote]:
        import yfinance as yf
        try:
            fi = yf.Ticker(t).fast_info
            cur_raw = fi["currency"]
            cur, price = normalize_currency(cur_raw, fi["lastPrice"])
            _, prev = normalize_currency(cur_raw, fi["previousClose"])
            if price is None or price != price:  # NaN
                return None
            return Quote(t, float(price), float(prev) if prev else None, cur, time.time())
        except Exception as e:  # unknown ticker, network, rate limit
            log.warning("quote failed for %s: %s", t, e)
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
        df = yf.download(tickers, start=start, auto_adjust=False, progress=False, threads=True)["Close"]
        if isinstance(df, pd.Series):
            df = df.to_frame(tickers[0])
        df.index = pd.to_datetime(df.index).tz_localize(None).normalize()
        # Minor-unit tickers (e.g. .TA in agorot) need the same normalization as quotes.
        for t in df.columns:
            cur = self._currency_cached(t)
            if cur in MINOR_UNITS:
                df[t] = df[t] / MINOR_UNITS[cur][1]
        return df

    _cur_cache: dict[str, str] = {}

    def _currency_cached(self, t: str) -> str:
        if t not in self._cur_cache:
            import yfinance as yf
            try:
                self._cur_cache[t] = yf.Ticker(t).fast_info["currency"] or "USD"
            except Exception:
                self._cur_cache[t] = "USD"
        return self._cur_cache[t]

    def search(self, query: str) -> list[dict]:
        return yf_search(query)

    def meta(self, ticker: str) -> dict:
        import yfinance as yf
        try:
            i = yf.Ticker(ticker).info or {}
        except Exception as e:
            log.warning("meta failed for %s: %s", ticker, e)
            i = {}
        cur, _ = normalize_currency(i.get("currency"), None)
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


def yf_search(query: str, limit: int = 8) -> list[dict]:
    """Symbol lookup ("apple" -> AAPL). Used by the add-holding form."""
    import yfinance as yf
    try:
        res = yf.Search(query, max_results=limit, news_count=0).quotes
    except Exception as e:
        log.warning("search failed: %s", e)
        return []
    return [{"ticker": r.get("symbol"), "name": r.get("shortname") or r.get("longname"),
             "exchange": r.get("exchDisp") or r.get("exchange"),
             "kind": KIND_MAP.get(r.get("quoteType", ""), "other")} for r in res if r.get("symbol")]


class QuoteCache:
    """TTL cache in front of a provider. Thread-safe; concurrent callers for the
    same stale tickers share one fetch."""

    def __init__(self, provider: PriceProvider, ttl: float = 60.0):
        self.provider = provider
        self.ttl = ttl
        self._q: dict[str, Quote] = {}
        self._lock = threading.Lock()
        self._fetch_lock = threading.Lock()

    def get(self, tickers: list[str], force: bool = False) -> dict[str, Quote]:
        tickers = list(dict.fromkeys(tickers))
        now = time.time()
        with self._lock:
            stale = [t for t in tickers if force or t not in self._q or now - self._q[t].fetched_at > self.ttl]
        if stale:
            with self._fetch_lock:
                with self._lock:  # someone else may have refreshed while we waited
                    stale = [t for t in stale if force or t not in self._q
                             or time.time() - self._q[t].fetched_at > self.ttl]
                if stale:
                    fresh = self.provider.quotes(stale)
                    with self._lock:
                        self._q.update(fresh)
        with self._lock:
            return {t: self._q[t] for t in tickers if t in self._q}

    def fx(self, frm: str, to: str) -> Optional[float]:
        """Units of `to` per 1 `frm`."""
        if frm == to:
            return 1.0
        q = self.get([fx_ticker(frm, to)]).get(fx_ticker(frm, to))
        return q.price if q else None
