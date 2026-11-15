"""Advisor tool: officials' and insiders' trades, compact (tokens are time and money).

Asks the running app first (its memory already holds the filings it read), and
reads the official sources directly when the app is not running.
Rows are short lists, not dicts: [date, person, B/S, stock, amount range, owner, late_days].
"""
from __future__ import annotations

import datetime as dt
import os
from typing import Any, Optional


def _api(path: str, params: dict, timeout: float = 240.0) -> Optional[Any]:
    """The running app's answer, or None if it is not running."""
    import httpx
    port = os.environ.get("INVEST_PORT", "8765")
    h = {"X-Invest-Token": os.environ["INVEST_API_TOKEN"]} if os.environ.get("INVEST_API_TOKEN") else {}
    try:
        r = httpx.get(f"http://127.0.0.1:{port}{path}", params=params, headers=h, timeout=timeout)
    except httpx.HTTPError:
        return None
    if r.status_code != 200:
        raise ValueError(f"app answered {r.status_code}: {r.text[:200]}")
    return r.json()


def _wait(path: str, params: dict, direct) -> Any:
    """App first; if it is still reading the year, wait for it; without an app, read directly."""
    import time
    for _ in range(60):
        j = _api(path, params)
        if j is None:
            return direct()
        if not (isinstance(j, dict) and j.get("partial")):       # the app is still reading reports: wait for the full set
            return j
        time.sleep(4)
    raise ValueError("the app is still reading the filings; try again in a minute")


def _amt(t: dict) -> str:
    lo, hi = t.get("amount_min"), t.get("amount_max")
    k = lambda v: f"{round(v / 1e6, 2):g}M" if v >= 1e6 else f"{round(v / 1e3):g}K" if v >= 1e3 else str(v)      # noqa: E731
    over = str(t.get("amount") or "").lower().startswith("over")
    return f"{k(lo)}-{k(hi)}" if lo and hi else (f"over {k(lo)}" if lo and over else f"{k(lo)}" if lo else t.get("amount") or "?")


def _rows(trades: list[dict], limit: int) -> list[list]:
    side = {"buy": "B", "sell": "S", "sell (partial)": "S-part", "exchange": "X"}
    return [[t["date"], t["name"], side.get(t["tx"], t["tx"]), t.get("ticker") or t["asset"][:40], _amt(t),
             t.get("owner") if t.get("owner") != "self" else "", t.get("late_days") or ""] for t in trades[:limit]]


def _years(arg: Optional[str]) -> list[int]:
    y = dt.date.today().year
    return [int(x) for x in arg.split(",")] if arg else [y, y - 1]


def _direct_setup(service) -> None:
    """No app running: use the saved Data sources choices, and read the executive branch too."""
    try:
        from .. import config
        from ..db import DB
        from ..settings import get_settings
        service.use_settings(get_settings(DB(config.db_path())))
    except Exception:
        pass
    service.exec_data(wait=True)


def run(action: str, arg: Optional[str], years: Optional[str], limit: int = 40) -> dict:
    from ..disclosures import service
    yrs = _years(years)
    if len(yrs) == 1:
        yrs.append(yrs[0] - 1)                     # ticker pages always look at two years
    legend = "rows: [trade date, member, B=buy S=sell, stock, amount range USD, owner (blank=self), days late if over the 45-day limit]"
    if action == "overview":
        o = _wait("/api/insiders/overview", {"year": yrs[0]}, lambda: (service.house_year(yrs[0], wait=True), service.overview(yrs[0]))[1])
        return {"source": o["source"], "year": o["year"], "totals": o["totals"], "filings_read": o["read"], "scanned_paper_not_read": len(o["scanned_paper"]),
                "most_active": [[m["name"], m["district"], m["trades"], m["buys"], m["sells"], m["tickers"]] for m in o["members"][:15]],
                "most_active_cols": "[member, district, trades, buys, sells, top tickers]",
                "most_traded": [[s["ticker"], s["buys"], s["sells"], s["people"]] for s in o["stocks"][:20]],
                "most_traded_cols": "[ticker, buys, sells, members]",
                "last_90_days": {"bought_by_several": [[r["ticker"], r["people"], r["other_side"], r["last"]] for r in o["signals"]["bought_by_several"]],
                                 "sold_by_several": [[r["ticker"], r["people"], r["other_side"], r["last"]] for r in o["signals"]["sold_by_several"]],
                                 "cols": "[ticker, members on this side, members on the other side, last trade]"},
                "newest_report_filed": o.get("newest_report"), "just_reported": _rows(o["latest"], limit), "legend": legend,
                "senate_included": "Senate" in (o.get("chambers") or []), "senate_error": o.get("senate_error")}
    if action == "person":
        out = {"query": arg, "legend": legend, "years": {}}
        for y in (yrs if years is None or "," in years else yrs[:1]):
            p = _wait("/api/insiders/person", {"name": arg, "year": y}, lambda y=y: (_direct_setup(service), service.house_year(y, wait=True), service.person(arg, y))[2])
            out["years"][y] = {"matches": p["matches"], "trades": len(p["trades"]),
                               "by_stock": [[b["stock"], b["buys"], b["sells"], _amt({"amount_min": b["min_total"]})] for b in p["by_stock"][:20]],
                               "rows": _rows(p["trades"], limit), "sources": sorted({t["source"] for t in p["trades"]})[:12],
                               "scanned_paper_not_read": [s["source"] for s in p["scanned_paper"]]}
        out["by_stock_cols"] = "[stock, buys, sells, total of the lower bounds of the ranges]"
        return out
    if action == "ticker":
        s = (arg or "").upper()
        t = _wait(f"/api/insiders/company/{s}", {"year": yrs[0]}, lambda: (_direct_setup(service), service.house_year(yrs[0], wait=True), service.house_year(yrs[1], wait=True), service.company(s, yrs[0]))[3])
        ins = t.get("insider_trades") or []
        decisions = [r for r in ins if r["kind"] in ("buy", "sell")]
        return {"ticker": s, "name": t.get("name"), "legend": legend,
                "officials": {"people": [[p["name"], p["district"], p["buys"], p["sells"], p["last"]] for p in t["officials"]["people"][:20]],
                              "people_cols": "[member, district, buys, sells, last trade]", "rows": _rows(t["officials"]["trades"], limit),
                              "still_loading": t["officials"].get("loading")},
                "insiders": {"summary": t.get("insider_summary"), "note": "Only buy/sell are open-market decisions; awards, option exercises, gifts and tax withholding are pay or paperwork.",
                             "rows": [[r["date"], r["name"], r["role"], r["kind"], r["shares"], r["value"]] for r in decisions[:limit]],
                             "rows_cols": "[date, insider, role, buy/sell, shares, value USD]"},
                "top_institutions": [[h["holder"], h["pct"], h["change_pct"], h["reported"]] for h in (t.get("institutions") or [])[:8]],
                "top_institutions_cols": "[holder, share of company, change since last report, report date]",
                "uk_mps_holding": [[h["name"], h["party"], h["company"], h["since"]] for h in t.get("uk") or []],
                "sources": t.get("sources"), "gaps": t.get("gaps")}
    if action == "uk":
        u = _wait("/api/insiders/uk", {"company": arg} if arg else {}, lambda: service.uk_holdings(arg, wait=True))
        return {"source": u["source"], "note": u["note"], "holdings": [[h["name"], h["party"], h["company"], h["since"], h["held_for"] or ""] for h in u["holdings"][:limit * 3]],
                "cols": "[MP, party, company, holding since, held for (blank=self)]", "count": len(u["holdings"])}
    if action == "executive":
        e = _wait("/api/insiders/executive", {"name": arg} if arg else {}, lambda: (service.exec_data(wait=True), service.executive(arg))[1])
        return {"source": e["source"], "note": e["note"], "totals": e["totals"],
                "people": [[p["name"], p["title"], p["agency"], p["buys"], p["sells"], p["last"]] for p in e["people"][:20]],
                "people_cols": "[official, title, agency, buys, sells, last trade]", "rows": _rows(e["trades"], limit),
                "legend": "rows: [trade date, official, B=buy S=sell, asset, amount range USD, owner (not stated on the 278-T), blank]",
                "scanned_not_read": [[s["name"], s["filed"], s["source"]] for s in e["scanned"][:10]],
                "on_request_only": [[r["name"], r["title"], r["filed"]] for r in e["on_request"][:15]]}
    if action == "eu":
        if not arg:
            raise ValueError("eu needs a name: officials eu NAME")
        u = _api("/api/insiders/eu", {"name": arg}) or service.eu_members(arg)
        return {"source": u["source"], "note": u["note"], "blocked": u["blocked"],
                "members": [{"name": m["name"], "country": m["country"], "group": m["group"], "page": m["page"],
                             "declared": (m.get("declaration") or {}).get("declared"),
                             "holdings_as_written": (m.get("declaration") or {}).get("holdings"),
                             "paid_work": (m.get("declaration") or {}).get("paid_work"), "boards": ((m.get("declaration") or {}).get("boards") or [])[:8],
                             "declarations": [d["url"] for d in m.get("links") or []][:2],
                             "error": m.get("error")} for m in u["members"]]}
    raise ValueError("action must be overview | person NAME | ticker TICKER | uk [COMPANY] | executive [NAME] | eu NAME")
