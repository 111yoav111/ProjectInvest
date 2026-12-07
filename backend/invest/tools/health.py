"""`health`: dilution, quality (Piotroski F) and solvency from ONE SEC company-facts file (as filed in 10-Ks), through
the SEC gate with the user's own contact. Labels come from tools/signals.py. Kept in memory only.

  python -m invest.tools health NVDA
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Optional

from . import signals as S
from ._util import big, clean

# figure -> (kind, us-gaap tags in order of preference). kind: flow (a year's total), stock (at year end), shares.
TAGS: dict[str, tuple[str, tuple[str, ...]]] = {
    "ni": ("flow", ("NetIncomeLoss", "ProfitLoss")),
    "cfo": ("flow", ("NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations")),
    "capex": ("flow", ("PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets")),
    "rev": ("flow", ("RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet",
                     "RevenueFromContractWithCustomerIncludingAssessedTax")),
    "gp": ("flow", ("GrossProfit",)),
    "cogs": ("flow", ("CostOfRevenue", "CostOfGoodsAndServicesSold")),
    "ebit": ("flow", ("OperatingIncomeLoss",)),
    "interest": ("flow", ("InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt")),
    "shares": ("shares", ("WeightedAverageNumberOfDilutedSharesOutstanding",)),
    "acq": ("flow", ("PaymentsToAcquireBusinessesNetOfCashAcquired",)),
    "acq_stock": ("flow", ("StockIssuedDuringPeriodValueAcquisitions",)),
    "assets": ("stock", ("Assets",)),
    "ca": ("stock", ("AssetsCurrent",)),
    "cl": ("stock", ("LiabilitiesCurrent",)),
    "tl": ("stock", ("Liabilities",)),
    "eq": ("stock", ("StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest")),
    "re": ("stock", ("RetainedEarningsAccumulatedDeficit",)),
    "ltd": ("stock", ("LongTermDebtNoncurrent", "LongTermDebt")),
    "cash": ("stock", ("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents")),
    "due1": ("stock", ("LongTermDebtMaturitiesRepaymentsOfPrincipalInNextTwelveMonths",)),
    "due2": ("stock", ("LongTermDebtMaturitiesRepaymentsOfPrincipalInYearTwo",)),
}
MNA_SHARE = 0.05          # an acquisition paid (cash or stock) worth >= 5% of total assets makes an "M&A year"


def _series(gaap: dict, kind: str, tags: tuple[str, ...], ends: Optional[set[str]]) -> dict[str, dict]:
    """{fiscal year end: fact} from the tag with the newest year (one tag per figure, never a mix)."""
    from .. import fundamentals as fm
    best: Optional[tuple] = None
    for rank, tag in enumerate(tags):
        units = (gaap.get(tag) or {}).get("units") or {}
        unit = fm._unit_of(units, "shares" if kind == "shares" else "flow")
        if not unit:
            continue
        pts = fm._annual(units[unit], "stock" if kind == "stock" else "flow", ends)
        if pts and (best is None or (max(pts), len(pts), -rank) > best[0]):
            best = ((max(pts), len(pts), -rank), pts)
    return best[1] if best else {}


def years(doc: dict) -> tuple[list[str], dict[str, dict[str, float]], dict[str, str]]:
    """Company facts JSON -> (fiscal year ends oldest first, {end: {figure: value}}, {end: accession})."""
    gaap = (doc.get("facts") or {}).get("us-gaap") or {}
    flows = {k: _series(gaap, kind, tags, None) for k, (kind, tags) in TAGS.items() if kind != "stock"}
    ends = set(flows["ni"]) | set(flows["rev"])
    stocks = {k: _series(gaap, kind, tags, ends) for k, (kind, tags) in TAGS.items() if kind == "stock"}
    by: dict[str, dict[str, float]] = {}
    accn: dict[str, str] = {}
    for k, pts in {**flows, **stocks}.items():
        for e, f in pts.items():
            if e in ends:
                by.setdefault(e, {})[k] = float(f["val"])
                if k == "ni" and f.get("accn"):
                    accn[e] = f["accn"]
    for v in by.values():
        if "gp" not in v and "rev" in v and "cogs" in v:
            v["gp"] = v["rev"] - v["cogs"]
        if "tl" not in v and "assets" in v and "eq" in v:
            v["tl"] = v["assets"] - v["eq"]
        if "cfo" in v and "capex" in v:
            v["fcf"] = v["cfo"] - v["capex"]
        if "due1" in v and "due2" in v:
            v["due2y"] = v["due1"] + v["due2"]
    return sorted(by), by, accn


def judge(doc: dict, sic: Optional[int], mcap: Optional[float] = None) -> dict:
    """The three labels from a company facts document (pure: tests feed samples)."""
    ends, by, accn = years(doc)
    if len(ends) < 2:
        none = S.sig(S.NONE, "fewer than 2 fiscal years filed")
        return {"dil": none, "qual": none, "solv": none}
    cur, prev = by[ends[-1]], by[ends[-2]]
    fy = ends[-1]
    mna = []
    for e in ends:
        v = by[e]
        assets = v.get("assets") or by.get(ends[max(0, ends.index(e) - 1)], {}).get("assets")
        paid = (v.get("acq") or 0) + (v.get("acq_stock") or 0)
        if assets and paid >= MNA_SHARE * assets:
            mna.append(e[:4])
    shares = [(e, by[e]["shares"]) for e in ends if by[e].get("shares")]
    financial = sic is not None and 6000 <= sic <= 6999
    x = {**cur, "mve": mcap, "due2": cur.get("due2y")}
    return {"fy": fy, "dil": S.dilution(shares, mna, fy), "qual": S.piotroski(cur, prev, financial, fy),
            "solv": S.solvency(x, sic, fy), "fcf": cur.get("fcf"), "accn": accn.get(fy)}


def health(ticker: str, settings: Optional[dict] = None, mcap: Optional[float] = None) -> dict:
    from ..disclosures import sec
    from . import edgar
    try:
        ua = edgar.ua(settings)
    except sec.NeedsContact:
        n = edgar.needs_contact("health")
        return {"t": ticker, "dil": n, "qual": n, "solv": n, "needs": "SEC contact (Settings > Data sources)"}
    c, sub = edgar.submissions(ticker, ua)
    if c is None:
        n = S.sig(S.NONE, "no SEC filer (non-US listing)")
        return {"t": ticker, "dil": n, "qual": n, "solv": n}
    doc = sec._get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{c:010d}.json", ua)
    j = judge(doc, edgar.sic(sub), mcap)
    from ..fundamentals import filing_url
    return clean({"t": ticker, "fy": j.get("fy"), "sic": edgar.sic(sub), "dil": j["dil"], "qual": j["qual"], "solv": j["solv"],
                  "fcf": big(j.get("fcf")), "_fcf": j.get("fcf"),
                  "src": [f"https://data.sec.gov/api/xbrl/companyfacts/CIK{c:010d}.json", filing_url(c, j.get("accn"))]})


def today() -> dt.date:
    from .fresh import _ny
    return _ny().date()


def run(ticker: str, settings: Optional[dict] = None, mcap: Optional[float] = None) -> dict[str, Any]:
    """`health` and `redflags` together (they share the SEC filing list; redflags needs health's free cash flow)."""
    from concurrent.futures import ThreadPoolExecutor
    from . import redflags
    with ThreadPoolExecutor(1) as ex:       # the company facts (a large file) load while redflags reads the 8-Ks
        h = ex.submit(health, ticker, settings, mcap)
        rf = redflags.redflags(ticker, settings, lambda: h.result().get("_fcf"))
        return {"health": h.result(), "redflags": rf}
