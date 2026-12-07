"""PatternEngine: the one object the bigger project talks to.

    engine = PatternEngine(PriceStore.load("data/us_stocks"))   # once, at startup
    result = engine.search(PatternQuery("NVDA", "2026-09-01", "2026-11-06"))
    payload = result.to_dict()                                   # JSON-safe
"""
from __future__ import annotations

import json
import threading
import time
from collections import OrderedDict
from dataclasses import asdict

import numpy as np

from .index import HAS_NUMBA, Candidates, ScaleIndex
from .models import Match, PatternQuery, SearchResult, parse_horizon
from .stats import baselines, cluster_events, cone, forward_batch, horizon_stats
from .store import PriceStore


class PatternEngine:
    def __init__(self, store: PriceStore, weekly_after_bars: int = 260, cache_fft: bool = True,
                 chunk_rows: int = 512, threads: int | None = None, stats_sample: int = 50,
                 min_bars: int = 20, coarse_levels=((2, 32), (4, 48), (8, 160)),
                 result_cache: int = 256, low_memory: bool = False):
        """weekly_after_bars: queries longer than this (~1 year of trading days)
        are searched on weekly bars, which keeps long windows fast and smooths noise.
        stats_sample: how many diverse matches feed the statistics (top_k of
        them are shown to the user).
        threads: CPU threads per search (None = all cores). threads=1 is the
        best setting for a server: each search uses one core and releases the
        GIL, so concurrent searches (and your agents) run side by side.
        low_memory: skip the precomputed prefix sums (saves ~0.6 GB at 5,000
        tickers x 31 years) at ~15-25% slower scans.
        coarse_levels: multi-resolution search as (factor, min_bars) pairs. A
        window of >= min_bars days is first scanned on factor-day averaged bars
        (4x / 8x less data), then only the best candidates are re-checked
        exactly at daily resolution. Pass () to always scan at full resolution."""
        t0 = time.perf_counter()
        if threads is not None and threads > 1 and HAS_NUMBA:
            import numba
            numba.set_num_threads(max(1, min(threads, numba.config.NUMBA_NUM_THREADS)))
        self.threads = threads
        self.daily = store
        self.weekly = store.resample_weekly()
        kw = dict(cache_fft=cache_fft, chunk_rows=chunk_rows, threads=threads, low_memory=low_memory)
        self.indexes = {
            "daily": ScaleIndex(self.daily, "daily", **kw),
            "weekly": ScaleIndex(self.weekly, "weekly", **kw),
        }
        self.coarse = {f: (ScaleIndex.coarse(self.indexes["daily"], f), mb)
                       for f, mb in sorted(coarse_levels)}
        self.use_coarse = True
        self._results: OrderedDict = OrderedDict()
        self._result_cache = result_cache
        self._baselines: dict = {}
        self._lock = threading.Lock()          # guards the two caches
        self.weekly_after_bars = weekly_after_bars
        self.stats_sample = stats_sample
        self.min_bars = min_bars
        self.build_seconds = time.perf_counter() - t0

    @classmethod
    def load(cls, path: str, **kw) -> "PatternEngine":
        return cls(PriceStore.load(path), **kw)

    # ------------------------------------------------------------------
    def search(self, q: PatternQuery) -> SearchResult:
        """Results are cached: agents often repeat the same question. Treat
        the returned object as read-only."""
        key = json.dumps(asdict(q), sort_keys=True, default=str)
        with self._lock:
            hit = self._results.get(key)
            if hit is not None:
                self._results.move_to_end(key)
                return hit
        res = self._search(q)
        if self._result_cache:
            with self._lock:
                self._results[key] = res
                while len(self._results) > self._result_cache:
                    self._results.popitem(last=False)
        return res

    def clear_cache(self) -> None:
        with self._lock:
            self._results.clear(); self._baselines.clear()

    def _search(self, q: PatternQuery) -> SearchResult:
        tm, t0 = {}, time.perf_counter()
        warnings: list[str] = []
        horizons = [parse_horizon(h) for h in q.horizons]
        row = self.daily.index_of(q.ticker)
        d0, d1 = self.daily.date_range_idx(q.start, q.end)

        scale = "daily" if (d1 - d0 + 1) <= self.weekly_after_bars else "weekly"
        st = self.daily if scale == "daily" else self.weekly
        ix = self.indexes[scale]
        j0, j1 = (d0, d1) if scale == "daily" else st.date_range_idx(q.start, q.end)
        qv = ix.Xc[row, j0:j1 + 1].astype(np.float64)
        m = len(qv)
        if np.isnan(st.log_close[row, j0:j1 + 1]).any():
            raise ValueError(f"{q.ticker} has no price data for part of {q.start}..{q.end}")
        if m < 5:
            raise ValueError(f"Window has only {m} {scale} bars; pick a longer period")
        if m < self.min_bars:
            warnings.append(f"Short window ({m} bars). Short shapes match almost anything, so treat "
                            f"results as weak evidence; {self.min_bars}+ bars is more reliable.")

        rows = self.daily.rows_for_universe(q.universe, q.ticker, d1)
        # The benchmark (e.g. SPY) is the market itself, not a comparable
        # stock: keep it out of matches unless the caller listed it explicitly.
        bench = self.daily.benchmark_row()
        if bench is not None and isinstance(q.universe, str):
            rows = rows[rows != bench]
        max_end = j0 - 1 if q.only_before_query else st.log_close.shape[1] - 1

        # Time-warped versions of the query (same shape, faster/slower).
        qmap: dict[int, np.ndarray] = {}
        warp_of: dict[int, float] = {}
        # Below 20 bars a "faster/slower" version differs by a bar or two:
        # pointless and it triples the cost, so only exact speed is searched.
        warps = q.warps if m >= 20 else (1.0,)
        for w in warps:
            mw = int(round(m * w))
            if mw < 5 or mw in qmap:
                continue
            qmap[mw] = np.interp(np.linspace(0, m - 1, mw), np.arange(m), qv) if mw != m else qv
            warp_of[mw] = float(w)
        tm["prepare"] = _ms(t0)

        t1 = time.perf_counter()
        top_c = max(200, q.top_k * 30, self.stats_sample * 8)
        sig_q = float(qv.std())
        f, cix = 0, None
        if scale == "daily" and self.use_coarse and not q.exact:
            for fac, (ci, mb) in self.coarse.items():   # largest factor that fits
                if min(qmap) >= mb:
                    f, cix = fac, ci
        if cix is not None:
            # Level 1: scan 4-day averaged bars (4x less data), wider amplitude
            # band since averaging shrinks volatility slightly.
            cq, mc_to_m = [], {}
            for mw, v in qmap.items():
                mc = mw // f
                if mc in mc_to_m:
                    continue
                vv = np.interp(np.linspace(0, mw - 1, mc * f), np.arange(mw), v)
                cq.append((warp_of[mw], vv.reshape(mc, f).mean(axis=1)))
                mc_to_m[mc] = mw
            sig_c = float(np.mean([c.std() for _, c in cq]))
            coarse = cix.scan(rows, cq, (max_end + 1) // f - 1, sig_q=sig_c,
                                      amp_tol=q.amplitude_tolerance * 1.3, top_c=top_c * 2)
            tm[f"scan_coarse_x{f}"] = _ms(t1)
            # Level 2: exact check of the candidates at daily resolution.
            t2 = time.perf_counter()
            cands = ix.refine(coarse, f, qmap, mc_to_m, max_end,
                              sig_q / q.amplitude_tolerance, sig_q * q.amplitude_tolerance)
        else:
            cands = ix.scan(rows, [(warp_of[mw], v) for mw, v in qmap.items()], max_end,
                            sig_q=sig_q, amp_tol=q.amplitude_tolerance, top_c=top_c)
            tm["scan"] = _ms(t1)
            t2 = time.perf_counter()
            if len(cands.r):
                cands.r = ix.exact_corr(cands, qmap)
        picked = self._select(cands, q, row, j0, j1, max(q.top_k, self.stats_sample))
        tm["refine_select"] = _ms(t2)

        t3 = time.perf_counter()
        result = self._assemble(q, picked, cands, st, scale, m, row, d0, d1, horizons, rows, warnings)
        tm["outcomes_stats"] = _ms(t3)
        tm["total"] = _ms(t0)
        result.timings_ms = tm
        return result

    # ------------------------------------------------------------------
    def _select(self, c: Candidates, q: PatternQuery, qrow: int, j0: int, j1: int, k: int) -> np.ndarray:
        """Greedy pick by correlation with two diversity rules:
        no overlapping windows on the same ticker, and at most
        `max_per_event` matches from any one calendar period."""
        order = np.argsort(-c.r)
        S = np.empty(k, np.int64); E = np.empty(k, np.int64); R = np.empty(k, np.int64)
        acc: list[int] = []
        n = 0
        mpe = q.max_per_event
        for i in order:
            ri = c.r[i]
            if ri < q.min_correlation or not np.isfinite(ri):
                break
            s, e, rw = c.pos[i], c.pos[i] + c.m[i] - 1, c.rows[i]
            if rw == qrow and s <= j1 and j0 <= e:
                continue                    # the query itself
            if n:
                ov = (S[:n] <= e) & (E[:n] >= s)
                if ov.any() and ((R[:n][ov] == rw).any() or ov.sum() >= mpe):
                    continue
            S[n], E[n], R[n] = s, e, rw
            acc.append(i)
            n += 1
            if n >= k:
                break
        return np.array(acc, dtype=np.int64)

    def _baseline_for(self, rows: np.ndarray, horizons: list[int], cutoff: int, m: int,
                   band: tuple[float, float]) -> dict:
        """Random windows of the same length and volatility band as the query
        (the filter matches had to pass), known before `cutoff`.
        Cached per (universe, horizons, month of cutoff, length, volatility
        bucket): those shifts don't change a 60k-sample baseline meaningfully."""
        ukey = "all" if len(rows) == self.daily.n else hash(rows.tobytes())
        vb = int(round(np.log(max(band[0] * band[1], 1e-12)) * 4))      # ~12% wide buckets
        key = (ukey, tuple(horizons), cutoff // 21, m, vb)
        with self._lock:
            hit = self._baselines.get(key)
        if hit is not None:
            return hit
        c = (cutoff // 21) * 21 or cutoff
        val = baselines(self.daily, rows, horizons, c, m=m, band=band)
        with self._lock:
            if len(self._baselines) > 4096:
                self._baselines.clear()
            self._baselines[key] = val
        return val

    def _assemble(self, q, picked, c, st, scale, m, row, d0, d1, horizons, rows, warnings) -> SearchResult:
        D = self.daily
        T = D.log_close.shape[1]
        starts, ends = c.pos[picked], c.pos[picked] + c.m[picked] - 1
        events = cluster_events(starts, ends) if len(picked) else np.array([], dtype=int)
        # Everything after the query's last day is the unknown future: no match
        # outcome and no baseline sample may use it.
        cutoff = d1 + 1 if q.only_before_query else T

        rws = c.rows[picked]
        e_daily = np.searchsorted(D.dates, st.dates[ends], "left")      # outcomes always on daily data
        if len(picked):
            outs, rets, excess, paths = forward_batch(D, rws, e_daily, horizons, cutoff=cutoff)
        else:
            outs, paths = [], None
            rets = excess = {h: np.array([]) for h in horizons}
        matches = []
        for n in range(min(q.top_k, len(picked))):
            i, s, e, rw = picked[n], int(starts[n]), int(ends[n]), int(rws[n])
            tk = str(D.tickers[rw])
            fp = None
            if q.include_paths:
                win = st.log_close[rw, s:e + 1].astype(np.float64)
                p = paths[n]
                fp = [None if np.isnan(v) else float(v) for v in p]
            matches.append(Match(
                ticker=tk, start=str(st.dates[s]), end=str(st.dates[e]),
                correlation=round(float(c.r[i]), 4), warp=float(c.warp[i]), scale=scale,
                event_id=int(events[n]), forward=outs[n], sector=D.meta.get(tk, {}).get("sector"),
                window_path=np.expm1(win - win[0]).tolist() if q.include_paths else None,
                forward_path=fp))

        alpha = 0.05 / len(horizons)          # Bonferroni across horizons
        m_daily = d1 - d0 + 1
        with np.errstate(invalid="ignore"):
            sig = float(np.nanstd(D.log_close[row, d0:d1 + 1].astype(np.float64)))
        band = (sig / q.amplitude_tolerance, sig * q.amplitude_tolerance)
        bases = self._baseline_for(rows, horizons, cutoff, m_daily, band)
        stats = [horizon_stats(h, np.asarray(rets[h], dtype=float), events, bases.get(h), alpha=alpha,
                               excess=np.asarray(excess[h], dtype=float), ends=e_daily) for h in horizons]
        lost = [h for h in horizons if len(picked) and np.isnan(rets[h]).mean() > 0.5]
        if lost and q.only_before_query and cutoff < T:
            warnings.append(f"Horizon(s) {lost}: most matches are too recent for their outcome to be "
                            f"known as of the query date, so those stats rest on fewer periods.")

        if not len(picked):
            warnings.append("No matches passed the filters. Try universe='all', a wider "
                            "amplitude_tolerance, or a longer/shorter window.")
        else:
            best = float(c.r[picked[0]])
            if best < 0.8:
                warnings.append(f"Best match correlation is only {best:.2f}; this shape is unusual "
                                f"and the matches are loose.")
            ev = len(np.unique(events))
            if ev < 8:
                warnings.append(f"Only {ev} independent periods found; statistics are not reliable.")

        qd = asdict(q) if hasattr(q, "__dataclass_fields__") else dict(q)
        return SearchResult(query=qd, scale=scale, window_bars=m, matches=matches, stats=stats,
                            cone=cone(paths), warnings=warnings)


def _ms(t: float) -> float:
    return round((time.perf_counter() - t) * 1000, 1)
