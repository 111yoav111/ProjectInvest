"""Synthetic markets with a known answer: the algorithm must find a planted dip,
and must NOT report one in a pattern-free market (even with a volatile open)."""
import numpy as np
import pytest

from intraday_timing import analyze, describe, overnight

STARTS = [570 + 30 * i for i in range(13)]          # 09:30 ... 15:30


def market(days=60, seed=0, dip_slot=None, dip_share=0.0, dip_size=0.012, slots=13):
    """Random-walk days with a U-shaped volatility clock (busy open and close).
    Optional planted habit: on `dip_share` of days the price sags into `dip_slot` and recovers after."""
    rng = np.random.default_rng(seed)
    vol = 0.0022 * (1 + 1.8 * np.exp(-np.arange(slots) / 1.5) + 0.6 * np.exp(-(slots - 1 - np.arange(slots)) / 1.5))
    o = np.empty((days, slots)); h = np.empty_like(o); l = np.empty_like(o); c = np.empty_like(o)
    for d in range(days):
        r = rng.normal(0, vol)
        if dip_slot is not None and rng.random() < dip_share:
            r[dip_slot - 1] -= dip_size; r[dip_slot + 1] += dip_size
        level = 100 * np.exp(np.concatenate([[0], np.cumsum(r)]))
        o[d], c[d] = level[:-1], level[1:]
        wig = np.abs(rng.normal(0, vol * 0.6))
        h[d] = np.maximum(o[d], c[d]) * (1 + wig); l[d] = np.minimum(o[d], c[d]) * (1 - wig)
    dates = [f"2026-{1 + d // 28:02d}-{1 + d % 28:02d}" for d in range(days)]
    return o, h, l, c, dates


def run(**kw):
    o, h, l, c, dates = market(**kw)
    return analyze(o, h, l, c, dates=dates, slot_starts=STARTS, close_min=960, n_sims=600)


def test_finds_a_planted_midday_dip():
    res = run(days=80, seed=3, dip_slot=6, dip_share=0.7)            # slot 6 = 12:30
    assert res["verdict"]["level"] == "tendency"
    h = res["headline"]
    assert h["slot_from"] <= 6 < h["slot_to"] and h["share"] > h["chance"] + 0.2 and h["p"] < 0.01
    assert res["holdout"]["same_as_headline"] and res["holdout"]["window"]["p"] < 0.1
    assert any("Real tendency" in s for s in describe(res, "TEST"))


def test_volatile_open_alone_is_not_a_pattern():
    """Lows pile up at the open in every market (so do highs). That must read as chance."""
    res = run(days=80, seed=11)
    first_hour = res["slots"][0]["low_share"] + res["slots"][1]["low_share"]
    assert first_hour > 0.3                                             # the pile-up is there...
    assert abs(first_hour - (res["slots"][0]["low_chance"] + res["slots"][1]["low_chance"])) < 0.15   # ...and the baseline expects it
    assert res["verdict"]["level"] != "tendency"


def test_false_alarm_rate_is_controlled():
    levels = [run(days=60, seed=100 + s)["verdict"]["level"] for s in range(40)]
    assert levels.count("tendency") <= 2                                 # nominal: well under 5% (needs p<.05 AND hold-out)
    ps = [run(days=60, seed=200 + s)["headline"]["p"] for s in range(40)]
    assert 0.25 < np.mean(ps) < 0.75                                     # corrected p is roughly uniform when nothing is there


def test_shapes_and_edge_cases():
    res = run(days=30, seed=5)
    assert res["days"] == 30 and len(res["slots"]) == 13 and len(res["recent"]) == 30
    assert abs(sum(s["low_share"] for s in res["slots"]) - 1) < 1e-3
    assert abs(sum(s["low_chance"] for s in res["slots"]) - 1) < 1e-3
    assert res["labels"][0] == "09:30" and res["close_label"] == "16:00" and res["headline"]["minutes"] in (60, 90, 120, 180)
    o, h, l, c, dates = market(days=10)
    assert analyze(o, h, l, c, dates=dates, slot_starts=STARTS, close_min=960)["verdict"]["level"] == "insufficient"
    with pytest.raises(ValueError):
        analyze(o[:, :5], h, l, c, dates=dates, slot_starts=STARTS, close_min=960)


def test_today_overlay_and_determinism():
    o, h, l, c, dates = market(days=40, seed=9)
    today = {"date": "2026-12-01", "open": o[0, :5], "high": h[0, :5], "low": l[0, :5], "close": c[0, :5]}
    a = analyze(o, h, l, c, dates=dates, slot_starts=STARTS, close_min=960, today=today, n_sims=300)
    b = analyze(o, h, l, c, dates=dates, slot_starts=STARTS, close_min=960, today=today, n_sims=300)
    assert a == b and a["today"]["bars"] == 5 and a["today"]["from_open_pct"][0] == 0


def daily(n=600, night_drift=0.0, seed=0):
    rng = np.random.default_rng(seed)
    night = rng.normal(night_drift, 0.008, n); day = rng.normal(0, 0.012, n)
    c = 100 * np.exp(np.cumsum(night + day)); o = c * np.exp(-day)
    dates = [str(np.datetime64("2024-01-01") + np.timedelta64(int(i * 1.45), "D")) for i in range(n)]
    return o, c, dates


def test_overnight_gap_found_and_not_invented():
    r = overnight(*daily(night_drift=0.0015, seed=1))
    assert r["level"] == "tendency" and r["direction"] == "up" and r["night_pct"] > 0.1 and r["confirmed"] and r["years"]
    assert r["night_up_share"] > 0.52 and abs(r["day_pct"]) < 0.15
    levels = [overnight(*daily(seed=50 + s))["level"] for s in range(200)]
    assert levels.count("tendency") <= 3                       # no drift: almost never called a tendency
    assert overnight(*daily(n=50))["level"] == "insufficient"


def test_tied_lows_go_to_the_first_bar():
    """Cent-tick prices often hit the same low twice; float noise must not decide which bar 'wins'."""
    rng = np.random.default_rng(5)
    days, slots = 40, 13
    c = np.round(100 + np.cumsum(rng.choice([-0.01, 0.0, 0.01], size=(days, slots)), axis=1), 2)
    o = np.concatenate([np.full((days, 1), 100.0), c[:, :-1]], axis=1)
    h, l = np.maximum(o, c), np.minimum(o, c)
    res = analyze(o, h, l, c, dates=[f"d{i:02d}" for i in range(days)], slot_starts=STARTS, close_min=960, n_sims=200)
    first = [int(np.flatnonzero(np.isclose(l[d], l[d].min()))[0]) for d in range(days)]
    assert [r["low_slot"] for r in res["recent"]] == first
