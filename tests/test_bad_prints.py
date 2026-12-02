"""A day Yahoo priced 100x off never reaches a chart or the portfolio's history (prices.drop_bad_prints).
The phone's dropBadPrints (web/src/local/yahoo.ts) is pinned to the same sample in local.test.ts."""
import pandas as pd

from invest.prices import drop_bad_prints

# ESLT.TA as Yahoo has it (agorot): 28 Feb 2011 is 100x the days around it
ESLT = [18200.0, 18500.0, 1938000.0, 18950.0, 19100.0]
DAYS = pd.to_datetime(["2011-02-24", "2011-02-27", "2011-02-28", "2011-03-01", "2011-03-02"])


def test_a_day_priced_100x_off_is_put_back_in_the_right_units():
    assert list(drop_bad_prints(pd.Series(ESLT, index=DAYS))) == [18200.0, 18500.0, 19380.0, 18950.0, 19100.0]
    assert list(drop_bad_prints(pd.Series([50.0, 51.0, 0.5, 52.0, 53.0], index=DAYS))) == [50.0, 51.0, 50.0, 52.0, 53.0]


def test_a_day_far_off_but_not_by_100x_is_dropped():
    s = drop_bad_prints(pd.Series([50.0, 51.0, 520.0, 52.0, 53.0], index=DAYS))
    assert list(s) == [50.0, 51.0, 52.0, 53.0] and pd.Timestamp("2011-02-28") not in s.index
    assert list(drop_bad_prints(pd.Series([50.0, 51.0, 5.0, 52.0, 53.0], index=DAYS))) == [50.0, 51.0, 52.0, 53.0]


def test_real_moves_stay():
    # a real crash that stays down, a reverse split, a doubling: none is a spike that reverts the next day
    for xs in ([10.0, 10.0, 2.0, 2.1, 2.0], [1.0, 1.1, 20.0, 21.0, 20.5], [5.0, 5.0, 10.0, 5.2, 5.1], [3.0, 3.0, 3.0, 3.0, 3.0]):
        assert list(drop_bad_prints(pd.Series(xs, index=DAYS))) == xs
    # the ends are never judged (one neighbour is not enough), and gaps are kept as they are
    s = pd.Series([100.0, 1.0, 1.0, float("nan"), 1.0], index=DAYS)
    assert drop_bad_prints(s).equals(s)


def test_a_run_priced_100x_off_is_scaled_back_but_a_real_reverse_split_is_not():
    days = pd.bdate_range("2011-03-08", periods=8)
    run = [185.0, 186.0, 18700.0, 18800.0, 18650.0, 18900.0, 190.0, 191.0]       # 3rd to 6th day in the wrong units
    assert list(drop_bad_prints(pd.Series(run, index=days))) == [185.0, 186.0, 187.0, 188.0, 186.5, 189.0, 190.0, 191.0]
    split = [1.0, 1.1, 105.0, 104.0, 106.0, 103.0, 104.0, 105.0]                # 1-for-100 reverse split: never jumps back
    assert list(drop_bad_prints(pd.Series(split, index=days))) == split
