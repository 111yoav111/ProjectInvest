"""Paths and environment. All user data lives in DATA_DIR, which is git-ignored.

Override with INVEST_DATA_DIR (e.g. ~/.local/share/projectinvest).
"""
from __future__ import annotations

import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def data_dir() -> Path:
    p = Path(os.environ.get("INVEST_DATA_DIR") or REPO_ROOT / "data").expanduser()
    p.mkdir(parents=True, exist_ok=True)
    return p


def db_path() -> Path:
    return data_dir() / "invest.db"


def web_dist() -> Path:
    return REPO_ROOT / "web" / "dist"


def load_dotenv() -> None:
    """Minimal .env loader (KEY=VALUE lines). Never overrides real env vars."""
    f = REPO_ROOT / ".env"
    if not f.exists():
        return
    for line in f.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip("'\""))
