"""`fundamentals` (the advisor's 10-year table) and `fundamentals-check` (SEC vs Yahoo: speed, coverage, agreement).

  python -m invest.tools fundamentals NVDA
  python -m invest.tools fundamentals-check AAPL MSFT NVDA BRK-B JPM XOM KO TSLA TSM BBW [--years 4]
      uses the SEC contact from Settings > Data sources (never a made-up one)
  python -m invest.tools fundamentals-check AAPL ... --ref FILE
      compares Yahoo against reference SEC values in a JSON file {TICKER: {figure: {"YYYY-MM-DD": value}}}
"""
from __future__ import annotations

import datetime as dt
import json
import time
from pathlib import Path
from typing import Any, Optional

from .. import fundamentals as fm
from ._util import big, r

CHECKED = ("revenue", "net_income", "eps", "cash", "debt", "shares", "buybacks", "fcf")
MATCH_DAYS = 15            # one company's year end can be dated a few days apart (52/53-week years, month ends)


def _fmt(k: str, v: float) -> Any:
    return r(v, 2) if k == "eps" else big(v)


def table(ticker: str, settings: dict) -> dict:
    """The advisor's compact 10-year table: one row per figure, newest year last, with its source and filing."""
    a = fm.annual(ticker, settings)
    rows = {}
    for k, f in a["figures"].items():
        pts = f["points"]
        row: dict[str, Any] = {"src": f["source"], "years": [p["end"][:7] for p in pts], "values": [_fmt(k, p["value"]) for p in pts]}
        if f["source"] == "SEC":
            row["tag"] = f["tag"]
            row["latest_filing"] = pts[-1].get("url")
        rows[k] = row
    return {"ticker": ticker, "name": a.get("name"), "currency": a.get("currency"), "source": a.get("source"),
            "last_filed": a.get("last_filed"), "figures": rows, "notes": a.get("notes"),
            "how_to_read": "Yearly totals by fiscal-year end (YYYY-MM). SEC = as filed in 10-K/20-F (latest filing per year, "
                           "restatements and splits applied); Yahoo = Yahoo Finance's yearly series (about 4 years). "
                           "Shares = diluted average count; buybacks = cash paid for own shares."}


def _near(points: list[dict], end: str) -> Optional[dict]:
    d0 = dt.date.fromisoformat(end)
    best = min(points, key=lambda p: abs((dt.date.fromisoformat(p["end"]) - d0).days), default=None)
    return best if best and abs((dt.date.fromisoformat(best["end"]) - d0).days) <= MATCH_DAYS else None


def compare(sec_figs: dict[str, list[dict]], yahoo_figs: dict[str, list[dict]], years: int) -> dict:
    """Per figure: years each source has, and Yahoo vs SEC for the newest `years` SEC years (diff = Yahoo / SEC - 1)."""
    out = {}
    for k in CHECKED:
        s, y = sec_figs.get(k) or [], yahoo_figs.get(k) or []
        row: dict[str, Any] = {"sec_years": len(s), "yahoo_years": len(y)}
        diffs = []
        for p in s[-years:]:
            q = _near(y, p["end"])
            if q is None:
                diffs.append({"end": p["end"], "sec": _fmt(k, p["value"]), "yahoo": None})
                continue
            d = (q["value"] / p["value"] - 1) if p["value"] else None
            diffs.append({"end": p["end"], "sec": _fmt(k, p["value"]), "yahoo": _fmt(k, q["value"]),
                          "diff_pct": None if d is None else round(d * 100, 2)})
        known = [abs(x["diff_pct"]) for x in diffs if x.get("diff_pct") is not None]
        row["max_abs_diff_pct"] = max(known) if known else None
        row["agree"] = f"{sum(1 for x in known if x <= 0.5)}/{len(diffs)}" if diffs else None
        if s and y:
            row["newest"] = {"sec": s[-1]["end"], "yahoo": y[-1]["end"]}
        row["years"] = diffs
        out[k] = row
    return out


def _timed(fn) -> tuple[Any, float]:
    t0 = time.perf_counter()
    try:
        v = fn()
    except Exception as e:
        v = {"error": f"{type(e).__name__}: {str(e)[:120]}"}
    return v, round(time.perf_counter() - t0, 3)


def check(tickers: list[str], settings: dict, years: int = 4, ref: Optional[str] = None) -> dict:
    refs = json.loads(Path(ref).read_text(encoding="utf-8")) if ref else None
    from ..disclosures import sec
    ua = None
    if refs is None:
        ua = sec.user_agent(settings)            # raises NeedsContact: the check needs the user's own contact
    results = {}
    for t in tickers:
        row: dict[str, Any] = {}
        fm._cache.pop(f"yahoo:{t}", None)
        y, row["yahoo_cold_s"] = _timed(lambda: fm._cached(f"yahoo:{t}", lambda: fm.yahoo_annual(t)))
        _, row["yahoo_cached_s"] = _timed(lambda: fm._cached(f"yahoo:{t}", lambda: fm.yahoo_annual(t)))
        if refs is not None:
            sfigs = {k: [{"end": e, "value": float(v)} for e, v in sorted(vals.items())] for k, vals in (refs.get(t) or {}).items()}
            row["sec"] = "reference file"
        else:
            fm._cache.pop(f"sec:{t}", None)
            s, row["sec_cold_s"] = _timed(lambda: fm._cached(f"sec:{t}", lambda: fm.sec_annual(t, settings)))
            _, row["sec_cached_s"] = _timed(lambda: fm._cached(f"sec:{t}", lambda: fm.sec_annual(t, settings)))
            if s is None:
                s = {"error": "no SEC filer"}
            if "error" in s:
                row["sec"] = s["error"]
                sfigs = {}
            else:
                sfigs = {k: f["points"] for k, f in s["figures"].items()}
                row["sec_tags"] = {k: f["tag"] for k, f in s["figures"].items()}
                row["sec_currency"] = s.get("currency")
        if "error" in y:
            row["yahoo"] = y["error"]
            yfigs = {}
        else:
            yfigs = {k: f["points"] for k, f in y["figures"].items()}
            row["yahoo_currency"] = y.get("currency")
        row["figures"] = compare(sfigs, yfigs, years)
        results[t] = row
    summary = {k: {"agree": sum(int(v["figures"][k]["agree"].split("/")[0]) for v in results.values() if v["figures"][k].get("agree")),
                   "of": sum(int(v["figures"][k]["agree"].split("/")[1]) for v in results.values() if v["figures"][k].get("agree"))}
               for k in CHECKED}
    return {"as_of": dt.date.today().isoformat(), "agree_means": "Yahoo within 0.5% of the SEC value for the same fiscal year",
            "summary": summary, "tickers": results, "contact_used": bool(ua)}
