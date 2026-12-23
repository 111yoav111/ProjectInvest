"""SQLite storage (stdlib only). One file: DATA_DIR/invest.db.

The portfolio is stored as a transaction log. The three entry modes
(shares + cost, money amount, full trade log) all write transactions, so
there is one source of truth and the math is the same for every user.
"""
from __future__ import annotations

import json
import os
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Optional

SCHEMA = """
CREATE TABLE IF NOT EXISTS transactions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker     TEXT NOT NULL,
    side       TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
    shares     REAL NOT NULL CHECK (shares > 0),
    price      REAL NOT NULL CHECK (price >= 0),   -- per share, in the asset's currency
    fee        REAL NOT NULL DEFAULT 0,
    date       TEXT NOT NULL,                      -- YYYY-MM-DD
    cost_known INTEGER NOT NULL DEFAULT 1,         -- 0 = user did not give a buy price
    source     TEXT NOT NULL DEFAULT 'trade',      -- 'trade' | 'shares' | 'amount'
    note       TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_tx_ticker ON transactions(ticker);

CREATE TABLE IF NOT EXISTS cash (
    currency TEXT PRIMARY KEY,
    amount   REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
    ticker     TEXT PRIMARY KEY,
    name       TEXT,
    kind       TEXT,       -- stock | etf | crypto | fund | index | other
    currency   TEXT,
    exchange   TEXT,
    sector     TEXT,
    industry   TEXT,
    country    TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS watchlist (
    ticker   TEXT PRIMARY KEY,
    note     TEXT,
    added_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS price_alerts (
    ticker     TEXT PRIMARY KEY,
    below      REAL,
    above      REAL,
    below_hit  TEXT,
    above_hit  TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    title      TEXT NOT NULL,
    kind       TEXT NOT NULL DEFAULT 'analysis',   -- analysis | scan | daily | alert | chat
    tickers    TEXT,                               -- comma separated
    source     TEXT NOT NULL DEFAULT 'terminal',   -- terminal | web | schedule
    body       TEXT NOT NULL                       -- JSON report document
);

-- Pictures the advisor's `picture` tool drew from live data (pictures.py), shown inside chat answers.
CREATE TABLE IF NOT EXISTS pictures (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    run        TEXT,                               -- the chat run that drew it
    body       TEXT NOT NULL                       -- JSON picture
);

-- Advisor conversations: saved the moment the user sends, so a chat can be reopened and continued.
CREATE TABLE IF NOT EXISTS chats (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    mode       TEXT NOT NULL DEFAULT 'full',       -- full | quick (where it was started)
    status     TEXT NOT NULL DEFAULT 'idle',       -- idle | running
    session_id TEXT,                               -- Claude Code session, for --resume
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS chat_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id    TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role       TEXT NOT NULL,                      -- user | assistant | tool
    text       TEXT NOT NULL,
    report_id  INTEGER,
    author     TEXT,                               -- which AI wrote an answer: "Ollama · qwen3:14b"
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS chat_messages_chat ON chat_messages(chat_id, id);

-- Prices are never stored on this machine: they come from the data source every time.
-- (An earlier version kept last prices here; the table is removed.)
DROP TABLE IF EXISTS last_quotes;
"""


def _private(path: str) -> None:
    """The database holds the portfolio and saved API keys: on Linux/macOS only this user may read it.
    (SQLite gives its -wal/-shm files the database file's permissions.) Windows keeps the folder's own rules."""
    if os.name == "nt" or path == ":memory:" or path.startswith("file:"):
        return
    try:
        if not os.path.exists(path):
            os.close(os.open(path, os.O_CREAT | os.O_WRONLY, 0o600))
        os.chmod(path, 0o600)
        for side in (path + "-wal", path + "-shm"):
            if os.path.exists(side):
                os.chmod(side, 0o600)
    except OSError:            # a read-only or foreign-owned file: SQLite reports what matters
        pass


def hold(path: Path | str):
    """An open file that only one holder at a time can have, on every system; None when another one has it. The system
    lets go of it when its program ends, a crash included: unlike a flag in the database it is never left behind."""
    f = open(path, "a+b")
    try:
        if os.name == "nt":
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as e:
        if os.name == "nt" or isinstance(e, BlockingIOError):
            f.close()
            return None
        # a drive without file locks: nobody can be seen holding it
    return f


class DB:
    def __init__(self, path: Path | str):
        self.path = str(path)
        self._lock = threading.RLock()
        _private(self.path)
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA foreign_keys=ON")
        self._conn.executescript(SCHEMA)
        # columns added after a table's first version (CREATE TABLE IF NOT EXISTS leaves an older table as it was)
        if "author" not in {r[1] for r in self._conn.execute("PRAGMA table_info(chat_messages)")}:
            self._conn.execute("ALTER TABLE chat_messages ADD COLUMN author TEXT")
        self._conn.commit()

    def atomic(self) -> threading.RLock:
        """Held across a read and the write that follows it (read, change, write back), so two writers never lose
        each other's change. Re-entrant: tx(), all() and one() work inside it."""
        return self._lock

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            try:
                yield self._conn
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise

    def all(self, sql: str, args: tuple = ()) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(r) for r in self._conn.execute(sql, args).fetchall()]

    def one(self, sql: str, args: tuple = ()) -> Optional[dict[str, Any]]:
        with self._lock:
            r = self._conn.execute(sql, args).fetchone()
            return dict(r) if r else None

    @property
    def run_file(self) -> Path:
        """Held (hold) while a scheduled run goes, so another copy of the app starting up can tell."""
        return Path(self.path).with_name("scheduled-run.lock")

    # ---- settings (one JSON value per key) ----
    def get_json(self, key: str, default: Any = None) -> Any:
        r = self.one("SELECT value FROM settings WHERE key=?", (key,))
        return json.loads(r["value"]) if r else default

    def set_json(self, key: str, value: Any) -> None:
        with self.tx() as c:
            c.execute("INSERT INTO settings(key, value) VALUES(?, ?) "
                      "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, json.dumps(value)))

    def close(self) -> None:
        with self._lock:
            self._conn.close()
