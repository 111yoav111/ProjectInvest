"""PDF text for the readers, extracted on several CPU cores.

Reading a PDF is pure-Python CPU work: in threads it runs one at a time and stalls the rest of
the app. A small pool of worker processes reads several at once; if the pool cannot start
(restricted systems), the text is extracted in the calling thread instead.
"""
from __future__ import annotations

import io
import os
import threading
from concurrent.futures import ProcessPoolExecutor
from typing import Optional

_lock = threading.Lock()
_pool: Optional[ProcessPoolExecutor] = None
_broken = False
_inline = threading.Semaphore(2)


def _extract(raw: bytes) -> str:
    from pypdf import PdfReader
    return "\n".join(p.extract_text() or "" for p in PdfReader(io.BytesIO(raw)).pages)


def workers() -> int:
    return max(1, min(6, (os.cpu_count() or 2) - 1))


def extract(raw: bytes) -> str:
    """The text of a PDF. Raises what pypdf raises for a broken file."""
    global _pool, _broken
    if not _broken:
        try:
            with _lock:
                if _pool is None:
                    import multiprocessing as mp
                    _pool = ProcessPoolExecutor(workers(), mp_context=mp.get_context("spawn"))
                pool = _pool
            fut = pool.submit(_extract, raw)
        except Exception:                        # the pool could not start: read in this thread from now on
            _broken = True
        else:
            from concurrent.futures.process import BrokenProcessPool
            try:
                return fut.result(timeout=180)
            except BrokenProcessPool:
                _broken = True
            except TimeoutError:
                # A PDF that hangs the reader would hold a worker for good: stop the pool (a new one starts on
                # the next call) and report this file as unreadable.
                with _lock:
                    if _pool is pool:
                        _pool = None
                for proc in list(getattr(pool, "_processes", {}).values()):
                    try:
                        proc.kill()
                    except Exception:
                        pass
                pool.shutdown(wait=False, cancel_futures=True)
                raise TimeoutError("this PDF took too long to read")
    with _inline:
        return _extract(raw)
