"""A source that is read in the background and shown as it arrives.

Readers call `add()` after each report, so the pages can show the first rows within
seconds instead of waiting for the whole year. A refresh keeps the old rows on screen
and swaps in the new set when it is complete. Everything stays in memory.
"""
from __future__ import annotations

import threading
import time
from typing import Any, Callable, Optional


class Feed:
    def __init__(self, name: str) -> None:
        self.name = name
        self.lock = threading.Lock()
        self.rows: list[dict] = []
        self.info: dict[str, Any] = {}          # scanned / failed / filings ... set by the reader
        self.done = self.total = 0
        self.state = "idle"                     # idle | loading | ready | error | off
        self.error: Optional[str] = None
        self.loaded_at = 0.0
        self._pending: Optional[list[dict]] = None
        self._thread: Optional[threading.Thread] = None
        self.version = 0                        # bumps whenever the rows shown change (callers cache on it)

    # ---- used by readers
    def expect(self, total: int) -> None:
        with self.lock:
            self.total = total

    def add(self, rows: list[dict], step: int = 1) -> None:
        with self.lock:
            (self._pending if self._pending is not None else self.rows).extend(rows)
            self.done += step
            if self._pending is None and rows:
                self.version += 1

    def note(self, **info: Any) -> None:
        with self.lock:
            self.info.update(info)

    # ---- used by the service
    def start(self, reader: Callable[["Feed"], None]) -> None:
        """Run `reader(feed)` in the background unless it is running already."""
        with self.lock:
            if self._thread is not None:
                return
            refresh = bool(self.rows)
            self._pending = [] if refresh else None      # refresh: keep showing the old rows meanwhile
            if not refresh:
                self.rows = []
                self.version += 1
            self.done = self.total = 0
            self.state, self.error = "loading", None
            self._thread = threading.Thread(target=self._run, args=(reader,), daemon=True)
            self._thread.start()

    def _run(self, reader: Callable[["Feed"], None]) -> None:
        try:
            reader(self)
            with self.lock:
                if self._pending is not None:
                    self.rows = self._pending
                self.state, self.loaded_at = "ready", time.time()
                self.version += 1
        except Exception as e:
            with self.lock:
                self.state = "error" if not self.rows else "ready"
                self.error = f"{type(e).__name__}: {str(e)[:200]}" if not str(e).startswith(self.name) else str(e)[:240]
                self.loaded_at = time.time()
        finally:
            with self.lock:
                self._pending, self._thread = None, None

    def off(self, why: Optional[str] = None) -> None:
        with self.lock:
            if self._thread is None:
                self.rows, self.state, self.error, self.info = [], "off", why, {}
                self.version += 1

    def wait(self) -> None:
        t = self._thread
        if t is not None:
            t.join()

    def key(self) -> tuple:
        """Changes whenever the rows shown change (also when a test or reader swaps the list itself)."""
        with self.lock:
            return (self.version, id(self.rows), len(self.rows))

    def snapshot(self) -> tuple[list[dict], dict]:
        with self.lock:
            return list(self.rows), dict(self.info)

    def status(self) -> dict:
        with self.lock:
            return {"source": self.name, "state": self.state, "done": self.done, "total": self.total, "error": self.error,
                    "rows": len(self.rows), "loaded_at": self.loaded_at or None}

    def age(self) -> float:
        with self.lock:
            return time.time() - self.loaded_at if self.loaded_at else float("inf")

    def busy(self) -> bool:
        with self.lock:
            return self._thread is not None
