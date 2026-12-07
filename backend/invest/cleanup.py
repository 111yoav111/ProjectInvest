"""Keeps the app's own files small. The data folder holds the user's database (never trimmed here: portfolio, reports,
chats are the user's) plus caches of PUBLIC data that the app can always download again. Those caches are trimmed so
they never grow without end:

- cache/: answers kept for hours (the longest reuse is 7 days), the advisor's blocks, FINRA short-interest files.
  Anything not written for CACHE_DAYS goes; FINRA files older than FINRA_DAYS go (the tools read the last ~3 months);
  and the whole folder stays under CACHE_MAX_BYTES (oldest out first).
- stores/: the Patterns page's ad-hoc price stores (tools/patterns.py keeps at most a few days of them).
- .inbox/: the advisor's report drafts, saved into reports right away: drafts older than INBOX_DAYS go.
- invest.db: SQLite keeps the pages freed by deletes; when they are a big share of the file it is compacted (VACUUM).

`run()` runs at most once every RUN_EVERY seconds (a stamp file in the data folder), from the server's start (with
the drafts) and the tools' CLI (caches only), so the folder stays small with or without the server running.
"""
from __future__ import annotations

import datetime as dt
import logging
import os
import re
import sqlite3
import time
from pathlib import Path
from typing import Optional

from . import config

log = logging.getLogger("invest")

CACHE_DAYS = 14
FINRA_DAYS = 120
CACHE_MAX_BYTES = 300 * 1024 * 1024
INBOX_DAYS = 30
VACUUM_MIN_FREE = 32 * 1024 * 1024
RUN_EVERY = 12 * 3600
_FINRA = re.compile(r"finra_si_(\d{8})\.json$")


def _files(d: Path) -> list[tuple[Path, float, int]]:
    out = []
    if d.is_dir():
        for f in d.iterdir():
            try:
                st = f.stat()
            except OSError:
                continue
            if f.is_file():
                out.append((f, st.st_mtime, st.st_size))
    return out


def _rm(f: Path) -> int:
    try:
        n = f.stat().st_size
        f.unlink()
        return n
    except OSError:
        return 0


def trim_cache(d: Path, now: Optional[float] = None, max_bytes: int = CACHE_MAX_BYTES) -> tuple[int, int]:
    """(files removed, bytes freed) in a cache folder: old entries out, then the oldest until under `max_bytes`."""
    now = time.time() if now is None else now
    today = dt.date.fromtimestamp(now)
    removed = freed = 0
    keep = []
    for f, mt, size in _files(d):
        m = _FINRA.search(f.name)
        if m:
            try:
                old = (today - dt.datetime.strptime(m.group(1), "%Y%m%d").date()).days > FINRA_DAYS
            except ValueError:
                old = True
        else:
            old = now - mt > CACHE_DAYS * 86400
        if old:
            n = _rm(f)
            removed, freed = removed + 1, freed + n
        else:
            keep.append((f, mt, size))
    total = sum(s for _, _, s in keep)
    for f, _, size in sorted(keep, key=lambda x: x[1]):          # oldest first
        if total <= max_bytes:
            break
        n = _rm(f)
        total -= size
        removed, freed = removed + 1, freed + n
    return removed, freed


def trim_old(d: Path, days: float, now: Optional[float] = None) -> tuple[int, int]:
    now = time.time() if now is None else now
    removed = freed = 0
    for f, mt, _ in _files(d):
        if now - mt > days * 86400:
            n = _rm(f)
            removed, freed = removed + 1, freed + n
    return removed, freed


def compact_db(path: Path, min_free: int = VACUUM_MIN_FREE) -> int:
    """VACUUM when the free pages are over `min_free` bytes and a quarter of the file. Returns the bytes freed."""
    if not path.exists():
        return 0
    try:
        con = sqlite3.connect(path, timeout=2)
        try:
            page = con.execute("PRAGMA page_size").fetchone()[0]
            free = con.execute("PRAGMA freelist_count").fetchone()[0] * page
            if free < min_free or free < path.stat().st_size / 4:
                return 0
            before = path.stat().st_size
            con.execute("VACUUM")
            return max(0, before - path.stat().st_size)
        finally:
            con.close()
    except sqlite3.Error as e:              # busy or read-only: next time
        log.info("database compaction skipped: %s", e)
        return 0


def run(force: bool = False, now: Optional[float] = None, inbox: bool = False) -> dict:
    """Trim the caches (see the module text). Cheap; at most once every RUN_EVERY unless `force`."""
    now = time.time() if now is None else now
    root = config.data_dir()
    stamp = root / ".cleanup"
    try:
        if not force and stamp.exists() and 0 <= now - stamp.stat().st_mtime < RUN_EVERY:   # a clock set back: run
            return {"skipped": True}
        stamp.write_text("", encoding="utf-8")
        os.utime(stamp, (now, now))
    except OSError:
        return {"skipped": True}
    out = {"files": 0, "bytes": 0}
    parts = [trim_cache(root / "cache", now)] + ([trim_old(config.REPO_ROOT / ".inbox", INBOX_DAYS, now)] if inbox else [])
    for removed, freed in parts:
        out["files"] += removed
        out["bytes"] += freed
    out["bytes"] += compact_db(config.db_path())
    if out["bytes"]:
        log.info("tidied the data folder: %d files, %.1f MB", out["files"], out["bytes"] / 1e6)
    return out
