"""PatternService: the integration point for the bigger project.

One process-wide service that:
  - loads the engine lazily on first use (or eagerly with .start())
  - is safe to call from many threads at once (web server, agent workers)
  - hot-reloads new data without downtime: the new engine is built in the
    background and swapped in atomically; in-flight searches finish on the old one
  - accepts plain dicts/kwargs, returns plain dicts (no imports of our models needed)

    from pattern_engine import get_service
    svc = get_service()                       # reads PATTERN_ENGINE_DATA / _THREADS env vars
    svc.search(ticker="NVDA", start="2026-09-01", end="2026-11-06")      # full result dict
    svc.summary(ticker="NVDA", start="2026-09-01", end="2026-11-06")     # compact, for AI agents
"""
from __future__ import annotations

import logging
import os
import threading
import time
from dataclasses import fields
from typing import Any, Optional

from .engine import PatternEngine
from .models import PatternQuery
from .store import PriceStore

log = logging.getLogger("pattern_engine")

_QUERY_FIELDS = {f.name for f in fields(PatternQuery)}


class PatternService:
    def __init__(self, data_path: Optional[str] = None, threads: Optional[int] = 1, **engine_kw):
        """data_path: PriceStore path (without extension). threads=1 is the
        right default for servers: concurrent searches each use one core."""
        self.data_path = data_path or os.environ.get("PATTERN_ENGINE_DATA")
        env_threads = os.environ.get("PATTERN_ENGINE_THREADS")
        self.engine_kw = {"threads": int(env_threads) if env_threads else threads, **engine_kw}
        self._engine: Optional[PatternEngine] = None
        self._lock = threading.Lock()
        self.loaded_at: Optional[float] = None

    # ------------------------------------------------------------------
    @property
    def engine(self) -> PatternEngine:
        eng = self._engine
        if eng is None:
            with self._lock:
                if self._engine is None:
                    self._engine = self._build(self.data_path)
                eng = self._engine
        return eng

    def start(self) -> "PatternService":
        """Load now (call at app startup so the first user doesn't wait)."""
        _ = self.engine
        return self

    def _build(self, path: Optional[str], store: Optional[PriceStore] = None) -> PatternEngine:
        if store is None:
            if not path:
                raise RuntimeError("No data: set PATTERN_ENGINE_DATA or pass data_path / a PriceStore")
            store = PriceStore.load(path)
        t = time.perf_counter()
        eng = PatternEngine(store, **self.engine_kw)
        self.loaded_at = time.time()
        log.info("pattern engine ready: %d tickers, %s..%s, built in %.1fs",
                 store.n, store.dates[0], store.dates[-1], time.perf_counter() - t)
        return eng

    def reload(self, data_path: Optional[str] = None, store: Optional[PriceStore] = None) -> None:
        """Rebuild from fresh data (e.g. nightly) and swap atomically. Searches
        keep being served by the old engine while the new one builds."""
        new = self._build(data_path or self.data_path, store)
        with self._lock:
            self._engine = new
            if data_path:
                self.data_path = data_path

    def use_store(self, store: PriceStore) -> "PatternService":
        """Use an in-memory PriceStore (e.g. built from your own data vendor)."""
        self.reload(store=store)
        return self

    # ------------------------------------------------------------------
    @staticmethod
    def _query(kwargs: dict) -> PatternQuery:
        unknown = set(kwargs) - _QUERY_FIELDS
        if unknown:
            raise ValueError(f"Unknown parameter(s): {sorted(unknown)}. Allowed: {sorted(_QUERY_FIELDS)}")
        return PatternQuery(**kwargs)

    def search(self, **kwargs) -> dict:
        """Full result as a JSON-safe dict (for UIs: includes paths for charts)."""
        return self.engine.search(self._query(kwargs)).to_dict()

    def summary(self, **kwargs) -> dict:
        """Compact result for AI agents (~1-2k tokens instead of ~30k)."""
        from .agent import summarize
        kwargs.setdefault("include_paths", False)
        return summarize(self.engine.search(self._query(kwargs)))

    def info(self) -> dict[str, Any]:
        e = self.engine
        return {"tickers": e.daily.n, "from": str(e.daily.dates[0]), "to": str(e.daily.dates[-1]),
                "build_seconds": round(e.build_seconds, 1), "threads": e.threads,
                "loaded_at": self.loaded_at}


_default: Optional[PatternService] = None
_default_lock = threading.Lock()


def get_service(**kw) -> PatternService:
    """Process-wide singleton. kwargs only apply on the first call."""
    global _default
    if _default is None:
        with _default_lock:
            if _default is None:
                _default = PatternService(**kw)
    return _default
