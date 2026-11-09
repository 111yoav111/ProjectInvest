"""Synthetic market for tests/benchmarks: random walks with market + sector
factors, staggered IPOs and some delistings. No real pattern carries
information here, so an honest engine must report no edge on it."""
import numpy as np
import pandas as pd

from pattern_engine import PriceStore


def make_store(n_tickers=300, n_days=3000, seed=0, sectors=8) -> PriceStore:
    rng = np.random.default_rng(seed)
    dates = pd.bdate_range("1995-01-02", periods=n_days)
    mkt = rng.normal(0.0003, 0.01, n_days)
    sec_f = rng.normal(0, 0.008, (sectors, n_days))
    sec = rng.integers(0, sectors, n_tickers)
    beta = rng.uniform(0.6, 1.5, n_tickers)[:, None]
    vol = rng.uniform(0.008, 0.03, n_tickers)[:, None]
    r = beta * mkt[None, :] + sec_f[sec] + rng.normal(0, 1, (n_tickers, n_days)) * vol
    logp = np.cumsum(r, axis=1) + np.log(rng.uniform(10, 200, n_tickers))[:, None]
    ipo = rng.integers(0, n_days // 2, n_tickers); ipo[: n_tickers // 3] = 0
    for i, a in enumerate(ipo):
        logp[i, :a] = np.nan
    dl = rng.choice(n_tickers, n_tickers // 20, replace=False)
    for i in dl:
        logp[i, rng.integers(n_days // 2, n_days):] = np.nan
    tickers = [f"T{i:04d}" for i in range(n_tickers)]
    meta = {t: {"sector": f"S{sec[i]}", "industry": f"S{sec[i]}-I{i % 3}"} for i, t in enumerate(tickers)}
    return PriceStore(tickers=tickers, dates=dates.values, log_close=logp, meta=meta)
