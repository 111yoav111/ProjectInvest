"""Double checks on Yahoo's numbers (prices.unit_fix, confirm_quote, confirm_yield, confirm_pe, confirmed_upside).
The phone's port (web/src/local/doublecheck.test.ts) uses the same samples."""
import pytest

from invest.prices import confirm_pe, confirm_quote, confirm_yield, confirmed_upside, unit_fix


def test_unit_fix_brings_100x_off_values_back_and_leaves_the_rest():
    assert unit_fix(1950.0, 19.5) == pytest.approx(19.5)        # agorot next to shekels
    assert unit_fix(0.195, 19.5) == pytest.approx(19.5)         # the other way
    assert unit_fix(39.0, 19.5) == 39.0                          # a real double is not a units mix-up
    assert unit_fix(None, 19.5) is None and unit_fix(5.0, None) == 5.0


def test_confirm_quote_settles_a_units_mix_up_with_the_third_reading():
    assert confirm_quote(19.5, 19.1, 19.4) == (19.5, 19.1)                      # they agree: as is
    p, prev = confirm_quote(19.5, 1910.0, 19.4)                                 # the previous close is 100x off
    assert (p, prev) == (19.5, pytest.approx(19.1))
    p, prev = confirm_quote(1950.0, 19.1, 19.4)                                 # the price is 100x off
    assert (p, prev) == (pytest.approx(19.5), 19.1)
    assert confirm_quote(19.5, 1910.0, None) == (19.5, None)                    # nothing settles it: no day change


def test_confirm_yield():
    assert confirm_yield(2.0, 4.0, 200.0) == 2.0                 # agrees with 4 / 200
    assert confirm_yield(0.02, 4.0, 200.0) == pytest.approx(2.0) # a fraction given as a percent
    assert confirm_yield(200.0, 4.0, 200.0) == pytest.approx(2.0)  # 100x too big
    assert confirm_yield(2.0, 4.0, 20000.0) == 2.0               # the dividend in pounds, the price in pence
    assert confirm_yield(9.0, 4.0, 200.0) is None                # disagree for no known reason: no yield
    assert confirm_yield(None, 4.0, 200.0) == pytest.approx(2.0)
    assert confirm_yield(1.5, None, 200.0) == 1.5                # nothing to check against


def test_confirm_pe():
    i = {"trailingPE": 2500.0, "trailingEps": 0.5, "financialCurrency": "GBP"}
    assert confirm_pe(i, "trailingPE", "trailingEps", 12.5, "GBP") == pytest.approx(25.0)    # Yahoo's 100x off
    i = {"trailingPE": 24.0, "trailingEps": 0.5, "financialCurrency": "GBP"}
    assert confirm_pe(i, "trailingPE", "trailingEps", 12.5, "GBP") == 24.0                   # agrees: Yahoo's
    i = {"trailingPE": 31.0, "trailingEps": 2.0, "financialCurrency": "USD"}
    assert confirm_pe(i, "trailingPE", "trailingEps", 400.0, "ILS") == 31.0                  # other currency: cannot check
    assert confirm_pe({"trailingPE": 8.0, "trailingEps": -1.0}, "trailingPE", "trailingEps", 10.0, "USD") is None


def test_confirmed_upside():
    assert confirmed_upside({"currentPrice": 1000.0, "targetMeanPrice": 12.0}) == pytest.approx(0.2)   # target in pounds
    assert confirmed_upside({"currentPrice": 10.0, "targetMeanPrice": 12.0}) == pytest.approx(0.2)
    assert confirmed_upside({"currentPrice": 10.0}) is None
