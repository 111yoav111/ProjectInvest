# Rust kernel experiment (not used by the engine)

Head-to-head test of the scan hot path: Numba vs Rust (PyO3 + rayon + realfft).
5,000 tickers x 7,800 days, identical inputs, results checked equal.

| Case | Threads | Numba | Rust kernel | Rust fused (FFT + scan) |
|---|---|---|---|---|
| 7-day, daily | 1 | 574 ms | 594 ms | 535 ms |
| 3-month, daily | 1 | 350 ms | 318 ms | 296 ms |
| 6-month, 4x coarse | 1 | 75 ms | 72 ms | 72 ms |
| 1-year, 4x coarse | 1 | 67 ms | 63 ms | 64 ms |
| 7-day, daily | 2 | 351 ms | 346 ms | 310 ms |
| 3-month, daily | 2 | 195 ms | 215 ms | 157 ms |
| 6-month, 4x coarse | 2 | 49 ms | 41 ms | 40 ms |
| 1-year, 4x coarse | 2 | 44 ms | 44 ms | 38 ms |

Measured against the earlier Numba kernel; the current branch-free kernel is faster still.
Same kernel in Rust: no gain (same LLVM compiler as Numba).
Fully fused Rust path: about 5-20% faster on the scan stage only.

Rebuild: RUSTFLAGS="-C target-cpu=native" maturin build --release && pip install target/wheels/*.whl
Run:     python compare.py <threads>
