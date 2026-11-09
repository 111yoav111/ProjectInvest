"""The trust layer: what happened after the matches, compared to what
happened after ANY window (the baseline), with honest sample sizes."""
from __future__ import annotations

import numpy as np

from .models import ForwardOutcome, HorizonStats
from .store import PriceStore


def forward_batch(store: PriceStore, rows: np.ndarray, ends: np.ndarray, horizons: list[int]):
    """All matches at once. Returns (outcomes[n][h] as ForwardOutcome lists,
    per-horizon return arrays, forward % paths matrix (n, hmax+1) with NaN tail)."""
    X, mk = store.log_close, store.market
    T = X.shape[1]
    hmax = max(horizons)
    n = len(rows)
    idx = ends[:, None] + np.arange(hmax + 1)[None, :]
    inside = idx < T
    P = X[rows[:, None], np.minimum(idx, T - 1)].astype(np.float64)
    P[~inside] = np.nan
    P -= P[:, :1]
    # Running min/max that skip NaN gaps (np.fmin/fmax ignore NaN).
    lo = np.fmin.accumulate(np.where(np.isnan(P), np.inf, P), axis=1)
    hi = np.fmax.accumulate(np.where(np.isnan(P), -np.inf, P), axis=1)
    M = mk[np.minimum(idx, T - 1)] - mk[ends][:, None]
    rets, outs = {}, [[] for _ in range(n)]
    for h in horizons:
        ok = inside[:, h] & ~np.isnan(P[:, h])
        r = np.where(ok, np.expm1(P[:, h]), np.nan)
        ex = np.where(ok, r - np.expm1(M[:, h]), np.nan)
        dd = np.where(ok, np.expm1(lo[:, h]), np.nan)
        ru = np.where(ok, np.expm1(hi[:, h]), np.nan)
        rets[h] = r
        for k in range(n):
            if ok[k]:
                outs[k].append(ForwardOutcome(h, float(r[k]), float(ex[k]), float(dd[k]), float(ru[k])))
            else:
                outs[k].append(ForwardOutcome(h, None, None, None, None))
    return outs, rets, np.expm1(P)


def forward_outcomes(store: PriceStore, row: int, end_idx: int, horizons: list[int]) -> list[ForwardOutcome]:
    x, mk = store.log_close[row], store.market
    T = len(x)
    res = []
    for h in horizons:
        e2 = end_idx + h
        if e2 >= T or np.isnan(x[end_idx]) or np.isnan(x[e2]):
            res.append(ForwardOutcome(h, None, None, None, None))
            continue
        path = x[end_idx:e2 + 1] - x[end_idx]
        path = path[~np.isnan(path)]
        ret = float(np.expm1(path[-1]))
        mret = float(np.expm1(mk[e2] - mk[end_idx]))
        res.append(ForwardOutcome(h, ret, ret - mret, float(np.expm1(path.min())), float(np.expm1(path.max()))))
    return res


def forward_path(store: PriceStore, row: int, end_idx: int, h: int) -> list[float]:
    x = store.log_close[row, end_idx:end_idx + h + 1]
    return [None if np.isnan(v) else float(v) for v in np.expm1(x - x[0])]


def baseline(store: PriceStore, rows: np.ndarray, h: int, cutoff: int, n: int = 200_000,
             seed: int = 0) -> tuple[float, float, float] | None:
    """Forward h-day return of random (ticker, day) pairs in the same universe,
    using only history before `cutoff`. Answers: 'is this better than random?'"""
    if cutoff - h <= 1:
        return None
    rng = np.random.default_rng(seed)
    ri = rows[rng.integers(0, len(rows), n)]
    ti = rng.integers(0, cutoff - h, n)
    f = store.log_close[ri, ti + h] - store.log_close[ri, ti]
    f = f[~np.isnan(f)]
    if len(f) < 100:
        return None
    f = np.expm1(f)
    return float(f.mean()), float(np.median(f)), float((f > 0).mean())


def wilson(p: float, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return (0.0, 1.0)
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    w = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (float(max(0.0, c - w)), float(min(1.0, c + w)))


def cluster_events(starts: np.ndarray, ends: np.ndarray) -> np.ndarray:
    """Matches whose calendar windows overlap (any ticker) form one event."""
    order = np.argsort(starts)
    ids = np.empty(len(starts), dtype=int)
    cur, cur_end = -1, -np.inf
    for i in order:
        if starts[i] > cur_end:
            cur += 1
            cur_end = ends[i]
        else:
            cur_end = max(cur_end, ends[i])
        ids[i] = cur
    return ids


def horizon_stats(h: int, rets: np.ndarray, events: np.ndarray, base, n_boot: int = 4000,
                  min_events: int = 8, seed: int = 0, alpha: float = 0.05) -> HorizonStats:
    """alpha is the FAMILY error rate already divided by the number of horizons
    (Bonferroni), so a whole query has <= 5% chance of any false 'edge'."""
    ok = ~np.isnan(rets)
    rets, events = rets[ok], events[ok]
    n, ev = len(rets), len(np.unique(events))
    bmean, bmed, bhit = base if base else (None, None, None)
    if n == 0:
        return HorizonStats(h, 0, 0, None, None, None, None, None, None, bmean, bmed, bhit, None, None,
                            "insufficient_data")
    hit = float((rets > 0).mean())
    edge, edge_ci = None, None
    if bmean is not None and ev >= 2:
        # Cluster bootstrap: resample whole EVENTS, not single matches, because
        # matches from the same period are not independent evidence.
        rng = np.random.default_rng(seed)
        uniq, inv = np.unique(events, return_inverse=True)
        sums = np.bincount(inv, weights=rets)
        cnts = np.bincount(inv)
        pick = rng.integers(0, len(uniq), (n_boot, len(uniq)))
        boot = sums[pick].sum(axis=1) / cnts[pick].sum(axis=1) - bmean
        edge = float(rets.mean() - bmean)
        edge_ci = (float(np.percentile(boot, 100 * alpha / 2)), float(np.percentile(boot, 100 * (1 - alpha / 2))))
    if ev < min_events or edge_ci is None:
        verdict = "insufficient_data"
    elif edge_ci[0] > 0:
        verdict = "above_baseline"
    elif edge_ci[1] < 0:
        verdict = "below_baseline"
    else:
        verdict = "no_clear_edge"
    return HorizonStats(
        horizon=h, n_matches=n, n_events=ev, mean=float(rets.mean()), median=float(np.median(rets)),
        p10=float(np.percentile(rets, 10)), p90=float(np.percentile(rets, 90)),
        hit_rate=hit, hit_rate_ci=wilson(hit, ev),  # effective n = independent events
        baseline_mean=bmean, baseline_median=bmed, baseline_hit_rate=bhit,
        edge_mean=edge, edge_ci=edge_ci, verdict=verdict)


def nan_quantiles(A: np.ndarray, qs) -> tuple[dict, np.ndarray]:
    """Column-wise percentiles ignoring NaN, fully vectorized (numpy's
    nanpercentile loops over columns in Python: ~100x slower here)."""
    S = np.sort(A, axis=0)                       # NaN sorts last
    cnt = (~np.isnan(A)).sum(axis=0)
    cols = np.arange(A.shape[1])
    out = {}
    for q in qs:
        pos = np.maximum(cnt - 1, 0) * (q / 100.0)
        lo = np.floor(pos).astype(int)
        hi = np.minimum(lo + 1, np.maximum(cnt - 1, 0))
        w = pos - lo
        out[q] = S[lo, cols] * (1 - w) + S[hi, cols] * w
    return out, cnt


def cone(paths, qs=(10, 25, 50, 75, 90)) -> dict | None:
    """paths: (n, L) array of forward % paths (NaN where unknown)."""
    if paths is None or len(paths) == 0:
        return None
    A = np.asarray(paths, dtype=np.float64)
    out, cnt = nan_quantiles(A, qs)
    keep = cnt >= max(3, len(A) // 3)            # stop the cone where too few paths remain
    res = {f"p{q}": arr[keep].tolist() for q, arr in out.items()}
    res["n_paths"] = cnt[keep].tolist()
    return res
