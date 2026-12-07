"""Night-session prices from Alpaca: an optional add-on, off until the user pastes their own free API key in Settings.

Yahoo has no night-session (21:00-04:00 New York) prices yet. Alpaca's free plan has an "overnight" feed (from Blue
Ocean ATS, the venue most overnight US trading goes through): a last trade (15 minutes late on the free plan) and an
indicative bid/ask. Used only in the night session, only for US stocks Yahoo gave no night price for, one request per
refresh. The key stays in the data folder; nothing from Alpaca is written to disk. Without a key the app works as before.
"""
from __future__ import annotations

import datetime as dt
import logging
import threading
import time
from typing import Callable, Optional
from zoneinfo import ZoneInfo

import requests

log = logging.getLogger(__name__)
NY = ZoneInfo("America/New_York")
URL = "https://data.alpaca.markets/v2/stocks/snapshots"
SOURCE = "Alpaca"
MAX_SPREAD = 0.05                 # a bid/ask wider than 5% of its middle says nothing useful about the price


class AlpacaError(RuntimeError):
    pass


def keys(settings: dict) -> Optional[tuple[str, str]]:
    src = settings.get("sources") or {}
    kid, sec = str(src.get("alpaca_key_id") or "").strip(), str(src.get("alpaca_secret") or "").strip()
    return (kid, sec) if kid and sec else None


def night_start(now: dt.datetime) -> dt.datetime:
    """Start of the current overnight window (Alpaca's feed opens at 20:00 New York)."""
    n = now.astimezone(NY)
    day = n.date() if n.hour >= 20 else n.date() - dt.timedelta(days=1)
    return dt.datetime.combine(day, dt.time(20), NY)


def _when(s) -> Optional[dt.datetime]:
    try:        # RFC 3339 with nanoseconds: keep microseconds
        s = str(s).replace("Z", "+00:00")
        if "." in s:
            head, rest = s.split(".", 1)
            n = len(rest) - len(rest.lstrip("0123456789"))
            frac, tz = rest[:n], rest[n:]
            s = f"{head}.{frac[:6]}{tz}"
        t = dt.datetime.fromisoformat(s)
        return t if t.tzinfo else None
    except (TypeError, ValueError):
        return None


def parse(snaps: dict, now: dt.datetime) -> dict[str, dict]:
    """{alpaca symbol: {"price", "time", "estimate"}} from a snapshots answer: tonight's last trade, else the
    middle of tonight's bid and ask (an estimate). Nothing from before tonight."""
    start, out = night_start(now), {}
    for sym, s in (snaps or {}).items():
        if not isinstance(s, dict):
            continue
        tr, qu = s.get("latestTrade") or {}, s.get("latestQuote") or {}
        t = _when(tr.get("t"))
        p = tr.get("p")
        if t and t >= start and isinstance(p, (int, float)) and p > 0:
            out[sym] = {"price": float(p), "time": int(t.timestamp()), "estimate": False}
            continue
        t = _when(qu.get("t"))
        ap, bp = qu.get("ap"), qu.get("bp")
        if t and t >= start and isinstance(ap, (int, float)) and isinstance(bp, (int, float)) and 0 < bp <= ap:
            mid = (ap + bp) / 2
            if (ap - bp) / mid <= MAX_SPREAD:
                out[sym] = {"price": round(mid, 4), "time": int(t.timestamp()), "estimate": True}
    return out


def to_alpaca(t: str) -> str:
    return t.replace("-", ".")            # Yahoo's BRK-B is BRK.B there


class Night:
    """The night-price source the quote cache asks. Reads the keys from settings on every call (a key saved in
    Settings works at once); after a refused key it waits 10 minutes, after a network error 2, before asking again."""

    def __init__(self, settings: Callable[[], dict], get=requests.get):
        self.settings, self.get = settings, get
        self._pause_until = 0.0
        self._lock = threading.Lock()
        self.last_error: Optional[str] = None

    def __call__(self, tickers: list[str], now: Optional[dt.datetime] = None) -> dict[str, dict]:
        try:
            k = keys(self.settings())
        except Exception:
            return {}
        if not k or not tickers or time.time() < self._pause_until:
            return {}
        try:
            got = fetch(tickers, k, now or dt.datetime.now(dt.timezone.utc), self.get)
            self.last_error = None
            return got
        except AlpacaError as e:
            with self._lock:
                self.last_error, self._pause_until = str(e), time.time() + 600
        except Exception as e:                      # a bonus source: never break prices for it
            log.warning("Alpaca night prices failed: %s", type(e).__name__)
            with self._lock:
                self.last_error, self._pause_until = "Alpaca could not be reached.", time.time() + 120
        return {}


def fetch(tickers: list[str], k: tuple[str, str], now: dt.datetime, get=requests.get) -> dict[str, dict]:
    """Night prices for Yahoo symbols, 100 per request."""
    back = {to_alpaca(t): t for t in tickers}
    syms, out = list(back), {}
    for i in range(0, len(syms), 100):
        r = get(URL, params={"symbols": ",".join(syms[i:i + 100]), "feed": "overnight"},
                headers={"APCA-API-KEY-ID": k[0], "APCA-API-SECRET-KEY": k[1], "Accept": "application/json"}, timeout=10)
        if r.status_code in (401, 403):
            raise AlpacaError("Alpaca refused the key: check the key ID and secret in Settings > Data sources.")
        if r.status_code == 429:
            raise AlpacaError("Alpaca is limiting requests right now; night prices pause for a few minutes.")
        if r.status_code != 200:
            raise AlpacaError(f"Alpaca answered HTTP {r.status_code}.")
        for sym, v in parse(r.json(), now).items():
            if sym in back:
                out[back[sym]] = v
    return out


def check(settings: dict, get=requests.get) -> dict:
    """Settings' "Test" button: do these keys work? (one request for SPY)."""
    k = keys(settings)
    if not k:
        return {"ok": False, "message": "Paste both the key ID and the secret first."}
    try:
        fetch(["SPY"], k, dt.datetime.now(dt.timezone.utc), get)
    except AlpacaError as e:
        return {"ok": False, "message": str(e)}
    except Exception:
        return {"ok": False, "message": "Alpaca could not be reached. Check the internet connection."}
    return {"ok": True, "message": "The key works. Night-session prices will come from Alpaca when Yahoo has none."}
