"""Public data models. Everything here is plain dataclasses so the bigger
project can serialize results with `result.to_dict()` (JSON-safe)."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Optional, Sequence, Union

# Horizons are expressed in trading days. Friendly aliases are accepted.
HORIZON_ALIASES = {"1w": 5, "2w": 10, "1m": 21, "3m": 63, "6m": 126, "1y": 252, "2y": 504}

Universe = Union[str, Sequence[str]]  # "all" | "sector" | "industry" | "peers" | [tickers]


def parse_horizon(h: Union[int, str]) -> int:
    if isinstance(h, int):
        return h
    if h in HORIZON_ALIASES:
        return HORIZON_ALIASES[h]
    raise ValueError(f"Unknown horizon {h!r}; use an int (trading days) or one of {list(HORIZON_ALIASES)}")


@dataclass
class PatternQuery:
    ticker: str
    start: str                      # "2026-10-29"
    end: str                        # "2026-11-06"
    universe: Universe = "all"
    top_k: int = 10
    horizons: Sequence[Union[int, str]] = ("1m", "3m", "6m", "1y")
    # Time-warp factors: also search for the same shape unfolding faster/slower.
    warps: Sequence[float] = (0.8, 1.0, 1.25)
    # A match's volatility must be within [1/tol, tol] x the query's.
    # Stops a 1% wiggle from "matching" a 40% crash (z-normalization hides size).
    amplitude_tolerance: float = 2.0
    # Max matches allowed from the same calendar period. Without this, one
    # market-wide event (e.g. March 2020) floods the results with copies.
    max_per_event: int = 2
    min_correlation: float = 0.0
    # Only use matches that ended before the query started (no look-ahead).
    only_before_query: bool = True
    include_paths: bool = True
    # True = always scan every window at full daily resolution (slower, exact).
    # False = multi-resolution for long windows: same top matches in tests,
    # occasionally swapping in an equally good near-tie.
    exact: bool = False


@dataclass
class ForwardOutcome:
    horizon: int
    ret: Optional[float]            # simple return, e.g. 0.12 = +12%
    excess_vs_market: Optional[float]
    max_drawdown: Optional[float]
    max_runup: Optional[float]


@dataclass
class Match:
    ticker: str
    start: str
    end: str
    correlation: float              # Pearson r of shapes, 1.0 = identical
    warp: float                     # 1.0 = same speed as the query
    scale: str                      # "daily" | "weekly"
    event_id: int                   # matches sharing an id overlap in time
    forward: list[ForwardOutcome]
    window_path: Optional[list[float]] = None   # % move inside the match window
    forward_path: Optional[list[float]] = None  # % move after it (daily)
    sector: Optional[str] = None


@dataclass
class HorizonStats:
    horizon: int
    n_matches: int
    n_events: int                   # independent periods (the honest sample size)
    mean: Optional[float]
    median: Optional[float]
    p10: Optional[float]
    p90: Optional[float]
    hit_rate: Optional[float]       # share of matches that went up
    hit_rate_ci: Optional[tuple[float, float]]
    baseline_mean: Optional[float]  # what ANY window in this universe did
    baseline_median: Optional[float]
    baseline_hit_rate: Optional[float]
    edge_mean: Optional[float]      # mean - baseline_mean (raw returns)
    edge_ci: Optional[tuple[float, float]]   # widened for multiple horizons (Bonferroni)
    verdict: str                    # "insufficient_data" | "no_clear_edge" | "above_baseline" | "below_baseline"
    # Market-adjusted view (the verdict is based on this when market data exists):
    # returns minus the market's return over the same days, so a match set that
    # happens to sit in bull years does not look like a "signal".
    excess_mean: Optional[float] = None
    baseline_excess_mean: Optional[float] = None
    edge_excess: Optional[float] = None
    edge_excess_ci: Optional[tuple[float, float]] = None
    verdict_basis: str = "excess_vs_market"     # or "raw" when no market series is available
    # True when the baseline only uses random windows with the same length and
    # volatility band as the query (the same filter the matches passed).
    baseline_matched: bool = False
    baseline_n: Optional[int] = None


@dataclass
class SearchResult:
    query: dict
    scale: str
    window_bars: int
    matches: list[Match]
    stats: list[HorizonStats]
    cone: Optional[dict]            # quantile paths of what happened next
    warnings: list[str] = field(default_factory=list)
    timings_ms: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return asdict(self)
