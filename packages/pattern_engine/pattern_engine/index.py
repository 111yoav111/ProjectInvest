"""The fast part: batched MASS (FFT similarity search) over every ticker.

For a query of length m, z-normalized Pearson correlation against EVERY
window of EVERY ticker is computed with one FFT multiply per ticker:

    r[t] = sum(qz * x[t:t+m]) / (m * std(x[t:t+m]))

(sum(qz) = 0, so the window mean drops out of the numerator.)

Speed tricks:
  1. The FFT of every ticker's history is computed ONCE at startup and cached.
     A query costs one complex multiply + one inverse FFT per ticker.
  2. Prefix sums of x and x^2 are also precomputed at startup (float64), so a
     window's mean/std is two subtractions. (low_memory=True computes them
     per query instead, once per chunk, shared by all speed variants.)
  3. The scan kernel is branch-free and vectorizable (SIMD): one pass writes
     every window's correlation (masked to -inf when invalid), a second pass
     takes the best start in each block of m/2. Measured 1.2-2x faster than a
     branchy loop; it now runs near the machine's memory-bandwidth limit.
  4. Block-max collapses neighbouring windows of the same match before any
     sorting, so only thousands of candidates are sorted, not millions.
  5. Float32 for the scan; final candidates are re-scored exactly in float64.

Thread safety: each kernel is compiled twice. The single-thread version
releases the GIL (nogil), so many concurrent searches run truly in parallel
on a server. The multi-thread version runs under a lock, because Numba's
fallback threading layer ("workqueue") crashes the process on concurrent
parallel calls.
"""
from __future__ import annotations

import os
import threading
from dataclasses import dataclass

import numpy as np
from scipy import fft as sfft

from .store import PriceStore

try:
    if os.environ.get("PATTERN_ENGINE_NO_NUMBA"):
        raise ImportError
    from numba import njit, prange
    HAS_NUMBA = True
except ImportError:  # pure-numpy fallback, same results
    HAS_NUMBA = False

_PAR_LOCK = threading.Lock()


@dataclass
class Candidates:
    rows: np.ndarray    # ticker row index
    pos: np.ndarray     # window start index (in this scale)
    m: np.ndarray       # window length (bars), differs per warp
    warp: np.ndarray
    r: np.ndarray       # correlation (approximate after scan, exact after refine/rerank)

    def take(self, idx) -> "Candidates":
        return Candidates(self.rows[idx], self.pos[idx], self.m[idx], self.warp[idx], self.r[idx])


# ----------------------------------------------------------------------------
# Kernels
# ----------------------------------------------------------------------------
def _prefix_impl(Xc, cs1, cs2):
    R, T = Xc.shape
    for i in prange(R):
        a1 = 0.0
        a2 = 0.0
        cs1[i, 0] = 0.0
        cs2[i, 0] = 0.0
        for t in range(T):
            v = np.float64(Xc[i, t])
            a1 += v
            a2 += v * v
            cs1[i, t + 1] = a1
            cs2[i, t + 1] = a2


def _scan_impl(conv, cs1, cs2, first, last, m, P, lo, hi, b, best, bpos):
    R, nb = best.shape
    lo2 = max(lo * lo, 1e-12)
    hi2 = hi * hi
    invm = 1.0 / m
    off = m - 1
    for i in prange(R):
        c1 = cs1[i]
        c2 = cs2[i]
        crow = conv[i]
        t_lo = max(first[i], 0)
        t_hi = min(P - 1, last[i] - m + 1)
        r = np.empty(nb * b)
        for t in range(nb * b):               # branch-free -> SIMD
            tt = min(t, P - 1)
            mu = (c1[tt + m] - c1[tt]) * invm
            var = (c2[tt + m] - c2[tt]) * invm - mu * mu
            v = crow[off + tt] * invm / np.sqrt(max(var, 1e-30))
            ok = (var >= lo2) & (var <= hi2) & (t >= t_lo) & (t <= t_hi)
            r[t] = v if ok else -np.inf
        for k in range(nb):                    # best start per block
            bv = -np.inf
            bp = k * b
            for t in range(k * b, k * b + b):
                if r[t] > bv:
                    bv = r[t]
                    bp = t
            best[i, k] = bv
            bpos[i, k] = bp


def _rescore_impl(Xc, rows, s0, S, m, qz, first, last, max_end, lo, hi, out_r, out_pos):
    """Exact float64 correlation of each candidate at S consecutive starts
    s0..s0+S-1 (S=1 for a plain re-score); keeps the best valid start."""
    C = len(rows)
    for n in prange(C):
        i = rows[n]
        x = Xc[i]
        t0 = s0[n]
        t_lo = first[i]
        t_hi = min(last[i], max_end) - m + 1
        s1 = 0.0
        s2 = 0.0
        for j in range(m):
            v = np.float64(x[t0 + j])
            s1 += v
            s2 += v * v
        bv = -np.inf
        bp = t0
        for o in range(S):
            t = t0 + o
            if o > 0:
                a = np.float64(x[t - 1])
                c = np.float64(x[t + m - 1])
                s1 += c - a
                s2 += c * c - a * a
            if t < t_lo or t > t_hi:
                continue
            mu = s1 / m
            var = s2 / m - mu * mu
            if var <= 1e-12:
                continue
            sig = np.sqrt(var)
            if sig < lo or sig > hi:
                continue
            d = 0.0
            for j in range(m):
                d += qz[j] * np.float64(x[t + j])
            r = d / (m * sig)
            if r > bv:
                bv = r
                bp = t
        out_r[n] = bv
        out_pos[n] = bp


def _renamed(fn, suffix):
    """Copy of fn under a new name. Numba's disk cache is keyed by function
    name, so the serial and parallel builds MUST have different names, or the
    'serial' kernel silently loads the parallel one from the cache."""
    import sys
    import types
    kw = {"co_qualname": fn.__qualname__ + suffix} if sys.version_info >= (3, 11) else {}
    g = types.FunctionType(fn.__code__.replace(co_name=fn.__name__ + suffix, **kw),
                           fn.__globals__, fn.__name__ + suffix, fn.__defaults__, fn.__closure__)
    g.__qualname__ = fn.__qualname__ + suffix
    return g


if HAS_NUMBA:
    _FM = {"contract", "arcp", "afn"}   # safe fast-math: no assumptions about inf/nan
    _prefix_par = njit(parallel=True, cache=True)(_renamed(_prefix_impl, "_par"))
    _prefix_ser = njit(nogil=True, cache=True)(_renamed(_prefix_impl, "_ser"))
    _scan_par = njit(parallel=True, cache=True, fastmath=_FM)(_renamed(_scan_impl, "_par"))
    _scan_ser = njit(nogil=True, cache=True, fastmath=_FM)(_renamed(_scan_impl, "_ser"))
    _rescore_par = njit(parallel=True, cache=True)(_renamed(_rescore_impl, "_par"))
    _rescore_ser = njit(nogil=True, cache=True)(_renamed(_rescore_impl, "_ser"))


def _numpy_prefix(Xc, cs1, cs2):
    X = Xc.astype(np.float64)
    cs1[:, 0] = 0.0; np.cumsum(X, axis=1, out=cs1[:, 1:])
    cs2[:, 0] = 0.0; np.cumsum(X * X, axis=1, out=cs2[:, 1:])


def _numpy_scan(conv, cs1, cs2, first, last, m, P, lo, hi, b, best, bpos):
    nb = best.shape[1]
    conv = conv[:, m - 1:m - 1 + P]
    mu = (cs1[:, m:m + P] - cs1[:, :P]) / m
    var = (cs2[:, m:m + P] - cs2[:, :P]) / m - mu * mu
    with np.errstate(all="ignore"):
        r = conv / (m * np.sqrt(np.maximum(var, 1e-30)))
    t = np.arange(P)[None, :]
    bad = (t < first[:, None]) | (t + m - 1 > last[:, None]) | (var < max(lo * lo, 1e-12)) | (var > hi * hi)
    r[bad] = -np.inf
    pad = nb * b - P
    if pad:
        r = np.pad(r, ((0, 0), (0, pad)), constant_values=-np.inf)
    blocks = r.reshape(r.shape[0], nb, b)
    arg = blocks.argmax(axis=2)
    best[:] = np.take_along_axis(blocks, arg[..., None], axis=2)[..., 0]
    bpos[:] = np.arange(nb)[None, :] * b + arg


def _ffill_rows(x: np.ndarray) -> np.ndarray:
    """Forward-fill internal gaps (trading halts) so a window is valid iff it
    lies between a ticker's first and last real price."""
    mask = np.isnan(x)
    idx = np.where(~mask, np.arange(x.shape[1]), 0)
    np.maximum.accumulate(idx, axis=1, out=idx)
    return x[np.arange(x.shape[0])[:, None], idx]


def _concat(parts: list[Candidates]) -> Candidates:
    if not parts:
        e = np.array([], dtype=np.int64)
        return Candidates(e, e, e, np.array([]), np.array([]))
    return Candidates(*(np.concatenate([getattr(p, f) for p in parts])
                        for f in ("rows", "pos", "m", "warp", "r")))


# ----------------------------------------------------------------------------
class ScaleIndex:
    def __init__(self, store: PriceStore, name: str, cache_fft: bool = True,
                 chunk_rows: int = 512, threads: int | None = None, low_memory: bool = False,
                 _arrays=None):
        self.store, self.name = store, name
        self.chunk_rows = chunk_rows
        self.threads = threads
        self.workers = -1 if threads is None else threads
        self.low_memory = low_memory
        if _arrays is not None:            # used by coarse()
            self.Xc, self.first, self.last = _arrays
        else:
            X = store.log_close
            valid = ~np.isnan(X)
            has = valid.any(axis=1)
            self.first = np.where(has, valid.argmax(axis=1), X.shape[1]).astype(np.int64)
            self.last = np.where(has, X.shape[1] - 1 - valid[:, ::-1].argmax(axis=1), -1).astype(np.int64)
            Xf = _ffill_rows(X).astype(np.float64)
            with np.errstate(all="ignore"):
                mu = np.nanmean(Xf, axis=1)
            Xf -= np.nan_to_num(mu)[:, None]
            Xf[np.isnan(Xf)] = 0.0          # leading NaNs (pre-IPO) -> 0, masked out later
            self.Xc = Xf.astype(np.float32)  # centred log price
            del Xf
        n, self.T = self.Xc.shape
        # L >= T is enough: circular wrap-around only touches indices we discard.
        self.L = sfft.next_fast_len(self.T, real=True)
        self.Xf = None
        if cache_fft:
            self.Xf = np.empty((n, self.L // 2 + 1), dtype=np.complex64)
            for a in range(0, n, chunk_rows):
                self.Xf[a:a + chunk_rows] = sfft.rfft(self.Xc[a:a + chunk_rows], n=self.L,
                                                      axis=1, workers=self.workers)
        self.cs1 = self.cs2 = None
        if not low_memory:
            self.cs1 = np.empty((n, self.T + 1))
            self.cs2 = np.empty((n, self.T + 1))
            for a in range(0, n, chunk_rows):
                self._prefix(self.Xc[a:a + chunk_rows], self.cs1[a:a + chunk_rows], self.cs2[a:a + chunk_rows])
        if HAS_NUMBA:   # compile (or load from disk cache) now, not on the first user query
            z = np.zeros((1, 9), np.float32)
            c = np.zeros((1, 10))
            for fn in (_scan_par, _scan_ser):
                fn(z, c, c, np.zeros(1, np.int64), np.full(1, 8, np.int64), 4, 4, 0.0, 1.0, 2,
                   np.empty((1, 2)), np.empty((1, 2), np.int64))
            _prefix_ser(z, c, c)
            for fn in (_rescore_par, _rescore_ser):
                fn(z, np.zeros(1, np.int64), np.zeros(1, np.int64), 2, 4, np.zeros(4), np.zeros(1, np.int64),
                   np.full(1, 8, np.int64), 8, 0.0, 1.0, np.empty(1), np.empty(1, np.int64))

    # --- kernel dispatch -----------------------------------------------------
    def _prefix(self, Xc, cs1, cs2):
        if not HAS_NUMBA:
            return _numpy_prefix(Xc, cs1, cs2)
        if self.threads == 1:
            return _prefix_ser(Xc, cs1, cs2)
        with _PAR_LOCK:
            return _prefix_par(Xc, cs1, cs2)

    def _rescore(self, *args):
        if self.threads == 1:
            return _rescore_ser(*args)
        with _PAR_LOCK:
            return _rescore_par(*args)

    def _kernel(self, *args):
        if not HAS_NUMBA:
            return _numpy_scan(*args)
        if self.threads == 1:
            return _scan_ser(*args)
        with _PAR_LOCK:
            return _scan_par(*args)

    # ------------------------------------------------------------------
    @classmethod
    def coarse(cls, parent: "ScaleIndex", f: int) -> "ScaleIndex":
        """Coarse level of the multi-resolution search: every f bars averaged
        into one (PAA). f times less data, so the scan is ~f times cheaper."""
        N, T = parent.Xc.shape
        Tc = T // f
        Xc = parent.Xc[:, :Tc * f].reshape(N, Tc, f).mean(axis=2, dtype=np.float64).astype(np.float32)
        first = (-(-parent.first // f)).astype(np.int64)     # first fully-valid coarse bar
        last = np.minimum((parent.last + 1) // f - 1, Tc - 1).astype(np.int64)
        ix = cls(parent.store, parent.name + f"/{f}", cache_fft=parent.Xf is not None,
                 chunk_rows=parent.chunk_rows, threads=parent.threads,
                 low_memory=parent.low_memory, _arrays=(Xc, first, last))
        ix.factor = f
        return ix

    # ------------------------------------------------------------------
    def scan(self, rows: np.ndarray, queries: list[tuple[float, np.ndarray]], max_end: int,
             sig_q: float, amp_tol: float, top_c: int) -> Candidates:
        """queries: list of (warp, query values). Returns the best `top_c`
        de-duplicated candidates per (chunk, warp)."""
        prepared = []
        for warp, q in queries:
            m = len(q)
            if m >= self.T or max_end - m + 1 < 0:
                continue
            qz = (q - q.mean()) / q.std()
            Qf = sfft.rfft(qz[::-1].astype(np.float32), n=self.L).astype(np.complex64)
            prepared.append((warp, m, Qf))

        out = {k: [] for k in ("rows", "pos", "m", "warp", "r")}
        lo_sig, hi_sig = sig_q / amp_tol, sig_q * amp_tol
        all_rows = len(rows) == self.Xc.shape[0] and (rows == np.arange(len(rows))).all()
        spec = np.empty((min(self.chunk_rows, len(rows)), self.L // 2 + 1), dtype=np.complex64)
        for a in range(0, len(rows), self.chunk_rows):
            # Contiguous slices (no copies) when searching the whole universe.
            if all_rows:
                sl = slice(a, a + self.chunk_rows)
                rr, Xc, first, last = rows[sl], self.Xc[sl], self.first[sl], self.last[sl]
                Xf = self.Xf[sl] if self.Xf is not None else None
            else:
                rr = rows[a:a + self.chunk_rows]
                Xc, first, last = self.Xc[rr], self.first[rr], self.last[rr]
                Xf = self.Xf[rr] if self.Xf is not None else None
            if Xf is None:
                Xf = sfft.rfft(Xc, n=self.L, axis=1, workers=self.workers)
            if self.cs1 is not None:
                cs1, cs2 = (self.cs1[sl], self.cs2[sl]) if all_rows else (self.cs1[rr], self.cs2[rr])
            else:   # low_memory: once per chunk, shared by all speed variants
                cs1 = np.empty((len(rr), self.T + 1)); cs2 = np.empty((len(rr), self.T + 1))
                self._prefix(Xc, cs1, cs2)

            for warp, m, Qf in prepared:
                P = max_end - m + 2              # window starts 0..max_end-m+1
                sp = spec[:len(rr)]
                np.multiply(Xf, Qf[None, :], out=sp)
                conv = sfft.irfft(sp, n=self.L, axis=1, workers=self.workers, overwrite_x=True)
                b = max(1, m // 2)
                nb = -(-P // b)
                best = np.empty((len(rr), nb))
                bpos = np.empty((len(rr), nb), dtype=np.int64)
                self._kernel(conv, cs1, cs2, first, last, m, P, lo_sig, hi_sig, b, best, bpos)
                flat = best.ravel()
                k = min(top_c, flat.size)
                sel = np.argpartition(-flat, k - 1)[:k]
                sel = sel[np.isfinite(flat[sel])]
                ri, bi = np.divmod(sel, nb)
                out["rows"].append(rr[ri])
                out["pos"].append(bpos[ri, bi])
                out["m"].append(np.full(len(sel), m))
                out["warp"].append(np.full(len(sel), warp))
                out["r"].append(flat[sel])

        cat = {k: (np.concatenate(v) if v else np.array([])) for k, v in out.items()}
        return Candidates(rows=cat["rows"].astype(np.int64), pos=cat["pos"].astype(np.int64),
                          m=cat["m"].astype(np.int64), warp=cat["warp"].astype(float), r=cat["r"])

    # ------------------------------------------------------------------
    def refine(self, c: Candidates, f: int, qmap: dict[int, np.ndarray], mc_to_m: dict[int, int],
               max_end: int, lo_sig: float, hi_sig: float, keep: int = 8000) -> Candidates:
        """Turn coarse candidates into exact full-resolution matches: test every
        fine start within -f..2f bars of each coarse hit, exactly in float64,
        with the TRUE amplitude filter, and keep the best per candidate.
        Only the `keep` strongest coarse candidates are refined."""
        if len(c.r) > keep:
            c = c.take(np.argpartition(-c.r, keep - 1)[:keep])
        S = 3 * f                                              # fine offsets to test
        if HAS_NUMBA:
            out = []
            for mc in np.unique(c.m):
                idx = np.where(c.m == mc)[0]
                m = mc_to_m[int(mc)]
                q = qmap[m]
                qz = (q - q.mean()) / q.std()
                rows = np.ascontiguousarray(c.rows[idx])
                s0 = np.clip(c.pos[idx] * f - f, 0, self.T - m - S + 1).astype(np.int64)
                r = np.empty(len(idx)); pos = np.empty(len(idx), np.int64)
                self._rescore(self.Xc, rows, s0, S, m, qz, self.first, self.last, max_end,
                              lo_sig, hi_sig, r, pos)
                k = np.isfinite(r)
                out.append(Candidates(rows[k], pos[k], np.full(k.sum(), m), c.warp[idx][k], r[k]))
            return _concat(out)
        rows_o, pos_o, m_o, w_o, r_o = [], [], [], [], []
        for mc in np.unique(c.m):
            idx = np.where(c.m == mc)[0]
            m = mc_to_m[int(mc)]
            q = qmap[m]
            qz = (q - q.mean()) / q.std()
            rows = c.rows[idx]
            s0 = np.clip(c.pos[idx] * f - f, 0, self.T - m - S + 1)        # segment start
            seg = self.Xc[rows[:, None], s0[:, None] + np.arange(m + S - 1)].astype(np.float64)
            cs1 = np.zeros((len(idx), seg.shape[1] + 1)); np.cumsum(seg, axis=1, out=cs1[:, 1:])
            cs2 = np.zeros_like(cs1); np.cumsum(seg * seg, axis=1, out=cs2[:, 1:])
            num = np.empty((len(idx), S))
            for o in range(S):                                 # S small BLAS mat-vec products
                num[:, o] = seg[:, o:o + m] @ qz
            mu = (cs1[:, m:m + S] - cs1[:, :S]) / m
            sig = np.sqrt(np.maximum((cs2[:, m:m + S] - cs2[:, :S]) / m - mu * mu, 0.0))
            with np.errstate(all="ignore"):
                r = num / (m * sig)
            starts = s0[:, None] + np.arange(S)[None, :]
            lo = self.first[rows][:, None]
            hi = np.minimum(self.last[rows], max_end)[:, None] - m + 1
            ok = (starts >= lo) & (starts <= hi) & (sig >= lo_sig) & (sig <= hi_sig) & (sig > 1e-6)
            r[~ok] = -np.inf
            j = r.argmax(axis=1)
            ar = np.arange(len(idx))
            best = r[ar, j]
            k = np.isfinite(best)
            rows_o.append(rows[k]); pos_o.append(starts[ar, j][k])
            m_o.append(np.full(k.sum(), m)); w_o.append(c.warp[idx][k]); r_o.append(best[k])
        cat = lambda v, dt: np.concatenate(v).astype(dt) if v else np.array([], dtype=dt)
        return Candidates(cat(rows_o, np.int64), cat(pos_o, np.int64), cat(m_o, np.int64),
                          cat(w_o, float), cat(r_o, float))

    # ------------------------------------------------------------------
    def exact_corr(self, c: Candidates, queries: dict[int, np.ndarray]) -> np.ndarray:
        """Re-score candidates exactly (float64). queries: m -> query values."""
        r = np.empty(len(c.r))
        if HAS_NUMBA:
            big = np.iinfo(np.int64).max // 4
            for m in np.unique(c.m):
                idx = np.where(c.m == m)[0]
                q = queries[int(m)]
                qz = (q - q.mean()) / q.std()
                rr = np.empty(len(idx)); pos = np.empty(len(idx), np.int64)
                self._rescore(self.Xc, np.ascontiguousarray(c.rows[idx]), np.ascontiguousarray(c.pos[idx]),
                              1, int(m), qz, np.zeros(self.Xc.shape[0], np.int64),
                              np.full(self.Xc.shape[0], self.T - 1, np.int64), big, 0.0, np.inf, rr, pos)
                r[idx] = rr
            return r
        for m in np.unique(c.m):
            idx = np.where(c.m == m)[0]
            q = queries[int(m)]
            qz = (q - q.mean()) / q.std()
            W = self.Xc[c.rows[idx][:, None], c.pos[idx][:, None] + np.arange(m)[None, :]].astype(np.float64)
            W = W - W.mean(axis=1, keepdims=True)
            r[idx] = (W @ qz) / (m * W.std(axis=1))
        return r
