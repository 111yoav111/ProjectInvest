"""User settings: one JSON document, merged over defaults.

The investor profile starts EMPTY on purpose: the user must fill it in
themselves. The advisor reads it but never invents it.
"""
from __future__ import annotations

import copy
import math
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
        "preopen": {"enabled": False, "time": "08:45"},   # New York time, weekdays: what changed overnight (no AI)
        "default_universe": "sp500",       # sp500 | nasdaq100 | us_all | watchlist
    },
    "agent": {
        "allow_portfolio_edits": "on_request",   # never | on_request
        "web_chat": True,
        # the advisor's AI (agents.py): claude (Claude Code, default) | codex (ChatGPT) | gemini | ollama |
        # openai_api | gemini_api | anthropic_api; models and keys per provider (keys stay in the data folder)
        "provider": "claude",
        "models": {},
        "mode_models": {},                 # {provider: {quick, chart, map, full}}; empty = the defaults in agents.MODE_MODELS
        "keys": {},
        "ollama_url": "",                  # Ollama's address; "" = OLLAMA_HOST or this PC (127.0.0.1:11434). Another PC: http://host:11434
        "ollama_ctx": 16384,               # Ollama's working memory in tokens (its own default, a few thousand, cuts off the
                                           # advisor's instructions and long tool results); more needs more graphics memory
        "ollama_think": False,             # let an Ollama model think before answering (slower); off = like `ollama run --think=false`
        "setup_skipped": False,            # "don't ask again" in start.py's AI setup
    },
    # Insiders tab. Both are the user's own choice; nothing is filled in for them.
    "sources": {
        "senate_terms_accepted": False,    # the Senate disclosure site's terms (no commercial use, credit rating or fundraising)
        "sec_contact_name": "",            # the SEC requires a name and contact email on automated requests
        "sec_contact_email": "",
        # optional night-session prices (alpaca.py): the user's own free Alpaca key; empty = off, the app works without it
        "alpaca_key_id": "",
        "alpaca_secret": "",
    },
}


OLLAMA_CTX = (8192, 16384, 32768, 65536)       # Ollama context sizes offered in Settings

def _merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


_CLAUDE_NAME = re.compile(r"(?:claude-)?(opus|sonnet|haiku|fable|mythos)-?(\d)(?:[.-](\d))?")


def model_name(pid: str, name: str) -> str:
    """A model name as people write it ("Opus 5.6", "GPT 5 mini") -> as the provider takes it (claude-opus-5-6, gpt-5-mini).
    Ollama's names are the user's own: kept as typed."""
    n = name.strip()
    if pid == "ollama" or not n:
        return n
    n = re.sub(r"[\s_]+", "-", n.lower())
    m = _CLAUDE_NAME.fullmatch(n) if pid in ("claude", "anthropic_api") else None
    return "-".join(["claude", *(g for g in m.groups() if g)]) if m else n


def _clean_models(agent: dict) -> None:
    """Model names in a settings change, written the way their provider takes them."""
    for pid, v in (agent.get("mode_models") or {}).items() if isinstance(agent.get("mode_models"), dict) else ():
        if isinstance(v, dict):
            v.update({m: model_name(pid, x) for m, x in v.items() if isinstance(x, str)})
    if isinstance(agent.get("models"), dict):
        agent["models"].update({pid: model_name(pid, x) for pid, x in agent["models"].items() if isinstance(x, str)})


MASK = "••••"


def public_settings(s: dict) -> dict:
    """Settings as the web page and the advisor see them: saved API keys only as "••••" + their last 4 characters."""
    out = copy.deepcopy(s)
    keys = (out.get("agent") or {}).get("keys") or {}
    for k, v in list(keys.items()):
        keys[k] = (MASK + str(v)[-4:]) if v else ""
    src = out.get("sources") or {}
    if src.get("alpaca_secret"):
        src["alpaca_secret"] = MASK + str(src["alpaca_secret"])[-4:]
    return out


def get_settings(db: DB) -> dict:
    return _merge(DEFAULTS, db.get_json("settings", {}))


def _finite(v, path="settings") -> None:
    """No NaN or Infinity anywhere (JSON readers accept them; a saved one would break every later read)."""
    if isinstance(v, float) and not math.isfinite(v):
        raise ValueError(f"{path} must be a finite number")
    if isinstance(v, dict):
        for k, x in v.items():
            _finite(x, f"{path}.{k}")
    elif isinstance(v, list):
        for x in v:
            _finite(x, path)


def update_settings(db: DB, patch: dict) -> dict:
    _finite(patch)
    patch = copy.deepcopy(patch or {})
    if isinstance(patch.get("agent"), dict):
        _clean_models(patch["agent"])
    # a key shown masked and sent back unchanged keeps the saved one
    keys = ((patch or {}).get("agent") or {}).get("keys")
    if isinstance(keys, dict):
        for k in [k for k, v in keys.items() if isinstance(v, str) and v.startswith(MASK)]:
            keys.pop(k)
    src = (patch or {}).get("sources")
    if isinstance(src, dict) and isinstance(src.get("alpaca_secret"), str) and src["alpaca_secret"].startswith(MASK):
        src.pop("alpaca_secret")
    cur = _merge(db.get_json("settings", {}), patch)
    unknown = set(patch) - set(DEFAULTS)
    if unknown:
        raise ValueError(f"Unknown settings: {sorted(unknown)}")
    merged = _merge(DEFAULTS, cur)
    if isinstance(merged["refresh_seconds"], bool) or not isinstance(merged["refresh_seconds"], (int, float)) or not merged["refresh_seconds"] >= 15:
        raise ValueError("refresh_seconds must be >= 15 (free data sources rate-limit)")
    # The scheduler reads these every minute: a bad value would make it fail silently, so refuse it here.
    scans = merged["scans"]
    if not isinstance(scans, dict) or not isinstance(scans.get("daily_report"), dict) or not isinstance(scans.get("alerts"), dict):
        raise ValueError("scans.daily_report and scans.alerts must be objects")
    if not re.match(r"^([01]\d|2[0-3]):[0-5]\d$", str(scans["daily_report"].get("time"))):
        raise ValueError("scans.daily_report.time must be HH:MM (24-hour), e.g. 08:30")
    if not isinstance(scans.get("preopen"), dict) or not re.match(r"^0[4-9]:[0-5]\d$", str(scans["preopen"].get("time"))) \
            or str(scans["preopen"].get("time")) >= "09:30":
        raise ValueError("scans.preopen.time must be HH:MM New York time before the 09:30 open, e.g. 08:45")
    mp = scans["alerts"].get("move_pct")
    if isinstance(mp, bool) or not isinstance(mp, (int, float)) or not mp > 0 or mp == float("inf"):
        raise ValueError("scans.alerts.move_pct must be a number > 0 (percent)")
    mm = merged["agent"].get("mode_models")
    if not isinstance(mm, dict) or any(not isinstance(v, dict) or any(k not in ("quick", "chart", "map", "full") or not isinstance(x, str)
                                                                      or (x and not re.match(r"^[\w.:/-]{1,80}$", x))
                                                                      for k, x in v.items()) for v in mm.values()):
        raise ValueError("agent.mode_models: {provider: {quick|chart|map|full: model name}} (letters, digits and . : / - _)")
    ou = merged["agent"].get("ollama_url")
    if not isinstance(ou, str) or (ou.strip() and not re.match(r"^(https?://)?[A-Za-z0-9.\-]{1,253}(:\d{1,5})?/?$", ou.strip())):
        raise ValueError("Ollama address: a host and port, e.g. my-pc:11434 or http://my-pc.local:11434")
    if merged["agent"].get("ollama_ctx") not in OLLAMA_CTX or isinstance(merged["agent"].get("ollama_ctx"), bool):
        raise ValueError(f"agent.ollama_ctx: one of {', '.join(map(str, OLLAMA_CTX))}")
    if not isinstance(merged["agent"].get("ollama_think"), bool):
        raise ValueError("agent.ollama_think must be true or false")
    email = str(merged["sources"].get("sec_contact_email") or "").strip()
    if email and not re.match(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$", email):
        raise ValueError("SEC contact email does not look like an email address")
    for k in ("alpaca_key_id", "alpaca_secret"):
        v = merged["sources"].get(k)
        if not isinstance(v, str) or (v.strip() and not re.match(r"^[A-Za-z0-9_\-/+=.]{8,200}$", v.strip())):
            raise ValueError("Alpaca key ID and secret: paste them as Alpaca shows them (letters and digits)")
    if "base_currency" in cur:
        cur["base_currency"] = merged["base_currency"] = str(merged["base_currency"]).upper()
    db.set_json("settings", cur)
    return merged
