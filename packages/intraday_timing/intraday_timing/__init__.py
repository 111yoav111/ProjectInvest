"""intraday_timing: when during the trading day is a stock usually at its low?

    from intraday_timing import analyze
    res = analyze(open_, high, low, close, dates=dates, slot_starts=[570, 600, ...], close_min=960)
    res["headline"]   # {"start": "12:00", "end": "14:00", "share": 0.6, "chance": 0.31, "p": 0.004, ...}
    res["verdict"]    # {"level": "tendency" | "weak" | "none" | "insufficient", ...}
"""
from .core import analyze, describe, overnight, VERSION

__all__ = ["analyze", "describe", "overnight", "VERSION"]
