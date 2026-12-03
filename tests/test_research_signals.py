"""The research signals (council decision with its amendments): every labelling rule fires bull, bear and none on
sample data, and the tools read their sources' shapes. Offline; every date comes from the samples, never today."""
from __future__ import annotations

import datetime as dt
import json

import numpy as np
import pandas as pd
import pytest

from invest.tools import health, insider_sig, redflags, signals as S, street, tape

TODAY = dt.date(2026, 6, 15)          # the samples' "today"; nothing here reads the clock
CONTACT = {"sources": {"sec_contact_name": "Test", "sec_contact_email": "test@example.org"}}


def label(s):
    return s["l"]


def words_ok(s):
    return len(s["k"].split()) <= 12


# --------------------------------------------------------------------------- format
def test_signal_format_and_compact_none():
    s = S.sig("bull", "one two three", "2026-01-02")
    assert s == {"l": "bull", "k": "one two three", "asof": "2026-01-02"}
    assert len(S.sig("none", " ".join(["w"] * 20))["k"].split()) == 12
    assert S.compact(S.sig("none", "nothing fired", "2026-01-02")) == {"k": "nothing fired"}
    assert S.compact(s) == s
    assert [S.majority(x) for x in (["bull", "bull", "bear"], ["bear", None], ["bull", "bear"], [None, "none"])] == \
        ["bull", "bear", "mixed", "none"]


# --------------------------------------------------------------------------- 1 dilution
def shares(vals, start=2022):
    return [(f"{start + i}-12-31", v) for i, v in enumerate(vals)]


def test_dilution_bull_bear_none_and_ma_year():
    assert label(S.dilution(shares([100, 98, 96, 93]))) == "bull"            # -2.4%/yr
    assert label(S.dilution(shares([100, 103, 106, 110]))) == "bear"         # +3.2%/yr
    assert label(S.dilution(shares([100, 100, 101, 101]))) == "none"
    assert "M&A" in S.dilution(shares([100, 103, 106, 110]), ["2024"])["k"]
    assert label(S.dilution(shares([100, 101]))) == "none"
    s = S.dilution(shares([100, 98, 96, 93]))
    assert words_ok(s) and "-2.4%/yr" in s["k"] and s["asof"] == "2025-12-31"


def test_dilution_is_split_adjusted():
    # a 4:1 split in 2024: 100 -> 99 -> 392 (=98 x 4) -> 380 is a fall of 1.6% a year, not dilution
    s = S.dilution(shares([100, 99, 392, 380]))
    assert s["l"] == "none" and "split-adjusted" in s["k"]
    pts, splits = S.split_adjust(shares([1000, 990, 98, 97]))      # 1:10 reverse split
    assert splits == ["2024"] and round(pts[0][1]) == 100


# --------------------------------------------------------------------------- 2 quality (Piotroski)
GOOD_PREV = {"ni": 80, "assets": 1000, "cfo": 90, "ltd": 300, "ca": 400, "cl": 200, "shares": 100, "rev": 900, "gp": 360}
GOOD_CUR = {"ni": 120, "assets": 1050, "cfo": 160, "ltd": 250, "ca": 500, "cl": 200, "shares": 98, "rev": 1100, "gp": 470}
BAD_CUR = {"ni": -50, "assets": 1050, "cfo": -60, "ltd": 400, "ca": 300, "cl": 250, "shares": 110, "rev": 800, "gp": 280}


def test_piotroski_bull_bear_none():
    good = S.piotroski(GOOD_CUR, GOOD_PREV)
    assert good["l"] == "bull" and good["f"] == 9 and good["k"] == "Piotroski F 9/9 (9/9 testable)"
    bad = S.piotroski(BAD_CUR, GOOD_PREV)
    assert bad["l"] == "bear" and bad["f"] <= 3
    mid = S.piotroski({**GOOD_CUR, "ni": -1, "cfo": -2, "shares": 120}, GOOD_PREV)
    assert mid["l"] == "none" and 4 <= mid["f"] <= 6
    few = S.piotroski({"ni": 1, "assets": 10, "cfo": 2}, {"ni": 1, "assets": 10})
    assert few["l"] == "none" and "testable" in few["k"]
    assert "financial" in S.piotroski(GOOD_CUR, GOOD_PREV, financial=True)["k"]


# --------------------------------------------------------------------------- 3 solvency
HEALTHY = {"ebit": 200, "interest": 10, "ca": 500, "cl": 200, "re": 400, "assets": 1000, "tl": 400, "eq": 600,
           "rev": 900, "mve": 2000, "due2": 50, "cash": 300, "fcf": 100}


def test_solvency_bear_on_each_test_and_none_otherwise():
    assert label(S.solvency(HEALTHY, 3600)) == "none" and "no distress" in S.solvency(HEALTHY, 3600)["k"]
    assert "coverage 1.2x" in S.solvency({**HEALTHY, "ebit": 12}, 7370)["k"]
    assert label(S.solvency({**HEALTHY, "ebit": 12}, 7370)) == "bear"
    weak = {**HEALTHY, "re": -900, "ebit": 30, "interest": 1, "ca": 210, "mve": 100, "rev": 200}
    z = S.solvency(weak, 3600)                                       # a manufacturer: Altman Z < 1.8
    assert z["l"] == "bear" and "Altman Z" in z["k"]
    z2 = S.solvency({**weak, "eq": 50}, 7370)                        # a non-manufacturer: Z'' < 1.1
    assert z2["l"] == "bear" and "Z''" in z2["k"]
    due = S.solvency({**HEALTHY, "due2": 900, "fcf": 50}, 7370)
    assert due["l"] == "bear" and "debt due" in due["k"]
    assert "financial" in S.solvency(HEALTHY, 6021)["k"]
    assert S.solvency({}, 7370)["k"] == "solvency not testable from filings"
    assert all(words_ok(x) for x in (z, z2, due))


# --------------------------------------------------------------------------- 4 red flags, 5 offerings, lock-up
def f(form, filed, items=None):
    return {"form": form, "filed": filed, "items": items}


def test_red_flags_severe_bear_and_none():
    s = S.red_flags([f("8-K", "2025-03-01", "4.02,9.01")], TODAY)
    assert s["l"] == "bear" and s.get("sev") == 1 and "4.02" in s["k"] and words_ok(s)
    assert S.red_flags([f("NT 10-K", "2024-08-01")], TODAY).get("sev") == 1
    assert S.red_flags([f("8-K", "2024-01-02", "4.02")], TODAY)["l"] == "none"       # older than 24 months
    assert S.red_flags([], TODAY, going_concern={"filed": "2026-02-20"}).get("sev") == 1
    aud = S.red_flags([], TODAY, auditor_bad={"filed": "2026-01-10", "why": "auditor resigned or declined"})
    assert aud["l"] == "bear" and "sev" not in aud
    assert S.red_flags([], TODAY, exits=[{"filed": "2025-09-01", "who": "CFO"}])["l"] == "bear"
    assert S.red_flags([], TODAY, exits=[{"filed": "2025-03-01", "who": "CFO"}])["l"] == "none"    # over 12 months
    assert S.red_flags([f("8-K", "2026-05-01", "2.02,9.01")], TODAY)["l"] == "none"


def test_offerings_bear_only_while_burning_cash():
    rows = [f("424B5", "2026-02-01")]
    assert S.offerings(rows, TODAY, -5e6)["l"] == "bear"
    assert S.offerings(rows, TODAY, 5e6)["l"] == "none"
    assert "unknown" in S.offerings(rows, TODAY, None)["k"]
    assert S.offerings([f("8-K", "2026-01-15", "3.02")], TODAY, -1)["l"] == "bear"
    assert S.offerings([f("S-1", "2026-01-15")], TODAY, -1, public_since="2020-05-01")["l"] == "bear"
    assert S.offerings([f("S-1", "2026-01-15")], TODAY, -1, public_since=None)["l"] == "none"      # the IPO itself
    assert S.offerings([f("S-3", "2026-01-15")], TODAY, -1)["k"] == "S-3 shelf on file: capacity only"
    assert S.offerings([f("424B5", "2025-01-15")], TODAY, -1)["l"] == "none"                         # over 12 months


def test_lockup_bear_within_30_days():
    assert S.lockup("2025-12-20", 180, TODAY)["l"] == "bear"                 # ends 2026-06-18
    assert S.lockup("2025-10-01", 180, TODAY)["l"] == "none"                 # ended 2026-03-30
    assert S.lockup("2023-10-01", 180, TODAY)["k"] == "no IPO in 2 years"
    assert "not found" in S.lockup("2025-12-20", None, TODAY)["k"]


def test_filing_text_rules():
    assert redflags.auditor_change("Deloitte resigned as the independent registered public accounting firm.")
    assert redflags.auditor_change("KPMG declined to stand for re-election.")
    plain = ("The Audit Committee dismissed EY and engaged PwC. During the two most recent fiscal years there were no "
             "disagreements with EY and there were no reportable events.")
    assert redflags.auditor_change(plain) is None
    assert "disagreement" in redflags.auditor_change("There was a disagreement with the former auditor on revenue recognition.")
    assert redflags.officer_exit("Jane Doe, Chief Financial Officer, resigned effective May 1.") == "CFO"
    assert redflags.officer_exit("Jane Doe, Chief Financial Officer, resigned. John Roe was appointed as interim CFO.") is None
    assert redflags.officer_exit("The board elected a new director.") is None
    assert redflags.going_concern("These conditions raise substantial doubt about the Company's ability to continue as a going concern.")
    assert not redflags.going_concern("If we cannot raise capital, this could raise substantial doubt about our ability to continue as a going concern.")
    assert redflags.lockup_days("we agreed not to sell for 180 days after the date of this prospectus ... 180 days after the date of this prospectus") == 180


# --------------------------------------------------------------------------- 6 revisions, 7 dispersion
def test_revisions_bull_bear_none():
    assert S.revisions(2.06, 2.0, 6, 2, 30)["l"] == "bull"           # +3.0%, up 6 >= 2 x down 2
    assert S.revisions(2.06, 2.0, 3, 2, 30)["l"] == "none"           # revisions not 2:1
    assert S.revisions(1.90, 2.0, 0, 5, 30)["l"] == "bear"
    assert S.revisions(1.90, 2.0, 0, 0, 30)["l"] == "none"           # needs at least one down
    assert S.revisions(2.5, 2.0, 5, 0, 2)["k"] == "fewer than 3 analysts"
    assert S.revisions(-0.8, -1.0, 4, 1, 10)["l"] == "bull"          # a smaller loss is an upward revision
    assert words_ok(S.revisions(2.06, 2.0, 6, 2, 30))


def test_dispersion_bear_and_none():
    assert S.dispersion(350, 140, 236, 64)["l"] == "bear"            # 0.89x mean
    assert S.dispersion(300, 200, 250, 64)["l"] == "none"
    assert S.dispersion(350, 140, 236, 4)["l"] == "none"             # fewer than 5 analysts


def test_street_reads_yahoo_frames():
    trend = pd.DataFrame({"current": [1.0, 1.1, 4.0, 5.2], "90daysAgo": [1.0, 1.0, 3.9, 5.0]}, index=["0q", "+1q", "0y", "+1y"])
    revs = pd.DataFrame({"upLast30days": [1, 1, 5, 8], "downLast30days": [0, 0, 1, 2]}, index=["0q", "+1q", "0y", "+1y"])
    est = pd.DataFrame({"numberOfAnalysts": [40, 40, 50, 45]}, index=["0q", "+1q", "0y", "+1y"])
    j = street.judge(trend, revs, est, {"high": 352.0, "low": 140.0, "mean": 236.4}, 64, "2026-06-15")
    assert j["rev"]["l"] == "bull" and j["disp"]["l"] == "bear" and j["rev"]["asof"] == "2026-06-15"
    assert street.judge(None, None, None, {}, None)["rev"]["l"] == "none"


# --------------------------------------------------------------------------- 8 trend, 9 earnings, 10 short interest
def test_trend_majority_of_three():
    assert S.trend(14, 0.97, False)["l"] == "bull"
    assert S.trend(-15, 0.65, None)["l"] == "bear"
    assert S.trend(-15, 0.9, True)["l"] == "bear"                    # momentum + residual volatility
    assert S.trend(14, 0.65, False)["l"] == "none"
    assert S.trend(None, None, None)["k"] == "not enough price history"
    assert words_ok(S.trend(-15, 0.65, True))


def test_earnings_reaction_labels():
    assert S.earnings_reaction(2.1, 5, 50e9, "2026-05-20")["l"] == "bull"
    assert S.earnings_reaction(-1.7, 5, 50e9)["l"] == "bear"
    assert S.earnings_reaction(0.4, 5, 50e9)["l"] == "none"
    assert S.earnings_reaction(3.0, 61, 50e9)["l"] == "none"          # over 60 trading days
    big = S.earnings_reaction(2.1, 5, 3e12)
    assert big["l"] == "bull" and big.get("weak") == 1 and "weak" in big["k"]


def test_short_interest_labels():
    assert S.short_interest([("2026-04-15", 6.0), ("2026-04-30", 7.5), ("2026-05-15", 8.2)])["l"] == "bear"
    assert S.short_interest([("2026-04-15", 2.0), ("2026-04-30", 1.4), ("2026-05-15", 1.1)])["l"] == "bull"
    assert S.short_interest([("2026-04-15", 8.0), ("2026-04-30", 7.5), ("2026-05-15", 8.2)])["l"] == "none"
    assert S.short_interest([("2026-05-15", 9.0)])["l"] == "none"


def _walk(n, seed, start="2024-01-01", drift=0.0, vol=0.01):
    rng = np.random.default_rng(seed)
    idx = pd.bdate_range(start, periods=n)
    return pd.Series(100 * np.exp(np.cumsum(drift + vol * rng.standard_normal(n))), index=idx)


def test_trend_inputs_from_bars():
    up = _walk(300, 1, drift=0.003)
    assert tape.momentum_12_1(up) > 0.3 and 0.9 <= tape.to_high(up) <= 1.0
    assert tape.momentum_12_1(up.iloc[:200]) is None


def test_residual_vol_decile_needs_a_panel():
    rng = np.random.default_rng(3)
    idx = pd.bdate_range("2026-01-01", periods=80)
    mkt = rng.standard_normal(80) * 0.01
    panel = pd.DataFrame({f"S{i}": 100 * np.exp(np.cumsum(mkt + rng.standard_normal(80) * 0.005)) for i in range(150)}, index=idx)
    wild = pd.Series(100 * np.exp(np.cumsum(mkt + rng.standard_normal(80) * 0.05)), index=idx)
    calm = pd.Series(100 * np.exp(np.cumsum(mkt + rng.standard_normal(80) * 0.001)), index=idx)
    assert tape.resid_top_decile(panel, wild) is True and tape.resid_top_decile(panel, calm) is False
    assert tape.resid_top_decile(None, wild) is None and tape.resid_top_decile(panel.iloc[:, :20], wild) is None


def test_earnings_day0_and_reaction():
    sessions = pd.bdate_range("2026-05-18", periods=10)
    # accepted 16:20 New York time (20:20 UTC) on Wed 2026-05-20: day 0 is Thursday
    assert str(tape.day0("2026-05-20T20:20:00.000Z", sessions))[:10] == "2026-05-21"
    assert str(tape.day0("2026-05-20T12:00:00.000Z", sessions))[:10] == "2026-05-20"     # 08:00 ET: same day
    px, bench = _walk(400, 5), _walk(400, 6)
    d0 = px.index[350]
    px.iloc[350:] *= 1.12                                             # a 12% jump on day 0
    z, since = tape.reaction(px, bench, d0)
    assert z > 1.5 and since == 49
    assert S.earnings_reaction(z, since, 1e9)["l"] == "bull"


def test_finra_files_parse_and_settlement_days():
    text = ('"accountingYearMonthNumber"|"symbolCode"|"issueName"|"currentShortPositionQuantity"|"daysToCoverQuantity"\n'
            '"20260515"|"ZZZ"|"Zed Inc"|"5050890"|"7.57"\n"20260515"|"BRK.B"|"Berkshire"|"100"|""\n')
    assert tape.parse_finra(text) == {"ZZZ": [7.57, 5050890]}
    groups = tape.settlement_days(dt.date(2026, 6, 15))
    assert groups[0][0] == dt.date(2026, 5, 29)                     # May 31 is a Sunday, Jun 15 is too new
    assert all(d.weekday() < 5 for g in groups for d in g)


def test_short_series_reads_each_settlement_file_once(tmp_path, monkeypatch):
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    files = {"20260529": 8.2, "20260515": 7.5, "20260430": 6.0}
    calls = []

    class R:
        def __init__(self, code, text=""):
            self.status_code, self.text = code, text

        def raise_for_status(self):
            pass

    def get(url, **kw):
        d = url.rsplit("shrt", 1)[1][:8]
        calls.append(d)
        if d not in files:
            return R(404)
        return R(200, f"symbolCode|daysToCoverQuantity|currentShortPositionQuantity\nZZZ|{files[d]}|1000\n")
    import httpx
    monkeypatch.setattr(httpx, "get", get)
    s = tape.short_series("ZZZ", dt.date(2026, 6, 15))
    assert s == [("2026-04-30", 6.0), ("2026-05-15", 7.5), ("2026-05-29", 8.2)]
    assert S.short_interest(s)["l"] == "bear"
    n = len(calls)
    assert tape.short_series("ZZZ", dt.date(2026, 6, 15)) == s and len(calls) == n     # cached: no new request


# --------------------------------------------------------------------------- insiders (Cohen, Malloy & Pomorski)
def tr(owner, code, value, date, planned=False):
    return {"owner": owner, "code": code, "value": value, "date": date, "planned_10b5_1": planned}


def test_insiders_bull_bear_none():
    buys = [tr("A", "P", 150_000, "2026-05-01"), tr("B", "P", 120_000, "2026-06-01")]
    assert S.insiders(buys, set(), TODAY)["l"] == "bull"
    assert S.insiders(buys, {"B"}, TODAY)["l"] == "none"                                   # B is routine
    assert S.insiders([tr("A", "P", 100_000, "2026-05-01"), tr("B", "P", 100_000, "2026-05-02")], set(), TODAY)["l"] == "none"
    sells = [tr(x, "S", 1e6, "2026-05-10") for x in "CDE"]
    s = S.insiders(sells, set(), TODAY)
    assert s["l"] == "bear" and "opportunistic sellers" in s["k"]
    assert S.insiders(sells + [tr("F", "P", 1000, "2026-05-11")], set(), TODAY)["l"] == "none"   # a buy cancels
    assert S.insiders([tr(x, "S", 1e6, "2026-05-10", planned=True) for x in "CDE"], set(), TODAY)["l"] == "none"
    assert S.insiders([tr(x, "S", 1e6, "2026-01-10") for x in "CDE"], set(), TODAY)["l"] == "none"  # over 90 days
    assert S.is_routine({2025: {5}, 2024: {5}, 2023: {5}}, 5, 2026)
    assert not S.is_routine({2025: {5}, 2023: {5}}, 5, 2026)


FORM4 = """<?xml version="1.0"?><ownershipDocument><issuer><issuerCik>0000000001</issuerCik></issuer>
<reportingOwner><reportingOwnerId><rptOwnerCik>{cik}</rptOwnerCik><rptOwnerName>{name}</rptOwnerName></reportingOwnerId>
<reportingOwnerRelationship><isOfficer>1</isOfficer><officerTitle>CFO</officerTitle></reportingOwnerRelationship></reportingOwner>
<aff10b5One>0</aff10b5One><nonDerivativeTable><nonDerivativeTransaction><securityTitle><value>Common</value></securityTitle>
<transactionDate><value>{date}</value></transactionDate><transactionCoding><transactionCode>{code}</transactionCode></transactionCoding>
<transactionAmounts><transactionShares><value>1000</value></transactionShares><transactionPricePerShare><value>{price}</value></transactionPricePerShare>
<transactionAcquiredDisposedCode><value>{ad}</value></transactionAcquiredDisposedCode></transactionAmounts>
<postTransactionAmounts><sharesOwnedFollowingTransaction><value>5000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
<ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction></nonDerivativeTable></ownershipDocument>"""


def _sub(rows):
    keys = ("accessionNumber", "filingDate", "reportDate", "acceptanceDateTime", "form", "items", "primaryDocument")
    return {"name": "Zed", "sic": "3674", "filings": {"recent": {k: [r[i] for r in rows] for i, k in enumerate(keys)}, "files": []}}


def test_insider_signal_reads_form4s_and_skips_routine_sellers(monkeypatch):
    from invest.disclosures import sec
    filings, docs, owner_subs = [], {}, {}

    def add(acc, owner, name, date, code, price):
        filings.append((acc, date, date, f"{date}T21:00:00.000Z", "4", "", f"xslF345X05/{acc}.xml"))
        docs[f"{acc.replace('-', '')}/{acc}.xml"] = FORM4.format(cik=owner, name=name, date=date, code=code, price=price,
                                                                ad="A" if code == "P" else "D")
        owner_subs.setdefault(owner, []).append(acc)
    # three opportunistic sellers in May 2026; seller 103 also sold every May of 2023-2025 (routine)
    for i, o in enumerate(("101", "102", "103")):
        add(f"0000000001-26-00000{i}", o, f"Seller {o}", "2026-05-12", "S", 200)
    for y in (2023, 2024, 2025):
        add(f"0000000001-{y % 100}-000009", "103", "Seller 103", f"{y}-05-10", "S", 150)

    def get(url, ua, kind="json"):
        assert "Test test@example.org" == ua
        if url.endswith("company_tickers.json"):
            return {"0": {"cik_str": 1, "ticker": "ZZZ"}}
        if "submissions/CIK0000000001" in url:
            return _sub(filings)
        if "/submissions/CIK" in url:
            o = str(int(url.rsplit("CIK", 1)[1][:10]))
            return {"filings": {"recent": {"accessionNumber": owner_subs.get(o, [])}}}
        key = "/".join(url.split("/")[-2:])
        return docs[key]
    sec._cache.clear()
    monkeypatch.setattr(sec, "_get", get)
    s = insider_sig.signal("ZZZ", CONTACT, TODAY)
    assert s["l"] == "none" and s.get("routine") == 1 and "2 sellers" in s["k"]    # 2 opportunistic sellers: not 3
    add("0000000001-26-000005", "104", "Seller 104", "2026-05-20", "S", 210)
    sec._cache.clear()
    s = insider_sig.signal("ZZZ", CONTACT, TODAY)
    assert s["l"] == "bear" and s["k"].startswith("3 opportunistic sellers") and "sec.gov" in s["src"]
    sec._cache.clear()


def test_sec_tools_say_needs_contact_without_one():
    none = {"sources": {"sec_contact_name": "", "sec_contact_email": ""}}
    assert "needs SEC contact" in insider_sig.signal("ZZZ", none, TODAY)["k"]
    h = health.health("ZZZ", none)
    assert h["dil"]["l"] == "none" and "needs SEC contact" in h["qual"]["k"]
    assert "needs SEC contact" in redflags.redflags("ZZZ", none, None, TODAY)["red"]["k"]


# --------------------------------------------------------------------------- health from a company facts file
def _facts(per_year: dict[str, dict[str, float]]) -> dict:
    """A company facts document: {fiscal year: {figure tag: value}} as 10-K facts (flows are 1-year durations)."""
    flows = {"NetIncomeLoss", "NetCashProvidedByUsedInOperatingActivities", "PaymentsToAcquirePropertyPlantAndEquipment",
             "Revenues", "GrossProfit", "OperatingIncomeLoss", "InterestExpense", "WeightedAverageNumberOfDilutedSharesOutstanding",
             "PaymentsToAcquireBusinessesNetOfCashAcquired"}
    gaap: dict = {}
    for y, vals in per_year.items():
        end = f"{y}-12-31"
        for tag, v in vals.items():
            unit = "shares" if tag.startswith("WeightedAverage") else "USD"
            fact = {"end": end, "val": v, "form": "10-K", "filed": f"{int(y) + 1}-02-15", "accn": f"0000000001-{int(y) % 100 + 1}-000001"}
            if tag in flows:
                fact["start"] = f"{y}-01-01"
            gaap.setdefault(tag, {"units": {}})["units"].setdefault(unit, []).append(fact)
    return {"cik": 1, "entityName": "Zed", "facts": {"us-gaap": gaap}}


def _year(ni, shares, assets=1000.0, **kw):
    base = {"NetIncomeLoss": ni, "Assets": assets, "NetCashProvidedByUsedInOperatingActivities": ni * 1.3,
            "PaymentsToAcquirePropertyPlantAndEquipment": 20.0, "LongTermDebtNoncurrent": 200.0, "AssetsCurrent": 500.0,
            "LiabilitiesCurrent": 200.0, "Liabilities": 400.0, "StockholdersEquity": 600.0, "RetainedEarningsAccumulatedDeficit": 300.0,
            "WeightedAverageNumberOfDilutedSharesOutstanding": shares, "Revenues": 900.0, "GrossProfit": 400.0,
            "OperatingIncomeLoss": ni * 1.4, "InterestExpense": 5.0, "CashAndCashEquivalentsAtCarryingValue": 300.0}
    base.update(kw)
    return base


def test_health_judges_a_company_facts_file():
    doc = _facts({"2022": _year(80, 100), "2023": _year(90, 98), "2024": _year(100, 96),
                  "2025": _year(130, 93, assets=1040.0, LongTermDebtNoncurrent=150.0, AssetsCurrent=560.0, Revenues=1000.0, GrossProfit=470.0)})
    j = health.judge(doc, 3674, mcap=5000.0)
    assert j["fy"] == "2025-12-31" and j["dil"]["l"] == "bull" and j["qual"]["l"] == "bull"
    assert j["solv"]["l"] == "none" and "no distress" in j["solv"]["k"] and j["fcf"] == pytest.approx(149.0)
    dil = _facts({"2022": _year(80, 100), "2023": _year(90, 104), "2024": _year(100, 108), "2025": _year(-40, 112)})
    j = health.judge(dil, 7370)
    assert j["dil"]["l"] == "bear" and j["qual"]["l"] in ("bear", "none")
    mna = _facts({"2022": _year(80, 100), "2023": _year(90, 104), "2024": _year(100, 108, PaymentsToAcquireBusinessesNetOfCashAcquired=300.0),
                  "2025": _year(100, 112)})
    assert "M&A" in health.judge(mna, 7370)["dil"]["k"]
    bank = health.judge(doc, 6021)
    assert "financial" in bank["qual"]["k"] and "financial" in bank["solv"]["k"]
    assert health.judge({"facts": {}}, 3674)["dil"]["l"] == "none"


# --------------------------------------------------------------------------- redflags end to end (sample filing list)
def test_redflags_reads_only_the_texts_it_needs(monkeypatch):
    from invest.disclosures import sec
    from invest.tools import edgar
    rows = [("0001-26-000001", "2026-03-02", "", "2026-03-02T21:00:00.000Z", "8-K", "4.01,9.01", "a401.htm"),
            ("0001-26-000002", "2026-02-02", "", "2026-02-02T21:00:00.000Z", "8-K", "5.02", "a502.htm"),
            ("0001-26-000003", "2026-01-20", "", "2026-01-20T21:00:00.000Z", "424B5", "", "p.htm"),
            ("0001-25-000004", "2025-02-20", "2024-12-31", "2025-02-20T21:00:00.000Z", "10-K", "", "k.htm")]
    texts = {"a401.htm": "<p>PwC resigned as auditor.</p>", "a502.htm": "<p>The Chief Executive Officer retired.</p>",
             "k.htm": "<p>These conditions raise substantial doubt about the Company's ability to continue as a going concern.</p>"}
    read = []

    def get(url, ua, kind="json"):
        if url.endswith("company_tickers.json"):
            return {"0": {"cik_str": 1, "ticker": "ZZZ"}}
        if "submissions/CIK" in url:
            return _sub(rows)
        read.append(url.rsplit("/", 1)[1])
        return texts[url.rsplit("/", 1)[1]]
    sec._cache.clear()
    monkeypatch.setattr(sec, "_get", get)
    pos = redflags.redflags("ZZZ", CONTACT, 1e9, TODAY)
    assert pos["red"]["l"] == "bear" and "auditor resigned" in pos["red"]["k"] and "sev" not in pos["red"]
    assert pos["offer"]["l"] == "none" and "k.htm" not in read                # FCF positive: the 10-K is not read
    sec._cache.clear()
    neg = redflags.redflags("ZZZ", CONTACT, -1e9, TODAY)
    assert neg["red"].get("sev") == 1 and "going-concern" in neg["red"]["k"] and neg["offer"]["l"] == "bear"
    assert edgar.sic(_sub(rows)) == 3674
    sec._cache.clear()


# --------------------------------------------------------------------------- brief: compact signals and the vote
def test_votes_count_correlated_signals_once_and_severe_overrides():
    from invest.tools.__main__ import votes
    b = {"tape": {"trend": {"l": "bull"}, "earn": {"l": "bull"}, "si": {"l": "none"}}, "street": {"rev": {"l": "bull"}, "disp": {"l": "bear"}},
         "insiders": {"sig": {"l": "bear"}}, "health": {"dil": {"l": "bull"}, "qual": {"l": "bull"}, "solv": {"l": "none"}},
         "redflags": {"red": {"l": "none"}, "offer": {"l": "none"}, "lockup": {"l": "none"}}}
    v = votes(b)
    assert v["sections"] == {"street": "mixed", "price": "bull", "insiders": "bear", "health": "bull"}
    assert v["tally"] == {"bull": 2, "bear": 2}                       # momentum (trend+earn+rev) is ONE vote
    b["redflags"]["red"] = {"l": "bear", "k": "8-K 4.02 non-reliance on past financials 2026-03-01", "sev": 1}
    v = votes(b)
    assert v["sections"]["health"] == "bear" and "4.02" in v["severe"]
