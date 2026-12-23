"""Yahoo's units and dates, read the same way as on the phone (web/src/local/dataUnits.test.ts pins the same samples)."""
import datetime as dt

import pandas as pd
import pytest

from invest import planets, prices, sector, stock
from invest.prices import confirm_yield, dividend_units
from invest.tools.yahoo import months_back, price_metrics


@pytest.mark.parametrize("rate, last, yld, price, want", [
    (0.25, 0.066678, 4.74, 566.4, (0.25, 0.066678)),       # BP.L: pounds already, the price in pence
    (3.26, 0.814233, 4.46, 7410.0, (3.26, 0.814233)),      # LUMI.TA: shekels already
    (120.0, 30.0, 3.12, 3846.0, (1.2, 0.3)),               # pence, as the yield says
    (None, 0.2, None, 500.0, (None, 0.2)),
])
def test_a_dividend_is_divided_only_when_the_yield_says_so(rate, last, yld, price, want):
    assert dividend_units(rate, last, yld, price, 100.0) == pytest.approx(want)
    assert dividend_units(rate, last, yld, price, 1.0) == (rate, last)          # a stock quoted in its major unit
    if rate:
        assert confirm_yield(yld, rate, price) == yld


def _calendar(monkeypatch, info, dates=()):
    import yfinance as yf
    monkeypatch.setattr(yf, "Ticker", lambda t: type("T", (), {"info": info})())
    monkeypatch.setattr(stock, "earnings", lambda t, today=None: {"dates": list(dates), "next": None, "in_days": None})
    monkeypatch.setattr(stock, "_cal_cache", {})
    return stock.calendar("X.TA", dt.date(2026, 12, 23))


def test_a_dividend_stopped_years_ago_and_old_earnings_are_not_shown(monkeypatch):
    at = lambda s: dt.datetime.fromisoformat(s + "T00:00:00+00:00").timestamp()       # noqa: E731
    old = {"currency": "ILA", "dividendYield": 0.0, "lastDividendValue": 0.085, "lastDividendDate": at("2017-11-28"), "exDividendDate": at("2017-11-28")}
    c = _calendar(monkeypatch, old, ["2016-02-01"])
    assert c["dividends"] is None and c["earnings"]["last"] is None
    c = _calendar(monkeypatch, {**old, "exDividendDate": at("2026-11-28")}, ["2026-10-29"])
    assert c["dividends"]["last"]["amount"] == 0.085 and c["earnings"]["last"] == "2026-10-29"


def test_a_bar_belongs_to_its_exchanges_own_day(monkeypatch):
    ts = [int(dt.datetime.fromisoformat(s + "+00:00").timestamp()) for s in ("2026-07-05T23:00:00", "2026-12-21T00:00:00")]
    from invest import yahoo_direct
    monkeypatch.setattr(yahoo_direct, "chart", lambda *a, **k: {"timestamp": ts, "indicators": {"quote": [{"close": [1.35, 1.34]}]},
                        "meta": {"currency": "USD", "gmtoffset": 0, "exchangeTimezoneName": "Europe/London"}})
    s = prices._direct_closes("GBPUSD=X", "2026-01-01")
    assert [d.date().isoformat() for d in s.index] == ["2026-07-06", "2026-12-21"]


def test_a_month_and_a_year_are_calendar_time_not_a_number_of_bars():
    crypto = pd.date_range("2025-12-01", "2026-12-22")                      # seven days a week
    stocks = pd.bdate_range("2025-12-01", "2026-12-22")
    for idx in (crypto, stocks):
        px = pd.Series(range(100, 100 + len(idx)), index=idx, dtype=float)
        assert [str(idx[months_back(px, m)].date()) for m in (1, 3, 12)] == [
            "2026-11-22" if idx is crypto else "2026-11-20", "2026-09-22", "2025-12-22"]
        year = px.iloc[-1] / px[pd.Timestamp("2025-12-22")] - 1
        assert sector.member_stats(px)["ret_1y"] == pytest.approx(year)
        assert price_metrics(px)["ret_pct"]["1y"] == pytest.approx(year * 100, abs=0.06)
    young = pd.Series(1.0, index=pd.bdate_range("2026-10-01", "2026-12-22"))
    assert months_back(young, 12) is None and months_back(young, 3) is None and months_back(young, 1) is not None
    assert str(crypto[months_back(pd.Series(1.0, index=pd.date_range("2025-12-01", "2026-05-31")), 3)].date()) == "2026-02-28"


def test_a_planet_does_not_compare_earnings_in_two_currencies():
    q = {"currency": "ILA", "financialCurrency": "USD", "epsTrailingTwelveMonths": 4.0, "epsForward": 2.5}
    kinds = lambda **o: [p["k"] for p in planets.score({**q, **o}, None, None)["parts"]]      # noqa: E731
    assert kinds() == [] and kinds(financialCurrency="ILS") == ["outlook"] and kinds(currency="USD") == ["outlook"]
