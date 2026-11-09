"""Benchmark at realistic scale: python bench.py [n_tickers] [n_days] [threads]
Default 5000 tickers x 7800 trading days (~31 years), roughly every liquid US stock.

Reports wall time AND CPU time per query (CPU time is what other agents/jobs
on the same server lose), and checks the coarse-to-fine search against the
full-resolution search so the speed-up is shown not to cost accuracy."""
import sys
import time

import numpy as np

sys.path.insert(0, "tests")
from synthetic import make_store  # noqa: E402

from pattern_engine import PatternEngine, PatternQuery  # noqa: E402

N = int(sys.argv[1]) if len(sys.argv) > 1 else 5000
T = int(sys.argv[2]) if len(sys.argv) > 2 else 7800
TH = int(sys.argv[3]) if len(sys.argv) > 3 else None

st = make_store(n_tickers=N, n_days=T, seed=7)
t = time.perf_counter()
eng = PatternEngine(st, threads=TH, result_cache=0)
print(f"{N} tickers x {T} days | engine build {time.perf_counter()-t:.1f}s | threads={TH or 'all'}\n")


def run(q, full: bool):
    eng.use_coarse = not full
    w0, c0 = time.perf_counter(), time.process_time()
    r = eng.search(q)
    w, c = time.perf_counter() - w0, time.process_time() - c0
    eng.use_coarse = True
    return r, w * 1000, c * 1000


def same(a, b):
    return a.ticker == b.ticker and abs(np.datetime64(a.start) - np.datetime64(b.start)) <= np.timedelta64(7, "D")


rng = np.random.default_rng(1)
full = np.where(~np.isnan(st.log_close).any(axis=1))[0]
print(f"{'query':30s} {'full ms':>8s} {'cpu':>6s} | {'fast ms':>8s} {'cpu':>6s} | top10 found  r(top10) full/fast")
agg = []
for name, m, warps in [("7 days", 7, (1.0,)), ("6 weeks, 3 warps", 30, (0.8, 1.0, 1.25)), ("2 months, 3 warps", 42, (0.8, 1.0, 1.25)),
                       ("3 months, 3 warps", 63, (0.8, 1.0, 1.25)), ("6 months, 3 warps", 126, (0.8, 1.0, 1.25)),
                       ("1 year, 3 warps", 250, (0.8, 1.0, 1.25)), ("2 years (weekly)", 504, (0.8, 1.0, 1.25)),
                       ("3 months, 1 warp", 63, (1.0,))]:
    for rep in range(3):
        row = int(full[rng.integers(len(full))])
        end = int(rng.integers(T // 2, T))
        q = PatternQuery(ticker=str(st.tickers[row]), start=str(st.dates[end - m + 1]),
                         end=str(st.dates[end]), warps=warps, include_paths=False)
        run(q, False); run(q, True)                      # warm-up
        rf, wf, cf = run(q, True)
        rc, wc, cc = run(q, False)
        found = sum(any(same(a, b) for b in rc.matches) for a in rf.matches)
        rmf = np.mean([x.correlation for x in rf.matches]); rmc = np.mean([x.correlation for x in rc.matches])
        agg.append((wf, cf, wc, cc))
        print(f"{name if rep == 0 else '':30s} {wf:8.0f} {cf:6.0f} | {wc:8.0f} {cc:6.0f} | {found:>2d}/10  "
              f"{rmf:.4f}/{rmc:.4f}")
