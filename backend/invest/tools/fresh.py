"""Accuracy guards for the advisor: what time it is, live prices with their
timestamps, how old each piece of data is, and a price check on every report.

Money decisions go wrong on stale numbers more often than on wrong reasoning,
so the tools say how fresh each number is and refuse a report whose prices do
not match the market.
"""
from __future__ import annotations

import datetime as dt
import math
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Optional

import re

from ._util import clean, pct, yahoo_url

NY = "America/New_York"
PRICE_TOLERANCE = 0.015          # a report price may differ 1.5% from the live one (it moved while writing)
STALE_QUARTER_DAYS = 135         # a quarter ends, ~45 days later it is reported, ~90 days later the next one ends
STATE_TEXT = {"open": "US market open", "pre": "US pre-market", "post": "US after hours",
              "night": "US night session (Nasdaq/NYSE Arca, thin trading)", "closed": "US market closed",
              "24h": "trades 24h"}
SESSION_TEXT = {"pre": "pre-market", "post": "after hours", "night": "night session"}


def _sig(x, n: int = 6):
    """Round to significant figures, so a $0.0000098 coin keeps its digits (2 decimals would make it 0)."""
    if x is None:
        return None
    x = float(x)
    if not math.isfinite(x):
        return None
    return float(f"{x:.{n}g}") if abs(x) < 1 else round(x, 4 if abs(x) < 10 else 2)


def _provider():
    """Uncached, on purpose. Tests replace this with the offline fake."""
    from ..prices import YFinanceProvider
    return YFinanceProvider()


def night_source():
    """The optional night-session price source (the user's own Alpaca key from Settings; none = Yahoo only)."""
    from .. import alpaca, config
    from ..db import DB
    from ..settings import get_settings
    return alpaca.Night(lambda: get_settings(DB(config.db_path())))


def _ny(ts: Optional[float] = None) -> dt.datetime:
    from zoneinfo import ZoneInfo
    base = dt.datetime.fromtimestamp(ts, dt.timezone.utc) if ts else dt.datetime.now(dt.timezone.utc)
    return base.astimezone(ZoneInfo(NY))


def now() -> dict:
    from ..prices import us_market_state
    from ..us_calendar import early_close, trading_day
    n = _ny()
    d = n.date()
    note = ("US exchanges are closed today for a holiday." if d.weekday() < 5 and not trading_day(d)
            else "US exchanges close early today: 13:00 New York." if early_close(d) else None)
    state = us_market_state()
    return {"today": n.date().isoformat(), "weekday": n.strftime("%A"), "time_new_york": n.strftime("%H:%M"),
            "time_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M"),
            "us_market": state, "us_market_text": STATE_TEXT[state],
            **({"holiday": note} if note else {}),
            "note": "US holidays and early closes are counted; other countries' and one-off closures are not: if prices look frozen, check the web."}


def _trade_time(ticker: str) -> Optional[float]:
    """When the last regular-session trade happened (None if the source won't say)."""
    try:
        import yfinance as yf
        t = yf.Ticker(ticker).get_history_metadata().get("regularMarketTime")
        return float(t.timestamp()) if hasattr(t, "timestamp") else float(t) if t else None
    except Exception:
        return None


def quote(tickers: list[str], trade_time: Callable[[str], Optional[float]] = _trade_time) -> dict:
    """Live prices, never from a cache, each with the time of its last trade."""
    from ..prices import QuoteCache
    tickers = list(dict.fromkeys(t.strip().upper() for t in tickers if t.strip()))[:25]
    qs = QuoteCache(_provider(), ttl=0, night=night_source()).get(tickers, force=True)
    # The trade time came with each quote's own answer; only a quote without one is asked again (one request each).
    times = {t: q.trade_time for t, q in qs.items() if q.trade_time}
    ask = [t for t in qs if t not in times]
    if ask:
        with ThreadPoolExecutor(min(8, len(ask))) as ex:
            times.update(zip(ask, ex.map(trade_time, ask)))
    n = _ny()
    out: dict[str, Any] = {}
    for t, q in qs.items():
        tt = times.get(t)
        row: dict[str, Any] = {
            "price": _sig(q.price), "currency": q.currency, "prev_close": _sig(q.prev_close),
            "change_pct": pct(q.change_pct, 2), "market": q.market_state,
            "last_trade": _ny(tt).strftime("%Y-%m-%d %H:%M ET") if tt else None,
            "age_min": round((n.timestamp() - tt) / 60) if tt else None,
        }
        if q.market_state in ("closed", "pre", "post", "night"):
            row["read_as"] = "last close (regular session is over): say 'last close', not 'now'"
        if q.ext:
            row["extended"] = {"session": SESSION_TEXT.get(q.ext["session"], q.ext["session"]), "price": _sig(q.ext["price"]),
                               "change_vs_close_pct": pct(q.ext["change_pct"], 2),
                               "time": _ny(q.ext["time"]).strftime("%Y-%m-%d %H:%M ET"),
                               "note": "thin trading: indicative only"}
            if q.ext.get("source"):
                row["extended"]["via"] = q.ext["source"] + (" (bid/ask middle, an estimate)" if q.ext.get("estimate") else
                                                            " (may be 15 min late)")
        row["source"] = yahoo_url(t)
        out[t] = row
    return clean({"as_of": n.strftime("%Y-%m-%d %H:%M ET"), "quotes": out,
                  "missing": [t for t in tickers if t not in qs] or None,
                  "missing_note": "No live price for these: do not quote a price for them from memory." if len(qs) < len(tickers) else None})


def _days_since(date_str: Any) -> Optional[int]:
    try:
        return (_ny().date() - dt.date.fromisoformat(str(date_str)[:10])).days
    except (ValueError, TypeError):
        return None


def freshness(brief: dict) -> dict:
    """How old each block of a `brief` is, and what must be re-checked on the web
    before it is used. Every warning is something the agent has to act on or report."""
    ages: dict[str, Any] = {}
    warn: list[str] = []
    q = brief.get("quote") or {}
    if not isinstance(q, dict) or q.get("price") is None:
        warn.append("No live price: do not state a current price. Say it is unavailable.")
    else:
        ages["price"] = q.get("last_trade")
        if (q.get("age_min") or 0) > 4 * 24 * 60:
            warn.append(f"Last trade was {q['age_min'] // 1440} days ago: the stock may be halted, delisted or the symbol changed. Verify on the web.")

    fin = brief.get("financials") or {}
    quarters = fin.get("quarterly") if isinstance(fin, dict) else None
    if isinstance(quarters, list) and quarters:
        period = quarters[0].get("period")
        d = _days_since(period)
        ages["latest_quarter_in_data"] = period
        if d is not None and d > STALE_QUARTER_DAYS:
            warn.append(f"Newest quarter in the data ends {period} ({d} days ago): a newer earnings report has probably been published. "
                        "Search for the latest quarterly results and use those numbers (with their source) instead.")
    elif "financials" in brief and not (isinstance(fin, dict) and fin.get("error")):
        warn.append("No quarterly statements in the data (normal for ETFs/crypto; for a company, get results from its investor-relations page).")
    ne = (fin.get("next_earnings") or {}) if isinstance(fin, dict) else {}
    if ne.get("date"):
        d = _days_since(ne["date"])
        ages["next_earnings"] = ne["date"]
        if d is not None and d > 0:
            warn.append(f"The 'next earnings' date in the data ({ne['date']}) is already past: results are out or the date moved. Check the web.")
        elif d is not None and d >= -14:
            warn.append(f"Earnings in {-d} days ({ne['date']}): estimates and the picture can change sharply. Say so. Confirm the date on the company site.")

    news = brief.get("news") or {}
    heads = news.get("headlines") if isinstance(news, dict) else None
    if isinstance(heads, list) and heads:
        newest = max((h.get("date") or "" for h in heads), default="")
        d = _days_since(newest)
        ages["newest_headline"] = newest or None
        if d is None or d > 10:
            warn.append("No headline from the last 10 days in the data: search the web for recent news before judging.")
    elif "news" in brief:
        warn.append("No company headlines returned: search the web for recent news.")

    acts = ((brief.get("ratings") or {}).get("recent_actions") or {}).get("latest") if isinstance(brief.get("ratings"), dict) else None
    if isinstance(acts, list) and acts:
        ages["newest_analyst_action"] = acts[0].get("date")
    for k, v in brief.items():
        if isinstance(v, dict) and v.get("error"):
            warn.append(f"{k} failed to load ({v['error'][:80]}): list it in data_gaps; do not fill it from memory.")
    return clean({"data_dates": ages, "must_check": warn,
                  "cached": "Company ratios, analyst data and the peer table are snapshots up to 15 min (peers: 6 h) old; only `quote` is live."})


# --------------------------------------------------------------------------- report check
def check_report(body: dict, kind: str, quote_fn: Callable[[list[str]], dict] = quote) -> dict:
    """Refuse a report that is not checkable, or whose prices are stale.
    Returns the stamp stored with the report (shown to the user)."""
    problems: list[str] = []
    if not str(body.get("summary") or "").strip():
        problems.append("summary is empty")
    sections = body.get("sections") or []
    for s in sections:
        if not isinstance(s, dict):
            continue
        pts = [p for p in (s.get("points") or []) if str(p).strip()]
        if pts and s.get("signal", "n/a") != "n/a" and not [x for x in (s.get("sources") or []) if (x or {}).get("url")]:
            problems.append(f"section {s.get('title')!r} states facts without a source URL")
    if body.get("links"):
        from ..reports import point_ids
        known = set(point_ids(body))
        bad = sorted({x for k in body["links"] if isinstance(k, dict) for x in (k.get("from"), k.get("to")) if x not in known})
        if bad:
            problems.append(f"links name unknown ids {', '.join(map(str, bad[:6]))}: use a section id or "
                            '"<section id>.<n>" (n = the point\'s place in that section, from 1)')
    tickers = [str(t).strip().upper() for t in (body.get("tickers") or [])][:12]
    claimed = {str(k).strip().upper(): v for k, v in (body.get("prices") or {}).items()}
    need_prices = kind in ("analysis", "scan") and tickers
    if need_prices:
        miss = [t for t in tickers if t not in claimed]
        if miss:
            problems.append(f'"prices" is missing {", ".join(miss)}: add the price you used for each ticker, e.g. '
                            f'"prices": {{"{miss[0]}": 123.45}} (from `quote`)')
    stamp: dict[str, Any] = {"at": _ny().strftime("%Y-%m-%d %H:%M ET")}
    if claimed and not problems:
        live = quote_fn(list(claimed))
        lq = live.get("quotes") or {}
        ok: dict[str, Any] = {}
        for t, said in claimed.items():
            row = lq.get(t)
            if not row or row.get("price") is None:
                stamp.setdefault("unverified", []).append(t)
                continue
            try:
                said_f = float(said)
            except (TypeError, ValueError):
                said_f = float("nan")
            if not math.isfinite(said_f) or said_f <= 0:
                problems.append(f"price for {t} is not a positive number: {said!r}")
                continue
            refs = [p for p in [row["price"]] + ([row["extended"]["price"]] if row.get("extended") else []) if p]
            if not refs:
                stamp.setdefault("unverified", []).append(t)
                continue
            if min(abs(said_f / p - 1) for p in refs) > PRICE_TOLERANCE:
                problems.append(f"{t}: the report uses {said_f:g} but the market says {row['price']:g} {row.get('currency', '')} "
                                f"(last trade {row.get('last_trade') or 'time unknown'}). Run `quote {t}`, then fix the price and every "
                                "number that was built on it (upside %, distance from high, P/E).")
            else:
                ok[t] = {"price": row["price"], "currency": row.get("currency"), "last_trade": row.get("last_trade")}
        if ok:
            stamp["prices"] = ok
    if problems:
        raise ValueError("Report not saved. Fix and save again: " + " | ".join(problems))
    n_src = sum(len(s.get("sources") or []) for s in sections if isinstance(s, dict))
    stamp["sources"] = n_src
    import os
    # In an app chat the server checks the figures against that chat's tool output when the run ends;
    # from a terminal there is no chat memory: only figures with their own URL and date stay.
    stamp["facts"] = {"status": "pending"} if os.environ.get("INVEST_CHAT_RUN") else fact_check(body, None)
    run = os.environ.get("INVEST_CHAT_RUN", "")
    if re.fullmatch(r"[0-9a-f]{16}", run):
        stamp["run"] = run                 # the app chat that saved it (only that chat announces it)
    return clean(stamp)


# --------------------------------------------------------------------------- fact check (every number in a point)
# A figure in a report point must be one the data tools printed in THIS chat (kept in the server's memory per chat,
# `Evidence`), or the point must carry its own source URL and date. Points that fail are taken out of the report and
# listed in data_gaps: fail closed. Saved from a terminal (no chat memory), only URL + date points keep their figures.
import re as _re  # noqa: E402

_SCALE = {"k": 1e3, "thousand": 1e3, "m": 1e6, "million": 1e6, "b": 1e9, "bn": 1e9, "billion": 1e9, "t": 1e12, "trillion": 1e12}
_NUM = _re.compile(r"(?<![\w.])\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:\s?(%|percent|bn\b|billion\b|million\b|thousand\b|trillion\b|[KMBT]\b))?")
_URL = _re.compile(r"https?://\S+")
_MONTH = r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?"
_EXEMPT = [_URL, _re.compile(r"\b\d{4}-\d{2}(?:-\d{2})?(?:[ T]\d{2}:\d{2})?\b"), _re.compile(r"\b\d{1,2}:\d{2}\b"),
           _re.compile(rf"\b{_MONTH}\s\d{{1,2}}(?:st|nd|rd|th)?(?:,?\s(?:19|20)\d\d)?\b", _re.I),
           _re.compile(rf"\b\d{{1,2}}\s{_MONTH}(?:\s(?:19|20)\d\d)?\b", _re.I),
           _re.compile(r"\b(?:10-K|10-Q|8-K|20-F|6-K|13F|13D|13G|S-1|278-T|278e|10b5-1|Form\s\d+|Item\s\d+[A-C]?(?:\.\d+)?|"
                       r"Exhibit\s\d+(?:\.\d+)?|EX-\d+(?:\.\d+)?|S&P\s?500|Nasdaq[- ]?100|Russell\s\d{4}|FTSE\s100|Nikkei\s225|"
                       r"TA-\d+|DAX\s?40|CAC\s?40|Stoxx\s600|Dow\s30)\b", _re.I),
           _re.compile(r"\b[A-Za-z]+\d+[A-Za-z0-9]*\b"), _re.compile(r"\b\d+(?:st|nd|rd|th)\b"),
           _re.compile(r"\b\d{1,3}(?:d|w|m|y|mo|yr)\b"), _re.compile(r"\b\d{1,3}-(?:day|week|month|year|bar|session)\b"),
           _re.compile(r"#\d+"), _re.compile(r"\bevery \$100?\b(?![.,\d])"), _re.compile(r"(?<![\d.$])(?:19|20)\d\d(?![\d.%])")]


def _numbers(text: str) -> list[tuple[float, float, bool]]:
    """(value, half a unit of its last written digit, is a percent) for each figure."""
    out = []
    for m in _NUM.finditer(text):
        whole, dec, unit = m.group(1).replace(",", ""), m.group(2) or "", (m.group(3) or "").lower()
        scale = _SCALE.get(unit, 1.0)
        v = float(f"{whole}.{dec}" if dec else whole) * scale
        out.append((v, 0.5 * 10 ** -len(dec) * scale, unit in ("%", "percent")))
    return out


class Evidence:
    """The figures the data tools printed in one chat (memory only)."""

    def __init__(self, limit: int = 400_000):
        self.vals: set[float] = set()
        self.limit = limit
        self._sorted: Optional[list[float]] = None

    def add(self, text: str, cmd: str = "") -> None:
        echo = {v for v, _, _ in _numbers(cmd)}              # what the command line itself said is not evidence
        for v, _, _ in _numbers(str(text)[:4_000_000]):
            if v not in echo and len(self.vals) < self.limit:
                self.vals.add(v)
        self._sorted = None

    def has(self, v: float, tol: float) -> bool:
        import bisect
        if self._sorted is None:
            self._sorted = sorted(self.vals)
        s = self._sorted
        i = bisect.bisect_left(s, v - tol - 1e-9 * max(1.0, v))
        return i < len(s) and s[i] <= v + tol + 1e-9 * max(1.0, v)


def _text_of(p: Any) -> str:
    return str(p.get("text") or "") if isinstance(p, dict) else str(p)


def _cited(p: Any) -> bool:
    """The point carries its own source: an http(s) URL and a date."""
    if isinstance(p, dict):
        return str(p.get("url") or "").startswith(("http://", "https://")) and bool(str(p.get("date") or "").strip())
    s = str(p)
    return bool(_URL.search(s)) and any(rx.search(_URL.sub(" ", s)) for rx in _EXEMPT[1:5])


def _figures(text: str, tickers: list[str]) -> list[tuple[float, float, bool]]:
    for t in sorted(tickers, key=len, reverse=True):
        text = text.replace(t, " ")
    for rx in _EXEMPT:
        text = rx.sub(" ", text)
    return _numbers(text)


def _ok(text: str, ev: Optional[Evidence], tickers: list[str]) -> bool:
    figs = _figures(text, tickers)
    return not figs or (ev is not None and all(ev.has(abs(v), tol) or (pc and ev.has(abs(v) / 100, tol / 100)) for v, tol, pc in figs))


def fact_check(body: dict, ev: Optional[Evidence]) -> dict:
    """Removes every point (and summary sentence) whose figures are not in `ev` and that carries no URL + date; they
    go to data_gaps. Returns {verified, total}: points with figures that passed / that had figures."""
    from ..reports import point_ids, section_ids
    tickers = [str(t).upper() for t in body.get("tickers") or []]
    gaps = list(body.get("data_gaps") or [])
    ok = total = 0
    secs = body.get("sections") or []
    ids = iter(i for i in point_ids(body) if "." in i)          # before anything is removed (a re-run keeps old removals)
    old = (body.get("fact_ids") or {}) if isinstance(body.get("fact_ids"), dict) else {}
    verified_ids: list[str] = []
    removed: list[dict] = [r for r in old.get("removed") or [] if isinstance(r, dict)]
    for sid, s in zip(section_ids(secs), secs):
        if not isinstance(s, dict):
            continue
        keep = []
        for p in s.get("points") or []:
            pid = next(ids)
            lab = p.get("label") if isinstance(p, dict) and isinstance(p.get("label"), str) else ""
            text = _text_of(p) + (f" ({lab})" if lab else "")      # the map's short label is checked like the text
            if not _figures(text, tickers):
                keep.append(p)
                continue
            total += 1
            if _cited(p) or _ok(text, ev, tickers):
                ok += 1
                verified_ids.append(pid)
                keep.append(p)
            else:
                gaps.append(f"Not verified, removed ({s.get('title', '')}): {text[:200]}")
                sig = p.get("signal") if isinstance(p, dict) and p.get("signal") in ("bull", "bear", "neutral") else None
                removed.append({"id": pid, "section": sid, "text": text[:200], **({"signal": sig} if sig else {})})
        s["points"] = keep
    summ = str(body.get("summary") or "")
    parts = [x for x in _re.split(r"(?<=[.!?])\s+", summ) if x.strip()]
    good = []
    for x in parts:
        if _figures(x, tickers):
            total += 1
            if _cited(x) or _ok(x, ev, tickers):
                ok += 1
            else:
                gaps.append(f"Not verified, removed (summary): {x[:200]}")
                continue
        good.append(x)
    body["summary"] = " ".join(good) if good else "Summary withheld: its figures could not be verified (see data gaps)."
    if gaps:
        body["data_gaps"] = gaps
    body["fact_ids"] = {"verified": verified_ids, "removed": removed}     # for the map: each point's check result
    return {"status": "checked", "verified": ok, "total": total,
            "against": "this chat's tool output" if ev is not None else "source URL and date in the point only"}
