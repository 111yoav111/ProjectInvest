# pattern_engine

Find past periods, for any stock, whose price shape matches a window you pick.
Then see what happened next, compared against what happened after *any* random
window, so users and AI agents can tell a real signal from a coincidence.

Built as a drop-in module for a bigger app. There are three ways to plug it in:
a **Python call**, an **HTTP endpoint** or an **AI-agent tool**.

---

## 1. Add it to your project

```bash
pip install ./pattern_engine            # core: numpy, scipy, pandas, numba
pip install "./pattern_engine[api]"     # + FastAPI endpoints
pip install "./pattern_engine[data]"    # + yfinance downloader (free data, for prototyping)
```

### Get data (once, then nightly)
```bash
pattern-engine build --tickers sp500.txt --meta sp500_meta.csv --out data/us_stocks
```
`sp500.txt` has one symbol per line. `sp500_meta.csv` has columns `ticker,sector,industry`
and is optional: it enables `universe="sector"` / `"industry"`.

**Using your own data vendor** instead of yfinance takes one line:
```python
store = PriceStore.from_close_frame(adjusted_close_df, meta=meta, benchmark="SPY")
```
Here `adjusted_close_df` has dates as rows, tickers as columns, and *adjusted* closes as values.

### Option A: Python (same process)
```python
from pattern_engine import get_service

svc = get_service(data_path="data/us_stocks")   # or env var PATTERN_ENGINE_DATA
svc.start()                                       # at app startup (~2-4 s), optional

svc.search(ticker="NVDA", start="2026-09-01", end="2026-11-06")    # full result, for UIs/charts
svc.summary(ticker="NVDA", start="2026-09-01", end="2026-11-06")   # compact, for agents
svc.reload()                                      # after the nightly data refresh, zero downtime
```
The service is thread-safe and loads lazily. Every input and output is a plain dict.

### Option B: HTTP (inside your FastAPI app, or standalone)
```python
from pattern_engine.api import create_router
app.include_router(create_router(svc), prefix="/patterns")
app.add_event_handler("startup", svc.start)
```
```bash
pattern-engine serve --data data/us_stocks --port 8000      # standalone
```
| Endpoint | Use |
|---|---|
| `POST /patterns/search` | Full result with chart paths (for the UI) |
| `POST /patterns/summary` | Compact result (for agents) |
| `POST /patterns/reload` | Swap in fresh data without downtime |
| `GET /patterns/health` | Tickers, date range, build time |

### Option C: AI-agent tool
```python
from pattern_engine import TOOL, run_tool

tools = [TOOL]                                         # Anthropic tool format
# OpenAI: {"type": "function", "function": {"name": TOOL["name"],
#          "description": TOOL["description"], "parameters": TOOL["input_schema"]}}

result = run_tool(tool_call_arguments)                 # -> dict, send back to the model
```
- **Compact results.** The agent gets **~700 tokens instead of ~30,000** (43× fewer),
  because every token an agent reads costs money and time.
- **The tool description tells the model how to read the verdicts**, including
  never presenting `no_clear_edge` as a forecast.
- **Errors are returned, not raised,** so the agent can correct itself.
- **Each match includes `news_lookup_window`.** That's the period your news/AI
  module should search to explain *why* the stock moved.
- **The agent never does the math.** It calls the tool, and the engine computes.

### What a result contains
- `matches[]`: ticker, start/end, correlation (exact), speed variant (`warp`),
  sector, and per-horizon `ret / excess_vs_market / max_drawdown / max_runup`.
  The full result also has `window_path` and `forward_path` for chart overlays.
- `stats[]` per horizon: `n_events` (independent periods, the honest sample size),
  median and spread, `hit_rate` with CI, baseline numbers, `edge_mean` with CI,
  and a plain **`verdict`**: `insufficient_data` / `no_clear_edge` / `above_baseline` / `below_baseline`.
- `cone`: p10/p25/p50/p75/p90 paths of what happened next (a fan chart).
- `warnings[]`: show these to the user.

---

## 2. Speed

Measured on a weak **2-core / 8 GB** machine, searching **5,000 tickers × 31 years**
of daily data (~39M windows per query length), with **1 thread per search** (the
server setting). CPU time is what your agents lose while a search runs.

| Query | CPU per search | First version |
|---|---|---|
| 7 days | 0.28 s | 0.56 s |
| 6 weeks, 3 speed variants | 0.78 s | — |
| 2 months, 3 speed variants | 0.41 s | 1.20 s |
| 3 months, 3 speed variants | 0.21 s | 1.16 s |
| 6 months, 3 speed variants | 0.20 s | 0.63 s |
| 1 year, 3 speed variants | 0.14 s | 0.80 s |
| 2 years (weekly bars) | 0.18 s | 0.27 s |
| 3 months, exact speed only | 0.08 s | 0.33 s |
| Same question again | ~0 (cache) | — |

**Throughput:** concurrent searches run in parallel. 2 cores give ~6 searches/sec of
mixed 3-month to 1-year queries. Throughput scales with cores.

**Memory:**
- ~2.1 GB for 5,000 tickers × 31 years, with startup ~4 s.
- ~0.9 GB with `low_memory=True`, which is ~15–25% slower.
- S&P 500 only: ~0.2 GB.

### Optimization audit: what was measured, kept or rejected

| Technique | Result |
|---|---|
| FFT similarity search (MASS), FFTs cached at startup | Kept: the core speedup |
| Compiled scan kernel (Numba) instead of numpy passes | Kept: 4–5× |
| Branch-free, SIMD-friendly kernel with precomputed prefix sums | Kept: 1.2–2× over the first kernel; now near the memory-bandwidth limit |
| Multi-resolution search (8× → 4× → 2× averaged bars, then exact daily check) | Kept: 3–6× for windows ≥ 40 days |
| Compiled exact re-check of candidates | Kept: re-check 112 → 60 ms |
| Vectorized outcomes, stats and fan chart | Kept: 32 → 4 ms per search |
| Result + baseline caching | Kept: repeats are free |
| Reused buffers instead of fresh 16 MB allocations | Kept |
| Max-only kernel + positions just for winning blocks | **Rejected:** 0.7× (slower) |
| float32 temporary buffer in the kernel | **Rejected:** 0.8× (slower) |
| Direct dot product instead of FFT for short windows | **Rejected:** ≤1.3× on the dot step only, not worth a second code path |
| Smaller chunks for CPU-cache reuse | No gain on this machine; still configurable (`chunk_rows`) |
| Rewrite in Rust (same kernel / fully fused FFT + scan) | **Rejected:** 0.95–1.2× (measured, then removed) |

**Accuracy of the fast path:** compared against the exact full-resolution scan on
random queries, it found the same top-10 matches in almost all cases. The rare swap
is an equally good near-tie (≤ 0.001 correlation difference). Windows under ~40
days always use the exact scan, because averaging lost real matches there in testing.
`exact=True` forces the exact scan for any query.

---

## 3. Why the results can be trusted

| Problem | What the engine does |
|---|---|
| Look-ahead bias | A match must **end before your window starts**, and its outcomes may only use days **up to your window's last day**. A match's 1-year outcome that would need later data counts as unknown. *(v1.1: before this, about 10% of 1-year outcomes in backtests used data from after the query.)* |
| Shape-only matching hides size (a 1% wiggle "matches" a 40% crash) | **Amplitude filter**: volatility within 2× of the query's. |
| One market crash floods the results | **At most 2 matches per calendar period.** Stats count **independent events**. |
| "6 of 10 went up" means nothing alone | Every horizon is compared with a **random-window baseline** from the same universe and history. *(v1.1)* The baseline windows must pass the **same filter as the matches**: same length and volatility band. Calm stocks drift up more reliably than wild ones, so an unfiltered baseline flatters or punishes matches for their risk level, not their shape. |
| Matches cluster in certain years (a bull run makes every pattern "work") | *(v1.1)* The **verdict is market-adjusted**: each outcome minus the market's move over the same days, compared with the baseline's market-adjusted outcome. Raw numbers are still reported. |
| The market index "matches" everything | *(v1.1)* The benchmark (e.g. SPY) is excluded from matches unless you list it explicitly. |
| Overconfident numbers | Wilson CI on hit rate (n = independent events). **Two-way cluster-robust t interval** for the edge: matches from the same period, and matches whose outcomes overlap in calendar time, count as dependent (false-edge rate on random data: 10.8% -> 4.8% of queries). |
| Testing 4 horizons multiplies false alarms | **Bonferroni correction.** Measured on random data: false "edge" in **5%** of queries (was 11% before the fix). |
| Short windows match anything | Warning under 20 bars. Speed variants are disabled there. |
| Does it predict at all? | `pattern-engine check --data ...` runs a walk-forward test on *your* data. *(v1.1)* It also reports `claim_rate` (how often it says "above/below") and whether those claims beat or trailed the market afterwards. |

### Measured on real data (v1.0 → v1.1)

1,000 random past 3-month windows from the S&P 500 (503 tickers, 1995–2026); each was searched
using only data before it, then checked against what really happened.

| Horizon | Claims "above/below baseline" | Claims right (vs market) | "Below" calls, realized vs market |
|---|---|---|---|
| 3 months, v1.0 | 6.8% | 48% | **+0.9%** (wrong direction) |
| 3 months, v1.1 | **4.3%** | 53% | −1.3% |
| 1 year, v1.0 | 12.2% | 55% | −0.3% (no signal) |
| 1 year, v1.1 | **5.4%** | 41% | n/a: claims at chance level |

The design target is ≤5% false claims. v1.0 claimed edges at twice that rate on 1-year
horizons, mostly because of the unmatched baseline and market regimes. v1.1 is back at
the design rate. The honest headline: **on S&P 500 prices, the shape of the last 3 months
carries no reliable predictive signal** (rank correlation ≈ 0; direction accuracy equals
"always guess up"). The engine now says so as often as it should, and that's what the
verdict field is for. Use matches as historical context and as a guide to what to research.

The test suite (23 tests) checks these things:
- a planted pattern is found exactly;
- the fast scan equals brute force;
- the fast path equals the exact path;
- there's no look-ahead, in match windows *and* in their outcomes;
- **on random-walk data the engine reports no edge;**
- market-driven gains don't count as an edge, and the baseline matches the query's volatility;
- the benchmark never appears as a match.

It also covers the service, agent tool, HTTP API, CLI, concurrent use and hot reload,
on both the Numba and pure-numpy code paths.

**Concurrency bug found and fixed in the audit:** Numba's fallback threading layer
(common on macOS and slim Docker images) crashes the whole process when two
requests run at once. The engine now uses GIL-free single-thread kernels for
servers and a lock around multi-threaded ones.

---

## 4. Settings that matter

| Setting | Default | When to change |
|---|---|---|
| `threads` | `1` (service) | Use `None` (all cores) for a single-user script |
| `low_memory` | `False` | `True` if RAM is tight |
| `coarse_levels` | `((2,32),(4,48),(8,160))` | `()` to always scan exactly |
| `stats_sample` | `50` | More matches feed stats; more = steadier stats, slightly slower |
| `PatternQuery.universe` | `"all"` | `"sector"`, `"industry"`, `"peers"` or a ticker list |
| `PatternQuery.amplitude_tolerance` | `2.0` | Lower = stricter on move size |
| `PatternQuery.exact` | `False` | `True` for guaranteed full-resolution search |

Environment variables: `PATTERN_ENGINE_DATA`, `PATTERN_ENGINE_THREADS`.

## 5. Known limits
- **Survivorship bias with free data.** yfinance lacks delisted companies, so
  history looks rosier than it was. Use a vendor with delisted stocks (Norgate,
  Sharadar, EODHD) in production.
- Matching uses close prices only; volume and fundamentals are not in the shape.
- Not financial advice. The `verdict` field exists so the UI never has to oversell.

## 6. Development
```bash
pip install "./pattern_engine[all]"
pytest                                    # 23 tests
PATTERN_ENGINE_NO_NUMBA=1 pytest          # pure-numpy fallback path
python bench.py 5000 7800 1               # speed + CPU + fast-vs-exact accuracy
```
