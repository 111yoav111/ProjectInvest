"""User settings: one JSON document, merged over defaults.

The investor profile starts EMPTY on purpose: the user must fill it in
themselves. The advisor reads it but never invents it.
"""
from __future__ import annotations

import copy
import re
from typing import Any

from .db import DB

DEFAULTS: dict[str, Any] = {
    "base_currency": "USD",
    "refresh_seconds": 60,
    "layout": {
        "main_chart": "holdings",          # holdings | sector | kind
        "show_sector_chart": True,
        "show_history": True,
        "show_table": True,
        "history_range": "1Y",
        "history_mode": "actual",          # actual | current
        "accent": "blue",                  # blue | emerald | violet
    },
    "profile": {
        "configured": False,
        "risk_tolerance": None,            # low | medium | high
        "horizon": None,                   # short (<1y) | medium (1-5y) | long (5y+)
        "styles": [],                      # long_term, buy_the_dip, growth, dividend, value, swing
        "avoid_sectors": [],
        "max_position_pct": None,
        "notes": "",
    },
    "scans": {
        "daily_report": {"enabled": False, "time": "08:30", "scope": "holdings"},
        "alerts": {"enabled": False, "move_pct": 5.0, "news": True},
        "default_universe": "sp500",       # sp500 | nasdaq100 | us_all | watchlist
    },
    "agent": {
        "allow_portfolio_edits": "on_request",   # never | on_request
        "web_chat": True,
    },
    # Insiders tab. Both are the user's own choice; nothing is filled in for them.
    "sources": {
        "senate_terms_accepted": False,    # the Senate disclosure site's terms (no commercial use, credit rating or fundraising)
        "sec_contact_name": "",            # the SEC requires a name and contact email on automated requests
        "sec_contact_email": "",
    },
}


def _merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def get_settings(db: DB) -> dict:
    return _merge(DEFAULTS, db.get_json("settings", {}))


def update_settings(db: DB, patch: dict) -> dict:
    cur = _merge(db.get_json("settings", {}), patch)
    unknown = set(patch) - set(DEFAULTS)
    if unknown:
        raise ValueError(f"Unknown settings: {sorted(unknown)}")
    merged = _merge(DEFAULTS, cur)
    if not isinstance(merged["refresh_seconds"], (int, float)) or merged["refresh_seconds"] < 15:
        raise ValueError("refresh_seconds must be >= 15 (free data sources rate-limit)")
    email = str(merged["sources"].get("sec_contact_email") or "").strip()
    if email and not re.match(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$", email):
        raise ValueError("SEC contact email does not look like an email address")
    if "base_currency" in cur:
        cur["base_currency"] = merged["base_currency"] = str(merged["base_currency"]).upper()
    db.set_json("settings", cur)
    return merged
