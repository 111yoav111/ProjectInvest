"""Historical pattern search: find past periods (any ticker) whose price shape
matches a chosen window, then show what happened next vs. a random baseline.

Quick start:
    from pattern_engine import get_service
    svc = get_service(data_path="data/us_stocks")
    svc.summary(ticker="NVDA", start="2026-09-01", end="2026-11-06")
"""
from .agent import TOOL, run_tool, summarize
from .engine import PatternEngine
from .models import ForwardOutcome, HorizonStats, Match, PatternQuery, SearchResult
from .service import PatternService, get_service
from .store import PriceStore, load_from_yfinance

__version__ = "1.1.0"

__all__ = ["get_service", "PatternService", "PatternEngine", "PatternQuery", "PriceStore",
           "SearchResult", "Match", "HorizonStats", "ForwardOutcome", "load_from_yfinance",
           "TOOL", "run_tool", "summarize", "__version__"]
