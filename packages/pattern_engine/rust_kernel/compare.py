"""Head-to-head: Numba vs Rust on the scan hot path. python compare.py <threads>"""
import os, sys
TH = int(sys.argv[1]); os.environ["RAYON_NUM_THREADS"] = str(TH); os.environ["NUMBA_NUM_THREADS"] = str(TH)
import time, numpy as np
sys.path[:0] = [os.path.dirname(os.path.dirname(os.path.abspath(__file__))), os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tests")]
from scipy import fft as sfft
from synthetic import make_store
from pattern_engine.index import ScaleIndex, _fused_scan
import pattern_kernel as rk

st = make_store(5000, 7800, seed=7)
full = ScaleIndex(st, "daily", workers=TH)
coarse = ScaleIndex.coarse(full, 4)
CH = 512

def run(ix, m, how):
    q = ix.Xc[11, ix.T - m - 300: ix.T - 300].astype(np.float64); qz = (q - q.mean()) / q.std()
    Qf = sfft.rfft(qz[::-1].astype(np.float32), n=ix.L).astype(np.complex64)
    P = ix.T - m - 400; b = max(1, m // 2); nb = -(-P // b); lo, hi = q.std() / 2, q.std() * 2
    outs = []
    for a in range(0, ix.Xc.shape[0], CH):
        Xc, Xf = ix.Xc[a:a+CH], ix.Xf[a:a+CH]; fi = ix.first[a:a+CH].astype(np.int64); la = ix.last[a:a+CH].astype(np.int64)
        if how == "numba":
            conv = sfft.irfft(Xf * Qf[None, :], n=ix.L, axis=1, workers=TH)
            best = np.empty((len(Xc), nb)); bpos = np.empty((len(Xc), nb), np.int64)
            _fused_scan(conv, Xc, fi, la, m, P, lo, hi, b, best, bpos)
        elif how == "rust_kernel":
            conv = sfft.irfft(Xf * Qf[None, :], n=ix.L, axis=1, workers=TH)
            best, bpos = rk.fused_scan(conv, Xc, fi, la, m, P, lo, hi, b)
        else:
            best, bpos = rk.scan_full(Xf, Qf, Xc, fi, la, ix.L, m, P, lo, hi, b)
        outs.append((best, bpos))
    return np.vstack([o[0] for o in outs]), np.vstack([o[1] for o in outs])

print(f"threads={TH}")
for label, ix, m in [("7-day, daily", full, 7), ("3-month, daily (exact mode)", full, 63),
                     ("6-month, 4x coarse", coarse, 32), ("1-year, 4x coarse", coarse, 63)]:
    ref = run(ix, m, "numba")
    row = [f"{label:28s}"]
    for how in ("numba", "rust_kernel", "rust_full"):
        out = run(ix, m, how)
        fin = np.isfinite(ref[0])
        assert (np.isfinite(out[0]) == fin).all()
        err = np.abs(out[0][fin] - ref[0][fin]).max()
        same_pos = (out[1][fin] == ref[1][fin]).mean()
        ts = []
        for _ in range(5):
            t = time.perf_counter(); run(ix, m, how); ts.append(time.perf_counter() - t)
        row.append(f"{how} {np.median(ts)*1000:6.0f} ms (max|dr| {err:.1e}, same pos {same_pos:.4f})")
    print(" | ".join(row))
