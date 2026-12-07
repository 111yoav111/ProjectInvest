"""The trust layer: what happened after the matches, compared to what
happened after ANY window (the baseline), with honest sample sizes."""
from __future__ import annotations

import numpy as np

from .models import ForwardOutcome, HorizonStats
from .store import PriceStore


def forward_batch(store: PriceStore, rows: np.ndarray, ends: np.ndarray, horizons: list[int],
                  cutoff: int | None = None):
    """All matches at once. Returns (outcomes[n][h] as ForwardOutcome lists,
    per-horizon return arrays, per-horizon market-excess arrays, forward % paths
    matrix (n, hmax+1) with NaN tail).

    cutoff: first day index that is NOT known yet (e.g. the day after the query
    ends). Any outcome that would need data from day >= cutoff is unknown (NaN):
    without this, a match ending just before the query has its 1-year outcome
    computed from days after the query, which is look-ahead in backtests."""
    X, mk = store.log_close, store.market
    T = X.shape[1]
    limit = T if cutoff is None else min(T, cutoff)
    hmax = max(horizons)
    n = len(rows)
    idx = ends[:, None] + np.arange(hmax + 1)[None, :]
    inside = idx < limit
    P = X[rows[:, None], np.minimum(idx, T - 1)].astype(np.float64)
    P[~inside] = np.nan
    P -= P[:, :1]
    # Running min/max that skip NaN gaps (np.fmin/fmax ignore NaN).
    lo = np.fmin.accumulate(np.where(np.isnan(P), np.inf, P), axis=1)
    hi = np.fmax.accumulate(np.where(np.isnan(P), -np.inf, P), axis=1)
    M = mk[np.minimum(idx, T - 1)] - mk[ends][:, None]
    rets, excess, outs = {}, {}, [[] for _ in range(n)]
    for h in horizons:
        ok = inside[:, h] & ~np.isnan(P[:, h])
        r = np.where(ok, np.expm1(P[:, h]), np.nan)
        ex = np.where(ok, r - np.expm1(M[:, h]), np.nan)
        dd = np.where(ok, np.expm1(lo[:, h]), np.nan)
        ru = np.where(ok, np.expm1(hi[:, h]), np.nan)
        rets[h], excess[h] = r, ex
        for k in range(n):
            if ok[k]:
                outs[k].append(ForwardOutcome(h, float(r[k]), float(ex[k]), float(dd[k]), float(ru[k])))
            else:
                outs[k].append(ForwardOutcome(h, None, None, None, None))
    return outs, rets, excess, np.expm1(P)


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


def baseline(store: PriceStore, rows: np.ndarray, h: int, cutoff: int, m: int | None = None,
             band: tuple[float, float] | None = None, **kw) -> dict | None:
    """Single-horizon convenience wrapper around `baselines`."""
    return baselines(store, rows, [h], cutoff, m=m, band=band, **kw).get(h)


def baselines(store: PriceStore, rows: np.ndarray, horizons: list[int], cutoff: int, m: int | None = None,
              band: tuple[float, float] | None = None, n: int = 200_000, n_matched: int = 60_000,
              min_matched: int = 400, seed: int = 0) -> dict[int, dict | None]:
    """Forward outcome of random windows in the same universe, using only days
    before `cutoff` (window end + h < cutoff), for every horizon at once.
    Answers: 'is this better than random?'

    With m and band=(lo, hi), random windows must also pass the SAME filter the
    matches passed: m bars long, with volatility (std of log price) inside the
    band. Matches are similar-volatility windows by construction; comparing
    them with all windows mixes in a different risk profile, which creates
    false 'edges' (measured on S&P 500 data: 1-year false-claim rate 12% -> 5.5%).
    Falls back to unconditioned windows when too few pass (matched=False).
    The window sample is drawn once and shared by all horizons."""
    X, mk = store.log_close, store.market
    hmin = min(horizons)
    if cutoff - hmin <= 1 or len(rows) == 0:
        return {h: None for h in horizons}
    rng = np.random.default_rng(seed)
    matched = False
    if m and band and cutoff - hmin - m > 20:
        lo_s, hi_s = band
        step = max(1, int(np.ceil(m / 300)))              # cap the cost of very long windows
        offs = np.arange(-m + 1, 1, step)
        keep_r, keep_t, drawn = [], [], 0
        while drawn < n_matched:
            k = min(10_000, n_matched - drawn)
            drawn += k
            r_ = rows[rng.integers(0, len(rows), k)]
            t_ = rng.integers(m - 1, cutoff - hmin, k)
            W = X[r_[:, None], t_[:, None] + offs[None, :]]
            with np.errstate(invalid="ignore"):
                sd = W.std(axis=1)                        # NaN if any day is missing
            ok = (sd >= lo_s) & (sd <= hi_s)
            keep_r.append(r_[ok]); keep_t.append(t_[ok])
        ri, ti = np.concatenate(keep_r), np.concatenate(keep_t)
        matched = len(ri) >= min_matched
    if not matched:
        ri = rows[rng.integers(0, len(rows), n)]
        ti = rng.integers(0, cutoff - hmin, n)
    out: dict[int, dict | None] = {}
    for h in horizons:
        sel = ti + h < cutoff
        r_h, t_h = ri[sel], ti[sel]
        f = X[r_h, t_h + h] - X[r_h, t_h]
        fm = mk[t_h + h] - mk[t_h]
        ok = ~np.isnan(f) & ~np.isnan(fm)          # a gap in the market proxy must not turn every mean into NaN
        f, fm = f[ok], fm[ok]
        if len(f) < 100:
            out[h] = None
            continue
        ret = np.expm1(f)
        exc = ret - np.expm1(fm)
        out[h] = {"mean": float(ret.mean()), "median": float(np.median(ret)), "hit": float((ret > 0).mean()),
                  "excess_mean": float(exc.mean()), "n": int(len(ret)), "matched": bool(matched)}
    return out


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


def _cluster_ci(vals: np.ndarray, events: np.ndarray, center: float, alpha: float,
                periods: np.ndarray | None = None) -> tuple[float, float]:
    """CI for mean(vals) - center that treats correlated matches as correlated.

    Two kinds of dependence: matches from the same period (`events`, windows
    overlap) and matches whose OUTCOMES overlap in calendar time (`periods`:
    forward windows in the same horizon-long calendar block share the market's
    and sectors' moves even when the pattern windows themselves are years
    apart). Cluster-robust variance (CR1), two-way when `periods` is given
    (Cameron-Gelbach-Miller: V_event + V_period - V_both), with a Student-t
    quantile on (clusters - 1) degrees of freedom.

    Replaces a percentile cluster bootstrap that was too narrow: on random-walk
    data (no edge exists) it flagged 7-10% of queries per horizon at a nominal
    5%; this interval flags 5-7% (tests/test_engine.py pins it)."""
    from scipy.stats import t as tdist
    n = len(vals)
    d = float(vals.mean() - center)
    r = vals - vals.mean()

    def var(ids):
        _, inv = np.unique(ids, return_inverse=True)
        g = int(inv.max()) + 1
        if g < 2:
            return np.inf, g
        s = np.bincount(inv, weights=r)
        return g / (g - 1) * float(np.sum(s * s)) / (n * n), g

    v, g = var(events)
    if periods is not None:
        vp, gp = var(periods)
        _, both = np.unique(np.stack([events, periods]), axis=1, return_inverse=True)
        vb, _ = var(both.ravel())
        v, g = max(v + vp - vb, v, vp), min(g, gp)      # never narrower than either one-way variance
    if not np.isfinite(v) or g < 2:
        return (-np.inf, np.inf)
    w = float(tdist.ppf(1 - alpha / 2, g - 1) * np.sqrt(v))
    return (d - w, d + w)


def horizon_stats(h: int, rets: np.ndarray, events: np.ndarray, base, n_boot: int = 4000,
                  min_events: int = 8, seed: int = 0, alpha: float = 0.05,
                  excess: np.ndarray | None = None, ends: np.ndarray | None = None) -> HorizonStats:
    """alpha is the FAMILY error rate already divided by the number of horizons
    (Bonferroni), so a whole query has <= 5% chance of any false 'edge'.

    The verdict uses market-adjusted (excess) returns when available: matches
    cluster in time, and raw returns would credit the pattern for whatever the
    whole market did in those years.

    ends: each match's last day (daily index). With it, matches whose outcomes
    fall in the same h-day calendar block count as dependent (see _cluster_ci).
    n_boot and seed are kept for callers of the earlier bootstrap; unused."""
    if isinstance(base, tuple):                       # backward compatible (mean, median, hit)
        base = {"mean": base[0], "median": base[1], "hit": base[2]}
    base = base or {}
    ok = ~np.isnan(rets)
    rets, ev_ids = rets[ok], events[ok]
    per = None if ends is None else np.asarray(ends, dtype=np.int64)[ok] // max(1, int(h))
    exc = None if excess is None else np.asarray(excess, dtype=float)[ok]
    n, ev = len(rets), len(np.unique(ev_ids))
    bmean, bmed, bhit = base.get("mean"), base.get("median"), base.get("hit")
    bex = base.get("excess_mean")
    if bmean is not None and not np.isfinite(bmean):
        bmean = None
    if bex is not None and not np.isfinite(bex):     # no usable market numbers: no market-adjusted verdict
        bex = None
    common = dict(baseline_excess_mean=bex, baseline_matched=bool(base.get("matched", False)),
                  baseline_n=base.get("n"))
    if n == 0:
        return HorizonStats(h, 0, 0, None, None, None, None, None, None, bmean, bmed, bhit, None, None,
                            "insufficient_data", verdict_basis="excess_vs_market" if exc is not None else "raw",
                            **common)
    edge = edge_ci = None
    if bmean is not None and ev >= 2:
        edge = float(rets.mean() - bmean)
        edge_ci = _cluster_ci(rets, ev_ids, bmean, alpha, per)
    ex_mean = ex_edge = ex_ci = None
    if exc is not None and not np.isnan(exc).any():
        ex_mean = float(exc.mean())
        if bex is not None and ev >= 2:
            ex_edge = ex_mean - bex
            ex_ci = _cluster_ci(exc, ev_ids, bex, alpha, per)
    basis, ci = ("excess_vs_market", ex_ci) if exc is not None else ("raw", edge_ci)
    if ev < min_events or ci is None:
        verdict = "insufficient_data"
    elif ci[0] > 0:
        verdict = "above_baseline"
    elif ci[1] < 0:
        verdict = "below_baseline"
    else:
        verdict = "no_clear_edge"
    hit = float((rets > 0).mean())
    return HorizonStats(
        horizon=h, n_matches=n, n_events=ev, mean=float(rets.mean()), median=float(np.median(rets)),
        p10=float(np.percentile(rets, 10)), p90=float(np.percentile(rets, 90)),
        hit_rate=hit, hit_rate_ci=wilson(hit, ev),  # effective n = independent events
        baseline_mean=bmean, baseline_median=bmed, baseline_hit_rate=bhit,
        edge_mean=edge, edge_ci=edge_ci, verdict=verdict,
        excess_mean=ex_mean, edge_excess=ex_edge, edge_excess_ci=ex_ci, verdict_basis=basis, **common)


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
