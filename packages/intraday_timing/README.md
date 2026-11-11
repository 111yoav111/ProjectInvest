# intraday_timing

**When during the trading day is a stock usually at its low?**

```python
from intraday_timing import analyze, describe

res = analyze(open_, high, low, close,            # arrays (days, bars): full trading days, oldest first
              dates=dates, slot_starts=[570, 600, ...], close_min=960)   # minutes after local midnight
res["most_common"]   # the two-hour window that most often held the day's low: share, chance, ...
res["headline"]      # the window that beats chance the most, with a search-corrected p-value
res["verdict"]       # {"level": "tendency" | "weak" | "none" | "insufficient", ...}
print("\n".join(describe(res, "NVDA")))
```

Pure numpy, no I/O, deterministic for a given seed. Two years of hourly bars take about one second.

## Why not just count?

Counting where the low fell says "the low is in the first hour on 50% of days" for almost every
stock. That is true and useless: prices move most right after the open, so the day's **high** is
there about as often. A count alone would send every user to buy at 9:30.

The package answers the question people actually mean ("is there a time when it tends to be
*cheap*?") with three guards:

1. **A chance baseline that keeps the volatility clock.** Each real day is replayed with the same
   bar sizes at the same times, but every bar's direction is random (2,000 replays). This keeps
   "big moves happen at the open" and removes any habit of moving *down* at a certain time. A
   window only stands out if lows land there more often than this baseline.
2. **Correction for the search.** Every window of 1 to 3 hours is tried, so the best one looks good
   by luck. Its p-value is measured against the best window of each replay (max-statistic).
3. **Unseen days.** The window is chosen on the older 60% of days and tested on the newest 40%.

| Level | Meaning |
|---|---|
| `tendency` | p < 0.05 after the search correction, at least 5 points of days above chance, and confirmed on the unseen days |
| `weak` | some evidence, not enough to act on |
| `none` | what chance produces |
| `insufficient` | fewer than 20 full trading days |

Measured on pattern-free synthetic markets (random walks with a busy open): the corrected p-value
is below 0.05 in about 4.5% of them, and about 2.5% end up labelled `tendency`. With a planted dip
on 45% of days and 60 days of data, 93% are labelled `tendency`. (`tests/test_core.py`.)

The same checks apply to the entry price ("buying at 15:00 was 0.2% cheaper than the day's
average"): `res["entry"]` with its own corrected p-value and hold-out.

## Close or next morning? (`overnight`)

```python
from intraday_timing import overnight
res = overnight(daily_open, daily_close, dates)      # years of daily bars
```

Compares the move from each close to the next open with the move from open to close. Many
stocks earn most of their return overnight, so "buy near the close rather than at the next
open" is sometimes a real, measurable habit even when no hour of the day is cheaper. One
question asked once (no search): `tendency` needs p < 0.01, at least 0.03% a night, and the
newest 40% of nights agreeing. On 40 large US stocks over five years, 2 were `tendency` and
4 `weak`; on pattern-free synthetic prices fewer than 1.5% are.

**Tried and left out**, because they did not beat chance on 40 stocks over two years: the low's
time split by weekday, and split by whether the stock opened above or below the previous close.
Their "tendency" rates (2.5 to 3.5%) matched the false-alarm rate, so showing them would only
manufacture patterns.

## What it cannot do

It describes the past. A tendency that was real for two years can stop. It does not know about
news, earnings days or holidays, and a saving of 0.1% is smaller than many bid/ask spreads.
The apps say so next to every result.

## Phone port

`web/src/local/timing.ts` is a line-by-line TypeScript port, so the phone app computes the same
result on the device. `tests/fixture.json` pins both implementations: after changing the
algorithm, run `python tests/make_fixture.py` from `tests/` and update the port until
`npm test` passes.

## Tests

```bash
pip install -e ".[dev]" && pytest -q
```
