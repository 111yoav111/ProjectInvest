"""`compare` (offline): period ends travel with each figure, mismatches are flagged, missing values are n/a."""
from __future__ import annotations

from invest.tools import compare

DATA = {
    "NVDA": {"info": {"marketCap": 4.4e12, "forwardPE": 31.24, "financialCurrency": "USD", "52WeekChange": 0.351},
             "q": [{"period": "2026-10-26", "revenue": "57.01B", "revenue_growth_pct": 62.5, "gross_margin_pct": 73.4, "op_margin_pct": 63.2, "eps": 1.3}],
             "a": [{"period": "2026-01-25", "revenue": "130.5B", "revenue_growth_pct": 114.2, "op_margin_pct": 62.4}]},
    "AMD": {"info": {"marketCap": 3.9e11, "financialCurrency": "USD"},
            "q": [{"period": "2026-09-27", "revenue": "9.25B", "revenue_growth_pct": 35.6, "gross_margin_pct": 51.7, "eps": 0.75}],
            "a": [{"period": "2025-12-27", "revenue": "34.6B", "revenue_growth_pct": 34.3, "op_margin_pct": 11.1}]},
    "AVGO": {"info": {"marketCap": 1.6e12, "forwardPE": 38.0, "financialCurrency": "USD"},
             "q": [{"period": "2026-11-02", "revenue": "17.2B"}], "a": []},
}


def row(res, label):
    return next(r for r in res["rows"] if r[0] == label)


def test_each_figure_keeps_its_period_and_mismatches_are_flagged():
    res = compare.compare(["NVDA", "AMD"], fetch=lambda t: DATA[t])
    assert row(res, "Quarter ended")[2:] == ["2026-10-26", "2026-09-27"]
    assert row(res, "Revenue (Q)")[1:] == ["reported currency", "57.01B", "9.25B"]
    assert any("quarters end 29 days apart" in f for f in res["flags"])
    assert any("fiscal years end 29 days apart" in f for f in res["flags"])      # Jan 25 vs Dec 27
    assert res["table"]["columns"] == ["", "NVDA", "AMD"] and res["table"]["flags"] == res["flags"]


def test_missing_values_are_na_and_empty_rows_are_left_out():
    res = compare.compare(["NVDA", "AMD", "AVGO"], fetch=lambda t: DATA[t])
    assert row(res, "Operating margin (Q)")[2:] == [63.2, "n/a", "n/a"]
    assert row(res, "Forward P/E (now)")[2:] == [31.2, "n/a", 38.0]
    assert row(res, "Fiscal year ended")[4] == "n/a"
    assert not any(r[0].startswith("Free cash flow") for r in res["rows"])     # nobody has it: no row
    assert row(res, "Market cap (now)")[2:] == ["4.40T", "390.00B", "1.60T"]
    assert all(c in ("n/a",) or c for r in res["table"]["rows"] for c in r)


def test_close_period_ends_are_not_flagged_and_currencies_are():
    d = {"A": {"info": {"financialCurrency": "USD"}, "q": [{"period": "2026-09-27", "revenue": "1B"}], "a": []},
         "B.L": {"info": {"financialCurrency": "GBP"}, "q": [{"period": "2026-09-30", "revenue": "2B"}], "a": []}}
    res = compare.compare(["A", "B.L"], fetch=lambda t: d[t])
    assert len(res["flags"]) == 1 and "different currencies" in res["flags"][0]
