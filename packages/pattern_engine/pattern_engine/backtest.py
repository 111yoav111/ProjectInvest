"""Walk-forward honesty check. Run this on YOUR real data before showing the
feature to users: it answers "do the matches' outcomes predict anything?"

For random past (ticker, date) queries it searches only history BEFORE the
query, takes the matches' median forward return as the 'prediction', and
compares it with what really happened.

  rank_corr ~ 0     -> the patterns carry no predictive information; present
                       results as historical context only.
  rank_corr > ~0.05 consistently, with direction_accuracy above the baseline
                    -> there is some signal worth surfacing.
"""
from __future__ import annotations

import numpy as np
from scipy.stats import spearmanr

from .engine import PatternEngine
from .models import PatternQuery


def walk_forward(engine: PatternEngine, n_queries: int = 200, window: int = 60, horizon: int = 63,
                 min_history: int = 2520, universe="all", seed: int = 0) -> dict:
    D = engine.daily
    rng = np.random.default_rng(seed)
    T = D.log_close.shape[1]
    preds, actual, base_up = [], [], []
    tries = 0
    while len(preds) < n_queries and tries < n_queries * 20:
        tries += 1
        row = int(rng.integers(0, D.n))
        end = int(rng.integers(min_history, T - horizon))
        start = end - window + 1
        seg = D.log_close[row, start:end + horizon + 1]
        if np.isnan(seg).any():
            continue
        q = PatternQuery(ticker=str(D.tickers[row]), start=str(D.dates[start]), end=str(D.dates[end]),
                         universe=universe, top_k=10, horizons=[horizon], include_paths=False)
        res = engine.search(q)
        s = res.stats[0]
        if s.median is None or s.n_events < 5:
            continue
        preds.append(s.median)
        actual.append(float(np.expm1(D.log_close[row, end + horizon] - D.log_close[row, end])))
        base_up.append(s.baseline_hit_rate)
    preds, actual = np.array(preds), np.array(actual)
    rc = spearmanr(preds, actual).statistic if len(preds) > 10 else float("nan")
    return {
        "n_queries": len(preds),
        "rank_corr": float(rc),
        "direction_accuracy": float(((preds > 0) == (actual > 0)).mean()) if len(preds) else None,
        "always_up_accuracy": float((actual > 0).mean()) if len(preds) else None,
        "note": "Compare direction_accuracy with always_up_accuracy: beating 'always guess up' is the bar.",
    }
