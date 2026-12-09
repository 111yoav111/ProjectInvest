"""Rates and the economic calendar: the Fed's target range, Treasury yields, FOMC meetings and the latest BLS numbers.

Primary, free, keyless sources only, read live and kept in memory (never on disk):
  - US Treasury daily par yield curve (home.treasury.gov XML feed): the 2-, 10- and 30-year yields, the curve's shape.
  - New York Fed Markets API (markets.newyorkfed.org): the EFFR and the FOMC target range, day by day. A change in
    the range is how a Fed decision is confirmed ("Fed -0.25"); nothing is read from news.
  - Federal Reserve Board FOMC calendar page (federalreserve.gov): past and upcoming meeting dates.
  - BLS Public Data API v1 (api.bls.gov, no key, 25 requests a day per internet address, shared with the phone app):
    CPI, payrolls, unemployment, all three in ONE request (a POST). Read at most every 12 hours. BLS release DATES are not shown: www.bls.gov refuses automated requests (its schedule pages and
    calendar file answer "Access Denied"), so a number is shown with its month, never placed on a guessed day.

Fail closed: a value that cannot be confirmed is left out (None), never guessed. Every part says how old it is.
The parsers are pure functions, ported line by line to the phone (web/src/local/macro.ts); tests/macro_fixture.json
pins both to the same answers.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import re
import threading
import time
from typing import Any, Callable, Optional

log = logging.getLogger("invest.macro")

UA = "ProjectInvest/1.0 (open-source personal portfolio app)"      # says what it is: no browser disguise
TREASURY = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml"
NYFED = "https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json"
FOMC = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
BLS = "https://api.bls.gov/publicAPI/v1/timeseries/data/"
SERIES = {"cpi": "CUUR0000SA0", "jobs": "CES0000000001", "unemployment": "LNS14000000"}
# how long a good answer is kept, and how long to wait after a failure before asking again (BLS: 25 requests a day)
TTL = {"treasury": 3600, "nyfed": 3600, "fomc": 12 * 3600, "bls": 12 * 3600}
RETRY = {"treasury": 600, "nyfed": 600, "fomc": 1800, "bls": 3 * 3600}
WINDOW = 400                     # days of history and future the calendar covers
MINUS = "\u2212"
NOTE = ("BLS release dates are not shown: bls.gov refuses automated requests. "
        "CPI and jobs numbers are shown with their month.")

_MONTHS = {m: i + 1 for i, m in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"))}


# ---------------------------------------------------------------- parsers (pure; the phone has the same ones)
def _num(s: Optional[str]) -> Optional[float]:
    try:
        v = float(s) if s not in (None, "", "-") else None
    except (TypeError, ValueError):
        return None
    return v if v is not None and v == v and abs(v) != float("inf") else None


_ENTRY = re.compile(r"<m:properties>([\s\S]*?)</m:properties>")
_FIELD = re.compile(r"<d:(NEW_DATE|BC_3MONTH|BC_2YEAR|BC_10YEAR|BC_30YEAR)\b[^>]*>([^<]*)</d:\1>")


def parse_yields(xml: str) -> list[dict]:
    """Treasury's XML feed -> [{date, m3, y2, y10, y30}] oldest first. A field the feed leaves empty is None."""
    out = []
    for block in _ENTRY.findall(xml or ""):
        f = dict(_FIELD.findall(block))
        day = (f.get("NEW_DATE") or "")[:10]
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day):
            continue
        out.append({"date": day, "m3": _num(f.get("BC_3MONTH")), "y2": _num(f.get("BC_2YEAR")),
                    "y10": _num(f.get("BC_10YEAR")), "y30": _num(f.get("BC_30YEAR"))})
    out.sort(key=lambda r: r["date"])
    return out


def yields_summary(rows: list[dict]) -> Optional[dict]:
    """The newest day with both the 2- and the 10-year yield: the curve is "inverted" when the 10-year is below the
    2-year, else "normal". None when no day has both."""
    for r in reversed(rows):
        if r["y2"] is not None and r["y10"] is not None:
            spread = round(r["y10"] - r["y2"], 2)
            return {**r, "spread": spread, "curve": "inverted" if spread < 0 else "normal"}
    return None


def parse_effr(data: Any) -> list[dict]:
    """NY Fed EFFR answer -> [{date, effr, low, high}] oldest first; rows without a target range are left out."""
    rows = data.get("refRates") if isinstance(data, dict) else None
    out = []
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict) or r.get("type", "EFFR") != "EFFR":
            continue
        day, lo, hi = str(r.get("effectiveDate") or ""), _num(_s(r.get("targetRateFrom"))), _num(_s(r.get("targetRateTo")))
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", day) and lo is not None and hi is not None and lo <= hi:
            out.append({"date": day, "effr": _num(_s(r.get("percentRate"))), "low": lo, "high": hi})
    out.sort(key=lambda r: r["date"])
    return out


def _s(v: Any) -> Optional[str]:
    return None if v is None or isinstance(v, bool) else str(v)


_YEAR = re.compile(r"<h4>\s*<a[^>]*>\s*(\d{4}) FOMC Meetings\s*</a>\s*</h4>")
_MEETING = re.compile(r'fomc-meeting__month[^>]*>\s*<strong>([^<]+)</strong>[\s\S]*?fomc-meeting__date[^>]*>([^<]+)<')


def parse_fomc(html: str) -> list[dict]:
    """The Fed's FOMC calendar page -> [{start, end}] oldest first. `end` is the decision day. Only scheduled meetings
    written as "27-28" (or one day "22"); notation votes and other notes are left out."""
    out = []
    heads = list(_YEAR.finditer(html or ""))
    for i, h in enumerate(heads):
        year = int(h.group(1))
        part = html[h.end(): heads[i + 1].start() if i + 1 < len(heads) else len(html)]
        for month, days in _MEETING.findall(part):
            d = re.fullmatch(r"(\d{1,2})(?:-(\d{1,2}))?\*?", days.strip())
            ms = [_MONTHS.get(m.strip()[:3].lower()) for m in month.split("/")]
            if not d or not ms or any(m is None for m in ms) or len(ms) > 2:
                continue
            m1, m2 = ms[0], ms[-1]
            d1, d2 = int(d.group(1)), int(d.group(2) or d.group(1))
            try:
                start = dt.date(year, m1, d1)
                end = dt.date(year + (1 if m2 < m1 else 0), m2, d2)
            except ValueError:
                continue
            if start <= end and (end - start).days <= 3:
                out.append({"start": start.isoformat(), "end": end.isoformat()})
    out.sort(key=lambda m: m["end"])
    uniq: list[dict] = []
    for m in out:
        if not uniq or uniq[-1]["end"] != m["end"]:
            uniq.append(m)
    return uniq


def parse_bls(data: Any) -> list[dict]:
    """A BLS v1 answer for one series -> [{period: "YYYY-MM", value, preliminary}] oldest first. Months BLS marks
    unavailable ("-") are left out."""
    if not isinstance(data, dict) or data.get("status") != "REQUEST_SUCCEEDED":
        raise ValueError(f"BLS did not answer: {'; '.join(map(str, data.get('message') or [])) if isinstance(data, dict) else 'no data'}"[:200])
    series = ((data.get("Results") or {}).get("series") or [])
    out = []
    for r in (series[0].get("data") or []) if series else []:
        p, y, v = str(r.get("period") or ""), str(r.get("year") or ""), _num(_s(r.get("value")))
        if not re.fullmatch(r"M(0[1-9]|1[0-2])", p) or not re.fullmatch(r"\d{4}", y) or v is None:
            continue
        pre = any(isinstance(f, dict) and f.get("code") == "P" for f in (r.get("footnotes") or []))
        out.append({"period": f"{y}-{p[1:]}", "value": v, "preliminary": pre})
    out.sort(key=lambda r: r["period"])
    return out


def parse_bls_all(data: Any, series: dict[str, str]) -> dict[str, list[dict]]:
    """One BLS v1 answer for several series (one POST) -> {key: rows}, each series read exactly as parse_bls reads
    a one-series answer. A series missing from the answer fails the read (never half a set)."""
    if not isinstance(data, dict) or data.get("status") != "REQUEST_SUCCEEDED":
        parse_bls(data)                         # raises with BLS's own message
    sent = [s for s in ((data.get("Results") or {}).get("series") or []) if isinstance(s, dict)]
    by = {s.get("seriesID"): s for s in sent}
    out = {}
    for key, sid in series.items():
        if sid not in by:
            raise ValueError(f"BLS sent no {key} numbers")
        out[key] = parse_bls({"status": data["status"], "Results": {"series": [by[sid]]}})
    return out


def _back(period: str, months: int) -> str:
    y, m = int(period[:4]), int(period[5:])
    k = y * 12 + (m - 1) - months
    return f"{k // 12:04d}-{k % 12 + 1:02d}"


def cpi_yoy(rows: list[dict]) -> Optional[dict]:
    """CPI-U (all items, not seasonally adjusted, as BLS's headline 12-month change): the newest month whose month a
    year earlier is also published. {period, yoy (% to 1 decimal)}."""
    by = {r["period"]: r["value"] for r in rows}
    for r in reversed(rows):
        prev = by.get(_back(r["period"], 12))
        if prev:
            return {"period": r["period"], "yoy": round((r["value"] / prev - 1) * 100, 1)}
    return None


def jobs_change(rows: list[dict]) -> Optional[dict]:
    """Nonfarm payrolls (thousands, seasonally adjusted): the newest month's change from the month before."""
    by = {r["period"]: r for r in rows}
    for r in reversed(rows):
        prev = by.get(_back(r["period"], 1))
        if prev:
            return {"period": r["period"], "change_k": round(r["value"] - prev["value"]), "preliminary": r["preliminary"]}
    return None


def latest(rows: list[dict]) -> Optional[dict]:
    return {"period": rows[-1]["period"], "rate": rows[-1]["value"]} if rows else None


def _bp(a: float, b: float) -> int:
    return int(round((b - a) * 100))


def _move(bp: int) -> str:
    return f"{'+' if bp > 0 else MINUS}{abs(bp) / 100:.2f}"


def _range(lo: float, hi: float) -> str:
    return f"{lo:.2f}\u2013{hi:.2f}%"


def fed_events(meetings: list[dict], effr: list[dict], today: dt.date) -> list[dict]:
    """FOMC meetings and Fed rate changes as calendar events, within WINDOW days of today.
    A past meeting's result comes only from the NY Fed's target range: the range on the decision day vs. on the first
    published day within a week after it (and the range within a week before it). Without both, the result is "not confirmed" (no guess). A change of range
    with no meeting just before it is shown on the day it took effect."""
    lo_day, hi_day, t = (today - dt.timedelta(days=WINDOW)).isoformat(), (today + dt.timedelta(days=WINDOW)).isoformat(), today.isoformat()
    events, used = [], set()
    for m in meetings:
        end = m["end"]
        if not (lo_day <= end <= hi_day):
            continue
        if end >= t:
            events.append({"date": end, "kind": "fed", "label": "Fed decision", "detail": "FOMC rate decision due", "past": False, "bp": None})
            continue
        day = dt.date.fromisoformat(end)
        week, week_before = (day + dt.timedelta(days=7)).isoformat(), (day - dt.timedelta(days=7)).isoformat()
        before = next((r for r in reversed(effr) if week_before <= r["date"] <= end), None)
        after = next((r for r in effr if end < r["date"] <= week), None)
        if before is None or after is None:
            events.append({"date": end, "kind": "fed", "label": "Fed decision", "detail": "Result not confirmed", "past": True, "bp": None})
            continue
        bp = _bp(before["high"], after["high"])
        if bp == 0 and _bp(before["low"], after["low"]) == 0:
            label, detail = "Fed hold", f"Fed held at {_range(after['low'], after['high'])}"
        else:
            used.add(after["date"])
            label = f"Fed {_move(bp)}"
            detail = f"Fed {'raised' if bp > 0 else 'cut'} {abs(bp) / 100:.2f} \u2192 {_range(after['low'], after['high'])}"
        events.append({"date": end, "kind": "fed", "label": label, "detail": detail, "past": True, "bp": bp})
    for a, b in zip(effr, effr[1:]):
        if (a["low"], a["high"]) == (b["low"], b["high"]) or b["date"] in used or not (lo_day <= b["date"] <= t):
            continue
        bp = _bp(a["high"], b["high"])
        events.append({"date": b["date"], "kind": "fed_change", "label": f"Fed {_move(bp)}",
                       "detail": f"Target range {_range(b['low'], b['high'])} from this day", "past": True, "bp": bp})
    events.sort(key=lambda e: e["date"])
    return events


def summary(yields: Optional[list[dict]], effr: Optional[list[dict]], meetings: Optional[list[dict]],
            bls: dict[str, Optional[list[dict]]], today: dt.date) -> dict:
    """Everything the strip and the calendar show, from the parsed sources (None = that source failed)."""
    fed = {k: effr[-1][k] for k in ("date", "effr", "low", "high")} if effr else None
    events = fed_events(meetings or [], effr or [], today) if meetings is not None or effr else []
    nxt = next((e for e in events if not e["past"]), None)
    return {
        "fed": fed,
        "yields": yields_summary(yields) if yields else None,
        "events": events,
        "next": nxt,
        "data": {"cpi": cpi_yoy(bls["cpi"]) if bls.get("cpi") else None,
                 "jobs": jobs_change(bls["jobs"]) if bls.get("jobs") else None,
                 "unemployment": latest(bls["unemployment"]) if bls.get("unemployment") else None},
        "note": NOTE,
    }


# ---------------------------------------------------------------- live reading (memory cache, fail closed)
_lock = threading.Lock()
_cache: dict[str, tuple[float, Any]] = {}          # source -> (when read, parsed value)
_errors: dict[str, tuple[float, str]] = {}         # source -> (when it failed, why)


def _get(url: str, params: Optional[dict] = None) -> "Any":
    import httpx
    r = httpx.get(url, params=params, headers={"User-Agent": UA, "Accept": "*/*"}, timeout=20, follow_redirects=True)
    r.raise_for_status()
    return r


def _post(url: str, body: dict) -> "Any":
    import httpx
    r = httpx.post(url, json=body, headers={"User-Agent": UA, "Accept": "*/*"}, timeout=20, follow_redirects=True)
    r.raise_for_status()
    return r


def _cached(name: str, read: Callable[[], Any], now: float) -> tuple[Optional[Any], Optional[float], Optional[str]]:
    """(value, when read, error): a fresh value from memory, else read again; a failed read keeps the last good value."""
    hit = _cache.get(name)
    if hit and now - hit[0] < TTL[name]:
        return hit[1], hit[0], None
    err = _errors.get(name)
    if err and now - err[0] < RETRY[name]:
        return (hit[1], hit[0], err[1]) if hit else (None, None, err[1])
    try:
        v = read()
    except Exception as e:                     # network, HTTP error, bad answer: fail closed for this part only
        msg = f"{type(e).__name__}: {e}"[:200]
        log.info("macro %s: %s", name, msg)
        with _lock:
            _errors[name] = (now, msg)
        return (hit[1], hit[0], msg) if hit else (None, None, msg)
    with _lock:
        _cache[name] = (now, v)
        _errors.pop(name, None)
    return v, now, None


def _read_treasury(today: dt.date) -> list[dict]:
    rows = parse_yields(_get(TREASURY, {"data": "daily_treasury_yield_curve", "field_tdr_date_value_month": today.strftime("%Y%m")}).text)
    if not rows:                               # early in a month before its first day is published: the month before
        prev = today.replace(day=1) - dt.timedelta(days=1)
        rows = parse_yields(_get(TREASURY, {"data": "daily_treasury_yield_curve", "field_tdr_date_value_month": prev.strftime("%Y%m")}).text)
    if not rows:
        raise ValueError("no yields in Treasury's feed")
    return rows


def _read_effr(today: dt.date) -> list[dict]:
    start = today - dt.timedelta(days=WINDOW + 10)
    rows = parse_effr(_get(NYFED, {"startDate": start.isoformat(), "endDate": today.isoformat()}).json())
    if not rows:
        raise ValueError("no EFFR rows from the NY Fed")
    return rows


def _read_fomc() -> list[dict]:
    rows = parse_fomc(_get(FOMC).text)
    if not rows:
        raise ValueError("no meetings on the Fed's FOMC calendar page")
    return rows


def _read_bls() -> dict[str, list[dict]]:
    # all three series in one request (BLS counts requests, not series): 1 per read, at most every 12 hours
    return parse_bls_all(json.loads(_post(BLS, {"seriesid": list(SERIES.values())}).text), SERIES)


def _today() -> dt.date:
    return dt.date.today()


def macro(today: Optional[dt.date] = None) -> dict:
    """The rates strip and the calendar's macro events. {fed, yields, events, next, data, note, sources, as_of}."""
    today = today or _today()
    now = time.time()
    from concurrent.futures import ThreadPoolExecutor
    jobs = {"treasury": lambda: _read_treasury(today), "nyfed": lambda: _read_effr(today), "fomc": _read_fomc, "bls": _read_bls}
    with ThreadPoolExecutor(len(jobs)) as ex:
        futs = {k: ex.submit(_cached, k, fn, now) for k, fn in jobs.items()}
        got = {k: f.result() for k, f in futs.items()}
    bls = got["bls"][0] or {}
    out = summary(got["treasury"][0], got["nyfed"][0], got["fomc"][0],
                  {k: bls.get(k) for k in SERIES}, today)
    out["sources"] = {k: {"ok": v[0] is not None, "read_at": v[1], "error": v[2]} for k, v in got.items()}
    out["as_of"] = now
    return out


def reset() -> None:
    """Tests: forget what was read."""
    with _lock:
        _cache.clear()
        _errors.clear()
