"""AI-agent tool: a ready tool definition + a compact, token-cheap result.

A full result (with chart paths) is ~30k tokens; an agent needs ~1-2k. Every
token an agent reads costs money and time, so agents get `summarize()`.

Works with any tool-calling LLM API:

    from pattern_engine.agent import TOOL, run_tool
    tools = [TOOL]                                    # Anthropic format
    tools = [{"type": "function", "function": {       # OpenAI format
        "name": TOOL["name"], "description": TOOL["description"],
        "parameters": TOOL["input_schema"]}}]
    ...
    result = run_tool(tool_call.arguments)            # dict -> send back to the model
"""
from __future__ import annotations

from typing import Any, Optional

from .models import SearchResult

TOOL: dict[str, Any] = {
    "name": "find_historical_patterns",
    "description": (
        "Find past periods (in this stock or others) whose price shape closely matches a chosen "
        "window of a stock, and report what happened after them compared with a random-window "
        "baseline. Use it to give historical context for a chart pattern. The 'verdict' per "
        "horizon says whether the matches did better or worse than random; 'no_clear_edge' means "
        "the pattern has no demonstrated predictive value and must not be presented as a forecast. "
        "Verdicts are market-adjusted and compared with random windows of similar volatility. "
        "Each match includes a period you can look up news for to explain what caused the move."),
    "input_schema": {
        "type": "object",
        "properties": {
            "ticker": {"type": "string", "description": "Stock symbol, e.g. NVDA"},
            "start": {"type": "string", "description": "Window start date, YYYY-MM-DD"},
            "end": {"type": "string", "description": "Window end date, YYYY-MM-DD"},
            "universe": {"type": "string", "enum": ["all", "sector", "industry", "peers"],
                         "description": "Which stocks to search. Default all."},
            "horizons": {"type": "array", "items": {"type": "string", "enum": ["1w", "2w", "1m", "3m", "6m", "1y", "2y"]},
                         "description": "How far after each match to measure. Default 1m,3m,6m,1y."},
            "top_k": {"type": "integer", "minimum": 1, "maximum": 20, "description": "Matches to list. Default 5."},
        },
        "required": ["ticker", "start", "end"],
    },
}


def _pct(x: Optional[float]) -> Optional[str]:
    return None if x is None else f"{x * 100:+.1f}%"


def summarize(res: SearchResult, max_matches: int = 10) -> dict:
    """Compact, model-friendly view of a SearchResult."""
    stats = []
    for s in res.stats:
        stats.append({
            "horizon_days": s.horizon, "verdict": s.verdict,
            "independent_periods": s.n_events, "matches": s.n_matches,
            "median_return": _pct(s.median), "range_p10_p90": [_pct(s.p10), _pct(s.p90)],
            "share_up": None if s.hit_rate is None else round(s.hit_rate, 2),
            "baseline_median": _pct(s.baseline_median),
            "baseline_share_up": None if s.baseline_hit_rate is None else round(s.baseline_hit_rate, 2),
            "edge_vs_baseline": _pct(s.edge_mean),
            # What the verdict is based on: return minus the market's return over
            # the same days, compared with random similar-volatility windows.
            "edge_vs_market": _pct(s.edge_excess),
            "edge_vs_market_95ci": None if s.edge_excess_ci is None else [_pct(s.edge_excess_ci[0]), _pct(s.edge_excess_ci[1])],
            "verdict_basis": s.verdict_basis,
        })
    matches = []
    for m in res.matches[:max_matches]:
        matches.append({
            "ticker": m.ticker, "period": [m.start, m.end], "similarity": m.correlation,
            "speed": m.warp, "sector": m.sector,
            "after": {str(f.horizon): _pct(f.ret) for f in m.forward},
            "news_lookup_window": [m.start, _end_of_outcome(m)],
        })
    verdicts = {s.verdict for s in res.stats}
    if verdicts <= {"no_clear_edge", "insufficient_data"}:
        note = ("Historical context only: the matches did not behave differently from random "
                "periods, so this pattern has no demonstrated predictive value.")
    else:
        note = ("Some horizons differ from the random baseline (see verdicts). This is a "
                "historical tendency, not a guarantee; check the confidence intervals.")
    return {"query": {k: res.query[k] for k in ("ticker", "start", "end", "universe")},
            "resolution": res.scale, "window_bars": res.window_bars,
            "interpretation": note, "warnings": res.warnings,
            "outcomes_by_horizon": stats, "top_matches": matches,
            "search_ms": res.timings_ms.get("total")}


def _end_of_outcome(m) -> str:
    """End date of the longest measured horizon, approximated in calendar days
    (good enough for a news search window)."""
    import numpy as np
    h = max((f.horizon for f in m.forward), default=21)
    return str(np.datetime64(m.end) + np.timedelta64(int(h * 1.45), "D"))


def run_tool(args: dict, service=None) -> dict:
    """Execute a tool call. Errors are returned (not raised) so the agent can recover."""
    from .service import get_service
    svc = service or get_service()
    args = dict(args or {})
    args.setdefault("top_k", 5)
    try:
        return svc.summary(**args)
    except (KeyError, ValueError) as e:
        return {"error": str(e).strip("'\"")}
