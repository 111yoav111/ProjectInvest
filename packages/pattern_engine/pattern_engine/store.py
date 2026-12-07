"""PriceStore: every ticker aligned on one shared trading calendar.

Shape (N tickers x T days) of log adjusted close, NaN where a ticker did not
trade (before IPO, after delisting, halts). A shared calendar is what makes the
search fast (one column cutoff blocks look-ahead for all tickers at once) and
lets us detect "same event" matches across tickers.

The bigger project only has to produce a wide DataFrame of adjusted closes
(index = dates, columns = tickers) from whatever data vendor it uses.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

import numpy as np
import pandas as pd


@dataclass
class PriceStore:
    tickers: np.ndarray                 # (N,) str
    dates: np.ndarray                   # (T,) datetime64[D]
    log_close: np.ndarray               # (N, T) float32, NaN = no data
    meta: dict = field(default_factory=dict)   # ticker -> {"sector":..., "industry":...}
    market: Optional[np.ndarray] = None  # (T,) log level of the market proxy
    benchmark: Optional[str] = None      # ticker of the market proxy, if it is also a column

    def __post_init__(self):
        self.tickers = np.asarray(self.tickers).astype(str)
        self.dates = np.asarray(self.dates).astype("datetime64[D]")
        # float32 halves memory; ~1e-7 relative precision is far below price noise.
        self.log_close = np.ascontiguousarray(self.log_close, dtype=np.float32)
        self._pos = {t: i for i, t in enumerate(self.tickers)}
        if self.market is None:
            self.market = self._equal_weight_market()

    # ---------- construction ----------
    @classmethod
    def from_close_frame(cls, close: pd.DataFrame, meta: Optional[dict] = None,
                         benchmark: Optional[str] = None, min_history: int = 60) -> "PriceStore":
        """close: index = dates, columns = tickers, values = ADJUSTED close.

        Mixed exchanges (a German or Japanese stock next to US ones) have
        different holidays. The calendar is the benchmark's: days it did not
        trade are dropped (their move lands on the next shared day), and a day
        a ticker's own market was closed carries its last price (no move).
        Without this the market proxy had gaps, so every market-adjusted
        number came out NaN and windows spanning a holiday could not be searched."""
        close = close.sort_index()
        close = close.loc[:, close.notna().sum() >= min_history]
        close = close.where(close > 0)
        if benchmark and benchmark in close.columns:
            b = close[benchmark].notna().to_numpy()
            if b.any():
                close = close.loc[~((np.arange(len(b)) >= b.argmax()) & ~b)]
        logc = _fill_closed_days(np.log(close.to_numpy(dtype=np.float64).T))
        market = None
        if benchmark and benchmark in close.columns:
            market = logc[list(close.columns).index(benchmark)].copy()
        return cls(tickers=np.array(close.columns, dtype=str),
                   dates=close.index.values.astype("datetime64[D]"),
                   log_close=logc, meta=meta or {}, market=market,
                   benchmark=benchmark if market is not None else None)

    def _equal_weight_market(self) -> np.ndarray:
        r = np.diff(self.log_close, axis=1)
        with np.errstate(all="ignore"):
            m = np.nanmean(r, axis=0, dtype=np.float64)
        m = np.nan_to_num(m)
        return np.concatenate([[0.0], np.cumsum(m)])

    # ---------- persistence ----------
    def save(self, path: str | Path) -> None:
        path = Path(path)
        np.savez_compressed(path.with_suffix(".npz"), tickers=self.tickers, dates=self.dates,
                            log_close=self.log_close.astype(np.float32), market=self.market,
                            benchmark=np.array(self.benchmark or ""))
        path.with_suffix(".meta.json").write_text(json.dumps(self.meta), encoding="utf-8")

    @classmethod
    def load(cls, path: str | Path) -> "PriceStore":
        path = Path(path)
        z = np.load(path.with_suffix(".npz"))
        meta_p = path.with_suffix(".meta.json")
        meta = json.loads(meta_p.read_text(encoding="utf-8")) if meta_p.exists() else {}
        bench = str(z["benchmark"]) if "benchmark" in z.files else ""
        return cls(tickers=z["tickers"], dates=z["dates"],
                   log_close=z["log_close"], meta=meta, market=z["market"], benchmark=bench or None)

    # ---------- helpers ----------
    @property
    def n(self) -> int:
        return len(self.tickers)

    def benchmark_row(self) -> Optional[int]:
        """Row of the market proxy (or None). Older stores saved without the
        name fall back to 'SPY' if present."""
        name = self.benchmark or ("SPY" if "SPY" in self._pos else None)
        return self._pos.get(name) if name else None

    def index_of(self, ticker: str) -> int:
        for key in (ticker, ticker.upper()):
            if key in self._pos:
                return self._pos[key]
        raise KeyError(f"Ticker {ticker!r} is not in the store")

    def date_range_idx(self, start: str, end: str) -> tuple[int, int]:
        """Inclusive [i0, i1] indices of trading days inside [start, end]."""
        s, e = np.datetime64(start, "D"), np.datetime64(end, "D")
        i0 = int(np.searchsorted(self.dates, s, "left"))
        i1 = int(np.searchsorted(self.dates, e, "right")) - 1
        if i1 < i0:
            raise ValueError(f"No trading days between {start} and {end}")
        return i0, i1

    def rows_for_universe(self, universe, ticker: str, end_idx: int) -> np.ndarray:
        if not isinstance(universe, str):
            return np.array([self.index_of(t) for t in universe if t in self._pos], dtype=np.int64)
        if universe == "all":
            return np.arange(self.n)
        if universe in ("sector", "industry"):
            key = self.meta.get(ticker, {}).get(universe)
            if key is None:
                raise ValueError(f"No {universe} metadata for {ticker}; pass meta to the store or use 'all'")
            rows = [i for i, t in enumerate(self.tickers) if self.meta.get(t, {}).get(universe) == key]
            return np.array(rows, dtype=np.int64)
        if universe == "peers":
            return self.correlated_peers(ticker, end_idx)
        raise ValueError(f"Unknown universe {universe!r}")

    def correlated_peers(self, ticker: str, end_idx: int, lookback: int = 252, k: int = 50) -> np.ndarray:
        """Tickers whose daily returns moved most like this one over the last year."""
        i = self.index_of(ticker)
        a = max(0, end_idx - lookback)
        r = np.diff(self.log_close[:, a:end_idx + 1], axis=1)
        q = r[i]
        ok = ~np.isnan(r).any(axis=1) & ~np.isnan(q).any()
        rc = r - r.mean(axis=1, keepdims=True)
        qc = q - q.mean()
        with np.errstate(all="ignore"):
            corr = (rc @ qc) / (np.linalg.norm(rc, axis=1) * np.linalg.norm(qc))
        corr[~ok] = -np.inf
        top = np.argsort(-corr)[: k + 1]
        return np.unique(np.concatenate([top[np.isfinite(corr[top])], [i]]))

    def resample_weekly(self) -> "PriceStore":
        df = pd.DataFrame(self.log_close.T, index=pd.DatetimeIndex(self.dates))
        w = df.resample("W-FRI").last().dropna(how="all")
        mk = pd.Series(self.market, index=pd.DatetimeIndex(self.dates)).resample("W-FRI").last().reindex(w.index)
        # Use the real last trading day of each week as the date label.
        last_day = pd.Series(self.dates, index=pd.DatetimeIndex(self.dates)).resample("W-FRI").last().reindex(w.index)
        return PriceStore(tickers=self.tickers, dates=last_day.values.astype("datetime64[D]"),
                          log_close=w.to_numpy().T.copy(), meta=self.meta, market=mk.to_numpy(),
                          benchmark=self.benchmark)


def _fill_closed_days(x: np.ndarray, tail: int = 5) -> np.ndarray:
    """Carry each row's last price over gaps between its first and last price
    (holidays, halts), and over at most `tail` missing days at the very end
    (a market that has not closed yet today). Pre-listing and post-delisting
    stay NaN."""
    T = x.shape[1]
    if x.size == 0:
        return x
    ok = ~np.isnan(x)
    idx = np.where(ok, np.arange(T), -1)
    np.maximum.accumulate(idx, axis=1, out=idx)
    filled = np.where(idx >= 0, x[np.arange(x.shape[0])[:, None], np.maximum(idx, 0)], np.nan)
    last = np.where(ok.any(axis=1), T - 1 - ok[:, ::-1].argmax(axis=1), -1)
    t = np.arange(T)[None, :]
    keep = (t <= last[:, None]) | ((T - 1 - last[:, None]) <= tail)
    return np.where(keep, filled, np.nan)


def load_from_yfinance(tickers: list[str], start: str = "1995-01-01", benchmark: str = "SPY",
                       meta: Optional[dict] = None, batch: int = 200) -> PriceStore:
    """Free data via yfinance (pip install yfinance). Fine for prototyping;
    swap for a paid vendor in production (yfinance is unofficial and has
    survivorship bias: delisted companies are missing)."""
    import yfinance as yf  # optional dependency

    tickers = list(dict.fromkeys([*tickers, benchmark]))
    frames = []
    for i in range(0, len(tickers), batch):
        part = yf.download(tickers[i:i + batch], start=start, auto_adjust=True,
                           progress=False, threads=True)["Close"]
        frames.append(part if isinstance(part, pd.DataFrame) else part.to_frame(tickers[i]))
    close = pd.concat(frames, axis=1)
    return PriceStore.from_close_frame(close, meta=meta, benchmark=benchmark)
