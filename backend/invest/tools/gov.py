"""Scan area #5 (structured part): US federal contracts awarded to the company,
from USAspending.gov (free, no key).

Congress members' trades and policy/political agenda have no free reliable
API; the skill covers those with web search (see SKILL.md)."""
from __future__ import annotations

import datetime as dt
import re
import time
from typing import Any, Optional

import httpx

from ._util import big, cached, clean

API = "https://api.usaspending.gov/api/v2"
SUFFIXES = r"\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|holdings?|group|n\.?v|s\.?a|ag|llc|lp|the|class [a-z])\b\.?"


def core_name(name: str) -> str:
    """'NVIDIA Corporation' -> 'nvidia', 'Lockheed Martin Corp.' -> 'lockheed martin'."""
    s = re.sub(r"[,&]", " ", name.lower())
    s = re.sub(SUFFIXES, " ", s)
    s = re.sub(r"[^a-z0-9 .-]", " ", s)
    return re.sub(r"\s+", " ", s).strip(" .-")


def fiscal_year(d: dt.date) -> int:
    return d.year + 1 if d.month >= 10 else d.year


def _post(path: str, body: dict) -> dict:
    r = httpx.post(f"{API}{path}", json=body, timeout=60)
    r.raise_for_status()
    return r.json()


def contracts(company_name: str, years: int = 3) -> dict:
    name = core_name(company_name)
    if len(name) < 3:
        raise ValueError(f"Company name too short to search: {company_name!r}")
    key = f"usaspending:{name}:{years}:{dt.date.today().isoformat()}"
    return cached(key, 24 * 3600, lambda: _contracts(name, years))


def _contracts(name: str, years: int) -> dict:
    from concurrent.futures import ThreadPoolExecutor
    today = dt.date.today()
    fy_now = fiscal_year(today)
    base = {"recipient_search_text": [name], "award_type_codes": ["A", "B", "C", "D"]}
    spans = []
    for fy in range(fy_now - years + 1, fy_now + 1):
        spans.append((fy, dt.date(fy - 1, 10, 1), min(dt.date(fy, 9, 30), today)))

    def year_total(span):
        fy, start, end = span
        res = _post("/search/spending_by_category/recipient/", {
            "filters": {**base, "time_period": [{"start_date": start.isoformat(), "end_date": end.isoformat()}]},
            "limit": 10})
        return span, [x for x in res.get("results", []) if name_matches(name, x.get("name", ""))]

    def top_awards():
        return _post("/search/spending_by_award/", {
            "filters": {**base, "time_period": [{"start_date": dt.date(fy_now - 2, 10, 1).isoformat(), "end_date": today.isoformat()}]},
            "fields": ["Award ID", "Recipient Name", "Award Amount", "Awarding Agency", "Start Date", "Description"],
            "sort": "Award Amount", "order": "desc", "limit": 8, "page": 1})

    # USAspending is slow (5-30 s per query): run all queries at once.
    with ThreadPoolExecutor(len(spans) + 1) as ex:
        top_f = ex.submit(top_awards)
        years_res = list(ex.map(year_total, spans))
        top = top_f.result()
    by_year: list[dict[str, Any]] = []
    recipients: dict[str, float] = {}
    for (fy, _start, end), matched in years_res:
        total = sum(x.get("amount") or 0 for x in matched)
        for x in matched:
            recipients[x["name"]] = recipients.get(x["name"], 0) + (x.get("amount") or 0)
        by_year.append({"fiscal_year": fy, "obligated": big(total), "_raw": total,
                        "partial_year": end < dt.date(fy, 9, 30)})
    awards = [{"date": a.get("Start Date"), "agency": a.get("Awarding Agency"), "amount": big(a.get("Award Amount")),
               "what": (a.get("Description") or "")[:90],
               "url": f"https://www.usaspending.gov/award/{a.get('generated_internal_id')}"}
              for a in top.get("results", []) if name_matches(name, a.get("Recipient Name", ""))][:6]
    full = [y for y in by_year if not y["partial_year"]]
    trend = None
    if len(full) >= 2 and full[-2]["_raw"]:
        trend = round(100 * (full[-1]["_raw"] / full[-2]["_raw"] - 1), 1)
    for y in by_year:
        y.pop("_raw")
    return clean({
        "searched_name": name, "matched_recipients": sorted(recipients, key=lambda k: -recipients[k])[:5],
        "by_fiscal_year": by_year, "last_full_year_change_pct": trend, "largest_awards_active_last_2y": awards,
        "note": "Federal prime contracts only (US). Awards listed had spending in the last 2 fiscal years (start date can be older). Check matched_recipients: name search can catch unrelated firms.",
        "sources": ["https://www.usaspending.gov/search"],
    })


def name_matches(core: str, recipient: str) -> bool:
    """Every word of the core name must appear as a word in the recipient name."""
    words = set(re.findall(r"[a-z0-9]+", recipient.lower()))
    return all(w in words for w in re.findall(r"[a-z0-9]+", core))


def lens(country: str | None, industry: str | None = None) -> dict:
    """Which governments' money to look for (scan area 5). Not only the US: the company's home government first
    (stakes, state funds, grants, subsidies, contracts, bailouts, a golden share), then any other government that
    funds or buys from it where it builds or sells (e.g. US CHIPS Act grants to a foreign chip maker's US fabs, EU or
    Japanese subsidies for a plant there). gov_contracts covers US federal prime contracts only."""
    home = country or "the company's home country"
    us = country in (None, "United States")
    return {
        "home": home,
        "look_for": [
            f"{home} government: ownership stakes or state/sovereign funds among the holders, grants, subsidies, tax breaks, "
            "loans or guarantees, government contracts, bailouts, a special (golden) share, state-set prices or licences",
            "other governments where the company builds, sells or raises money: subsidies for its plants (e.g. US CHIPS Act, "
            "EU Chips Act, Japan), defence or infrastructure contracts, export-credit financing, and sanctions or export controls",
        ] + ([] if us else [f"US federal money only if it has US units (gov_contracts above lists US prime contracts by name)"]),
        "note": "Say which government, how much, since when and for what; no government money found is a valid answer (signal n/a or neutral).",
        **({"industry": industry} if industry else {}),
    }


# ---------------------------------------------------------------- the stock page's "Government contracts" section
# Stricter than `contracts` (the advisor's name search): one recipient, chosen by its legal name, and every number
# filtered by that recipient's id, so a firm with a similar name is never added in. Kept in memory only.
UA = "ProjectInvest/1.0 (open-source personal portfolio app)"
SITE = "https://www.usaspending.gov"
CONTRACTS = ["A", "B", "C", "D"]          # definitive contracts, purchase orders, delivery orders, BPA calls
AMBIGUOUS = 0.25                           # a name match in two states, each with at least this share: two firms
DOD_DELAY_DAYS = 90                        # Defense contracts are published 90 days after the action
_mem: dict[str, tuple[float, Any]] = {}
_MEM_TTL = 12 * 3600


def _post_checked(path: str, body: dict) -> dict:
    """POST that fails when USAspending quietly ignores one of our filters (it answers with everyone's money then)."""
    r = httpx.post(f"{API}{path}", json=body, timeout=45, headers={"User-Agent": UA})
    r.raise_for_status()
    d = r.json()
    if any("not used" in str(m) for m in d.get("messages") or []):
        raise ValueError(f"USAspending did not apply a filter on {path}")
    return d


def pick_recipient(company: str, results: list[dict]) -> Optional[dict]:
    """Which USAspending recipient(s) this company is, or None (no recipient with its legal name).

    By parent UEI: the parent records (level P: a parent UEI and all its units, whatever their names) that carry the
    company's legal name. A company can have more than one (its units were linked to a different parent UEI over the
    years); each transaction has one parent, so adding them up counts no dollar twice. With no parent record by that
    name, by name: the unit and stand-alone records (levels C and R) with that legal name. At most 4 records, the
    biggest. Names are compared without their suffixes ("LOCKHEED MARTIN CORP" = "Lockheed Martin Corporation").
    """
    core = core_name(company)
    if len(core) < 3:
        return None
    same = [r for r in results if r.get("uei") and r.get("id") and core_name(r.get("name") or "") == core
            and float(r.get("amount") or 0) > 0]
    money = lambda r: float(r.get("amount") or 0)      # noqa: E731  (the last 12 months)
    for how, levels in (("parent", ("P",)), ("name", ("C", "R"))):
        recs = sorted((r for r in same if r.get("recipient_level") in levels), key=money, reverse=True)[:4]
        if recs:
            top = recs[0]
            return {"how": how, "name": top["name"], "uei": top["uei"], "ids": [r["id"] for r in recs],
                    "ueis": list(dict.fromkeys(r["uei"] for r in recs)), "money": [money(r) for r in recs],
                    "url": f"{SITE}/recipient/{top['id']}/latest"}
    return None


def ambiguous(rec: dict, states: list[Optional[str]]) -> bool:
    """Ambiguous: records with that one name sit in two or more states, each with at least a quarter of the money.
    Two different firms can share a name; one company rarely has two head offices."""
    total = sum(rec["money"]) or 1
    by: dict[str, float] = {}
    for st, m in zip(states, rec["money"]):
        if st:
            by[st] = by.get(st, 0) + m
    return sum(1 for m in by.values() if m >= AMBIGUOUS * total) >= 2


def stock_contracts(company: str, today: Optional[dt.date] = None) -> Optional[dict]:
    """Federal contract money for the stock page, or None when the company has none (or no sure match)."""
    today = today or dt.date.today()
    core = core_name(company or "")
    if len(core) < 3:
        return None
    key = f"{core}|{today.isoformat()}"
    hit = _mem.get(key)
    if hit and time.time() - hit[0] < _MEM_TTL:
        return hit[1]
    val = _stock_contracts(company, today, _post_checked, _get_checked)
    _mem[key] = (time.time(), val)
    return val


def _get_checked(path: str) -> dict:
    r = httpx.get(f"{API}{path}", timeout=45, headers={"User-Agent": UA})
    r.raise_for_status()
    return r.json()


def _stock_contracts(company: str, today: dt.date, post, get) -> Optional[dict]:
    from concurrent.futures import ThreadPoolExecutor
    found = post("/recipient/", {"keyword": core_name(company), "award_type": "contracts", "limit": 50})
    rec = pick_recipient(company, found.get("results") or [])
    if not rec:
        return None
    last_fy = fiscal_year(today) - 1                       # the last fiscal year that has ended
    five = [{"start_date": f"{last_fy - 5}-10-01", "end_date": f"{last_fy}-09-30"}]
    year_ago = today - dt.timedelta(days=365)
    with ThreadPoolExecutor(8) as ex:
        f_states = [ex.submit(get, f"/recipient/{i}/") for i in rec["ids"]] if len(rec["ids"]) > 1 else []
        f_years = [ex.submit(post, "/search/spending_over_time/", {"group": "fiscal_year", "filters": {
            "recipient_id": i, "award_type_codes": CONTRACTS, "time_period": five}}) for i in rec["ids"]]
        f_agencies = [ex.submit(post, "/search/spending_by_category/awarding_agency/", {"filters": {
            "recipient_id": i, "award_type_codes": CONTRACTS, "time_period": five}, "limit": 5}) for i in rec["ids"]]
        # awards cannot be filtered by recipient id: the UEI (unique, 12 characters) finds a parent's and its units' awards
        f_award = ex.submit(post, "/search/spending_by_award/", {
            "filters": {"recipient_search_text": rec["ueis"], "award_type_codes": CONTRACTS,
                        "time_period": [{"start_date": year_ago.isoformat(), "end_date": today.isoformat(), "date_type": "new_awards_only"}]},
            "fields": ["Award ID", "Recipient Name", "Recipient UEI", "Award Amount", "Awarding Agency", "Start Date", "Description", "generated_internal_id"],
            "sort": "Award Amount", "order": "desc", "limit": 1, "page": 1})
        states = [((f.result().get("location") or {}).get("state_code")) for f in f_states]
        years_raw = [f.result() for f in f_years]
        agencies_raw = [f.result() for f in f_agencies]
        award_raw = f_award.result()
    if states and ambiguous(rec, states):
        return None
    return shape_contracts(rec, years_raw, agencies_raw, award_raw, today)


def broken(years: list[dict]) -> bool:
    """A year under a tenth of the biggest, with years of at least half the biggest before AND after it. Real
    contract money does not do that; USAspending's records do when a company's units are filed under another
    parent record for a while (RTX in 2024-25). The page then leaves the yearly bars out rather than show a dip."""
    a = [y["amount"] for y in years]
    mx = max(a)
    return any(a[i] < 0.1 * mx and max(a[:i]) >= 0.5 * mx and max(a[i + 1:]) >= 0.5 * mx for i in range(1, len(a) - 1))


def shape_contracts(rec: dict, years_raw: list[dict], agencies_raw: list[dict], award_raw: dict, today: dt.date) -> Optional[dict]:
    """The answers (one per recipient id) -> the section's numbers (also used by the tests with saved answers)."""
    last_fy = fiscal_year(today) - 1
    got: dict[int, float] = {}
    for ans in years_raw:
        for x in ans.get("results") or []:
            fy = str((x.get("time_period") or {}).get("fiscal_year", ""))
            if fy.isdigit():
                got[int(fy)] = got.get(int(fy), 0.0) + float(x.get("Contract_Obligations") or x.get("aggregated_amount") or 0)
    late = today < dt.date(last_fy, 9, 30) + dt.timedelta(days=DOD_DELAY_DAYS)
    years = [{"fy": fy, "amount": round(got.get(fy, 0.0), 2), **({"still_reported": True} if fy == last_fy and late else {})}
             for fy in range(last_fy - 4, last_fy + 1)]
    if sum(y["amount"] for y in years) <= 0:
        return None
    if broken(years):
        years = None                       # a year that all but vanishes between two big ones: the records, not the money
    ag: dict[str, float] = {}
    for ans in agencies_raw:
        for a in ans.get("results") or []:
            if a.get("name"):
                ag[a["name"]] = ag.get(a["name"], 0.0) + float(a.get("amount") or 0)
    agencies = [{"name": k, "amount": round(v, 2)} for k, v in sorted(ag.items(), key=lambda kv: -kv[1]) if v > 0][:3]
    largest = None
    for a in award_raw.get("results") or []:
        gid = str(a.get("generated_internal_id") or "")
        if float(a.get("Award Amount") or 0) > 0 and re.fullmatch(r"[A-Za-z0-9_.\-]+", gid):
            largest = {"id": a.get("Award ID"), "recipient": a.get("Recipient Name"), "amount": round(float(a["Award Amount"]), 2),
                       "agency": a.get("Awarding Agency"), "start": a.get("Start Date"),
                       "what": " ".join(str(a.get("Description") or "").split())[:140] or None, "url": f"{SITE}/award/{gid}"}
        break
    return {"matched": {**{k: rec[k] for k in ("name", "uei", "how", "url")}, "recipients": len(rec["ids"])}, "years": years, "agencies": agencies, "largest": largest,
            "as_of": today.isoformat(), "source": "USAspending.gov", "source_url": f"{SITE}/search"}
