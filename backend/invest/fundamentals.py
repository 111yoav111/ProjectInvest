"""Ten years of a company's yearly figures: revenue, net income, EPS, free cash flow, cash, debt, shares, buybacks.

Sources, per figure (each figure comes whole from ONE source, never a mix of years from two):
- SEC (the source of truth for what a company reported): XBRL "company facts"
  (data.sec.gov/api/xbrl/companyfacts/CIK##########.json), only with the user's own contact from Settings, through
  the SEC gate in disclosures/sec.py. Every value carries the filing it came from (form, accession, filed date).
  Rules: one XBRL tag per figure (the tag with the newest year; never a mix of tags), one unit, and for each period
  the value from the LATEST filing that reported it (restatements and stock splits are then applied as filed).
- Yahoo Finance (its yearly fundamentals series, about 4 years): when there is no contact, when the SEC has no such
  figure, when the SEC's newest year is older than Yahoo's (foreign filers such as TSM file a 20-F months later),
  or when the company has no SEC filer.
Kept in memory for 24 hours (company facts files are large; only the parsed figures are kept). Never on disk.
The phone's port is web/src/local/fundamentals.ts: same rules, same samples (tests/test_fundamentals.py).
"""
from __future__ import annotations

import datetime as dt
import threading
import time
from typing import Any, Optional

TTL = 24 * 3600
YEARS = 10
ANNUAL_FORMS = ("10-K", "10-K/A", "10-KT", "20-F", "20-F/A", "40-F", "40-F/A")

# figure -> (label, kind, candidate tags in order of preference). kind: "flow" (a year's total), "stock" (at year end),
# "per_share" (a year's per-share amount), "shares" (a year's diluted average share count).
FIGURES: dict[str, tuple[str, str, tuple[str, ...]]] = {
    "revenue": ("Revenue", "flow", (
        "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax", "us-gaap:Revenues", "us-gaap:SalesRevenueNet",
        "us-gaap:RevenueFromContractWithCustomerIncludingAssessedTax", "ifrs-full:Revenue")),
    "net_income": ("Net income", "flow", ("us-gaap:NetIncomeLoss", "ifrs-full:ProfitLossAttributableToOwnersOfParent")),
    "eps": ("EPS (diluted)", "per_share", ("us-gaap:EarningsPerShareDiluted", "ifrs-full:DilutedEarningsLossPerShare")),
    "op_cash": ("Operating cash flow", "flow", (
        "us-gaap:NetCashProvidedByUsedInOperatingActivities", "ifrs-full:CashFlowsFromUsedInOperatingActivities")),
    "capex": ("Capital spending", "flow", (
        "us-gaap:PaymentsToAcquirePropertyPlantAndEquipment", "ifrs-full:PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities")),
    "cash": ("Cash", "stock", ("us-gaap:CashAndCashEquivalentsAtCarryingValue", "ifrs-full:CashAndCashEquivalents")),
    # long-term debt due after a year (the part due within a year is another figure; leases and short-term paper are not in it)
    "debt": ("Long-term debt", "stock", ("us-gaap:LongTermDebtNoncurrent", "ifrs-full:NoncurrentPortionOfNoncurrentBorrowings")),
    "shares": ("Shares (diluted)", "shares", (
        "us-gaap:WeightedAverageNumberOfDilutedSharesOutstanding", "ifrs-full:AdjustedWeightedAverageShares")),
    "buybacks": ("Buybacks", "flow", ("us-gaap:PaymentsForRepurchaseOfCommonStock", "ifrs-full:PaymentsToAcquireOrRedeemEntitysShares")),
}
# what the stock page and the advisor get, in this order (op_cash and capex only make free cash flow)
SHOWN = ("revenue", "net_income", "eps", "fcf", "cash", "debt", "shares", "buybacks")
LABELS = {**{k: v[0] for k, v in FIGURES.items()}, "fcf": "Free cash flow"}

# Yahoo's yearly series for each figure (buybacks and capital spending come as negative cash flows)
YAHOO_TYPES = {"revenue": "annualTotalRevenue", "net_income": "annualNetIncome", "eps": "annualDilutedEPS",
               "fcf": "annualFreeCashFlow", "cash": "annualCashAndCashEquivalents", "debt": "annualLongTermDebt",
               "shares": "annualDilutedAverageShares", "buybacks": "annualRepurchaseOfCapitalStock"}
YAHOO_NEG = ("buybacks",)
# Yahoo leaves its "total" revenue empty for many companies: the revenue line under another name is used instead
YAHOO_ALT = {"revenue": "annualOperatingRevenue"}

_lock = threading.Lock()
_cache: dict[str, tuple[float, Any]] = {}


def _days(a: str, b: str) -> int:
    return (dt.date.fromisoformat(b) - dt.date.fromisoformat(a)).days


def _later(x: dict, y: Optional[dict]) -> bool:
    """x was filed after y (the same day: the higher accession number, i.e. the later filing)."""
    return y is None or (x.get("filed", ""), x.get("accn", "")) > (y.get("filed", ""), y.get("accn", ""))


def _annual(facts: list[dict], kind: str, ends: Optional[set[str]]) -> dict[str, dict]:
    """One value per fiscal year end, from yearly reports only, each from the latest filing that reported it."""
    out: dict[str, dict] = {}
    for f in facts:
        if f.get("form") not in ANNUAL_FORMS or not isinstance(f.get("val"), (int, float)) or not f.get("end"):
            continue
        end = f["end"]
        if kind == "stock":
            if f.get("start") or (ends is not None and end not in ends):
                continue
        else:                                           # a whole year: 52 or 53 weeks
            if not f.get("start") or not 350 <= _days(f["start"], end) <= 380:
                continue
        if _later(f, out.get(end)):
            out[end] = f
    return out


def _unit_of(units: dict[str, list], kind: str) -> Optional[str]:
    """The one unit a figure is read in: shares for counts, else the currency with the most yearly facts (a foreign
    filer's own currency, not a 'convenience' USD translation, which covers fewer years)."""
    if kind == "shares":
        return "shares" if "shares" in units else None
    keys = [u for u in units if (u.endswith("/shares") if kind == "per_share" else "/" not in u and u not in ("shares", "pure"))]
    if not keys:
        return None
    return max(keys, key=lambda u: (len([f for f in units[u] if f.get("form") in ANNUAL_FORMS]), u == "USD"))


def _series(facts: dict, key: str, ends: Optional[set[str]]) -> Optional[dict]:
    """The figure from one tag: the candidate with the newest year (then the most years, then the list order)."""
    _, kind, tags = FIGURES[key]
    best = None
    for rank, tag in enumerate(tags):
        ns, name = tag.split(":")
        units = ((facts.get(ns) or {}).get(name) or {}).get("units") or {}
        unit = _unit_of(units, kind)
        if not unit:
            continue
        pts = _annual(units[unit], kind, ends)
        if not pts:
            continue
        score = (max(pts), len(pts), -rank)
        if best is None or score > best[0]:
            best = (score, tag, unit, pts)
    if best is None:
        return None
    _, tag, unit, pts = best
    ends_sorted = sorted(pts)[-YEARS:]
    return {"tag": tag, "unit": unit, "points": [
        {"end": e, "value": float(pts[e]["val"]), "form": pts[e]["form"], "filed": pts[e].get("filed"), "accn": pts[e].get("accn")}
        for e in ends_sorted]}


def _currency(unit: str) -> str:
    return unit.split("/")[0]


def filing_url(cik: int, accn: Optional[str]) -> Optional[str]:
    if not accn:
        return None
    return f"https://www.sec.gov/Archives/edgar/data/{cik}/{accn.replace('-', '')}/{accn}-index.htm"


def parse_companyfacts(doc: dict) -> dict:
    """The SEC's company facts JSON -> {cik, name, currency, figures: {key: {label, source, tag, unit, points}}}.
    A figure whose currency differs from revenue's (or net income's) is left out, never converted."""
    facts = doc.get("facts") or {}
    cik = int(doc.get("cik") or 0)
    out: dict[str, dict] = {}
    for key in ("revenue", "net_income", "eps", "op_cash", "capex", "shares", "buybacks"):
        s = _series(facts, key, None)
        if s:
            out[key] = s
    # year ends = the ends of the yearly income figures; balance sheet values are read at those dates only
    ends = {p["end"] for k in ("revenue", "net_income") if k in out for p in out[k]["points"]}
    for key in ("cash", "debt"):
        s = _series(facts, key, ends or None)
        if s:
            out[key] = s
    base = next((_currency(out[k]["unit"]) for k in ("revenue", "net_income") if k in out), None)
    for k in list(out):
        if FIGURES[k][1] != "shares" and base and _currency(out[k]["unit"]) != base:
            del out[k]
    if "op_cash" in out and "capex" in out:         # free cash flow = operating cash flow - capital spending, same year
        cap = {p["end"]: p for p in out["capex"]["points"]}
        pts = [{**p, "value": p["value"] - cap[p["end"]]["value"]} for p in out["op_cash"]["points"] if p["end"] in cap]
        if pts:
            out["fcf"] = {"tag": f"{out['op_cash']['tag']} - {out['capex']['tag']}", "unit": out["op_cash"]["unit"], "points": pts}
    figures = {}
    for k in SHOWN:
        if k in out:
            s = out[k]
            figures[k] = {"label": LABELS[k], "source": "SEC", "tag": s["tag"], "unit": s["unit"],
                          "points": [{**p, "url": filing_url(cik, p["accn"])} for p in s["points"]]}
    return {"cik": cik, "name": doc.get("entityName"), "currency": base, "figures": figures}


def parse_yahoo(doc: dict) -> dict:
    """Yahoo's fundamentals-timeseries JSON -> the same shape (source "Yahoo"; no filing per value)."""
    res = ((doc or {}).get("timeseries") or {}).get("result") or []
    by_type: dict[str, list] = {}
    for r in res:
        t = ((r.get("meta") or {}).get("type") or [None])[0]
        if t:
            by_type[t] = [x for x in (r.get(t) or []) if x]
    figures: dict[str, dict] = {}
    cur = None
    for k, t in YAHOO_TYPES.items():
        if not by_type.get(t) and by_type.get(YAHOO_ALT.get(k, "")):
            t = YAHOO_ALT[k]
        rows = {}
        for x in by_type.get(t, []):
            v = (x.get("reportedValue") or {}).get("raw")
            if x.get("periodType", "12M") != "12M" or not isinstance(v, (int, float)) or not x.get("asOfDate"):
                continue
            rows[x["asOfDate"]] = (-v if k in YAHOO_NEG else v, x.get("currencyCode"))
        if not rows:
            continue
        ends = sorted(rows)[-YEARS:]
        c = rows[ends[-1]][1]
        if k != "shares":
            if any(rows[e][1] not in (None, c) for e in ends):     # one currency per figure, or the figure is left out
                continue
            cur = cur or c
            if c and cur and c != cur:
                continue
        unit = "shares" if k == "shares" else f"{c}/shares" if k == "eps" else c
        figures[k] = {"label": LABELS[k], "source": "Yahoo", "tag": f"yahoo:{t}", "unit": unit,
                      "points": [{"end": e, "value": float(rows[e][0])} for e in ends]}
    order = {k: i for i, k in enumerate(SHOWN)}
    return {"currency": cur, "figures": dict(sorted(figures.items(), key=lambda kv: order[kv[0]]))}


def merge(sec: Optional[dict], yahoo: Optional[dict]) -> dict:
    """Per figure: the SEC's when it has the figure and its newest year is not older than Yahoo's; else Yahoo's.
    Figures in another currency than the chosen base are left out."""
    sf = (sec or {}).get("figures") or {}
    yf = (yahoo or {}).get("figures") or {}
    base = (sec or {}).get("currency") or (yahoo or {}).get("currency")
    out: dict[str, dict] = {}
    for k in SHOWN:
        s, y = sf.get(k), yf.get(k)
        pick = s
        if s and y and _days(s["points"][-1]["end"], y["points"][-1]["end"]) > 200:    # the SEC is a year behind
            pick = y
        pick = pick or y
        if pick and k != "shares" and base and _currency(pick["unit"]) != base:
            pick = s if pick is y else None
        if pick:
            out[k] = pick
    srcs = sorted({f["source"] for f in out.values()}, key=lambda s: s != "SEC")
    last = max((p.get("filed") or "" for f in out.values() if f["source"] == "SEC" for p in f["points"]), default="") or None
    return {"currency": base, "figures": out, "source": " + ".join(srcs) or None, "last_filed": last}


# --------------------------------------------------------------------------- network (PC)
def _yahoo_doc(ticker: str) -> dict:
    import httpx
    now = int(time.time())
    params = {"symbol": ticker, "type": ",".join([*YAHOO_TYPES.values(), *YAHOO_ALT.values()]), "period1": now - 12 * 366 * 86400, "period2": now + 86400}
    last: Optional[Exception] = None
    for host in ("https://query2.finance.yahoo.com", "https://query1.finance.yahoo.com"):
        try:
            r = httpx.get(f"{host}/ws/fundamentals-timeseries/v1/finance/timeseries/{ticker}", params=params,
                          headers={"User-Agent": "ProjectInvest/1.0"}, timeout=10)
        except httpx.HTTPError as e:
            last = e
            continue
        if r.status_code == 200:
            return r.json()
        last = RuntimeError(f"HTTP {r.status_code}")
    raise ConnectionError(f"Yahoo's yearly figures did not load ({last})")


def yahoo_annual(ticker: str) -> dict:
    return parse_yahoo(_yahoo_doc(ticker))


def sec_annual(ticker: str, settings: dict) -> Optional[dict]:
    """The SEC's figures for this ticker, or None when it has no SEC filer. Raises sec.NeedsContact without a contact."""
    from .disclosures import sec
    ua = sec.user_agent(settings)
    c = sec.cik(ticker, ua)
    if c is None:
        return None
    return parse_companyfacts(sec._get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{c:010d}.json", ua))


def _cached(key: str, fn):
    with _lock:
        hit = _cache.get(key)
    if hit and time.time() - hit[0] < TTL:
        return hit[1]
    v = fn()
    with _lock:
        _cache[key] = (time.time(), v)
        if len(_cache) > 400:                      # bounded: drop the oldest-read half
            for k in list(_cache)[:200]:
                _cache.pop(k, None)
    return v


def annual(ticker: str, settings: dict) -> dict:
    """The stock page's ten years: {ticker, cik, name, currency, source, last_filed, figures, notes, fetched_at}."""
    from .disclosures import sec
    notes: list[str] = []
    s: Optional[dict] = None
    try:
        s = _cached(f"sec:{ticker}", lambda: sec_annual(ticker, settings))
        if s is None:
            notes.append("No SEC filer for this symbol: yearly figures are from Yahoo.")
    except sec.NeedsContact:
        notes.append("Yearly figures are from Yahoo. Add your SEC contact in Settings > Data sources for 10 years from the filings.")
    except Exception as e:                          # the SEC did not answer: Yahoo's years, said plainly
        notes.append(f"The SEC did not answer ({str(e)[:80]}): yearly figures are from Yahoo.")
    y: Optional[dict] = None
    try:
        y = _cached(f"yahoo:{ticker}", lambda: yahoo_annual(ticker))
    except Exception as e:
        if not s:
            raise ConnectionError(f"Yearly figures did not load: {e}")
    m = merge(s, y)
    if not m["figures"]:
        raise KeyError(f"No yearly figures for {ticker}")
    return {"ticker": ticker, "cik": (s or {}).get("cik"), "name": (s or {}).get("name"), **m, "notes": notes,
            "fetched_at": time.time()}
