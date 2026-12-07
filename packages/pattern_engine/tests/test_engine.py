import numpy as np
import pytest

from pattern_engine import PatternEngine, PatternQuery
from pattern_engine.backtest import walk_forward
from pattern_engine.index import Candidates

from synthetic import make_store


@pytest.fixture(scope="module")
def planted():
    """Copy the query window's shape (scaled + shifted, as a different price
    level would be) into another ticker 5 years earlier. It must be found."""
    st = make_store(n_tickers=300, n_days=3000, seed=1)
    full = np.where(~np.isnan(st.log_close).any(axis=1))[0]
    q_row, src_row, m = int(full[0]), int(full[5]), 60
    q_end = 2900
    q = st.log_close[q_row, q_end - m + 1:q_end + 1]
    tgt = 1500
    base = st.log_close[src_row, tgt - 1]
    st.log_close[src_row, tgt:tgt + m] = base + 1.1 * (q - q[0])       # similar size, other price
    st.log_close[src_row, tgt + m:] += st.log_close[src_row, tgt + m - 1] - st.log_close[src_row, tgt + m] \
        + 0.0  # keep series continuous after the plant
    eng = PatternEngine(st)
    return eng, st, q_row, src_row, q_end, m, tgt


def test_finds_planted_pattern(planted):
    eng, st, q_row, src_row, q_end, m, tgt = planted
    res = eng.search(PatternQuery(ticker=st.tickers[q_row], start=str(st.dates[q_end - m + 1]),
                                  end=str(st.dates[q_end]), warps=(1.0,)))
    top = res.matches[0]
    assert top.ticker == st.tickers[src_row]
    assert top.start == str(st.dates[tgt])
    assert top.correlation > 0.999


def test_finds_planted_pattern_with_warps(planted):
    eng, st, q_row, src_row, q_end, m, tgt = planted
    res = eng.search(PatternQuery(ticker=st.tickers[q_row], start=str(st.dates[q_end - m + 1]),
                                  end=str(st.dates[q_end])))
    assert res.matches[0].ticker == st.tickers[src_row] and res.matches[0].warp == 1.0


def test_fft_scan_matches_bruteforce(planted):
    """The fast scan must agree with a naive loop over every window."""
    eng, st, q_row, src_row, *_ = planted
    ix = eng.indexes["daily"]
    m, row = 40, int(np.where(~np.isnan(st.log_close).any(axis=1))[0][3])
    q = ix.Xc[q_row, 2000:2000 + m].astype(np.float64)
    c = ix.scan(np.array([row]), [(1.0, q)], max_end=1999, sig_q=q.std(), amp_tol=1e9, top_c=10**6)
    x = ix.Xc[row].astype(np.float64)
    qz = (q - q.mean()) / q.std()
    for p, r in zip(c.pos[:200], c.r[:200]):
        w = x[p:p + m]
        exact = ((w - w.mean()) / w.std() * qz).mean()
        assert abs(exact - r) < 2e-3
    exact_r = ix.exact_corr(Candidates(c.rows, c.pos, c.m, c.warp, c.r), {m: q})
    for p, r in zip(c.pos[:200], exact_r[:200]):
        w = x[p:p + m]
        assert abs(((w - w.mean()) / w.std() * qz).mean() - r) < 1e-9


def test_no_lookahead_and_diversity(planted):
    eng, st, *_ = planted
    full = np.where(~np.isnan(st.log_close).any(axis=1))[0]
    res = eng.search(PatternQuery(ticker=st.tickers[full[2]], start=str(st.dates[2500]), end=str(st.dates[2559]), top_k=10))
    for mt in res.matches:
        assert np.datetime64(mt.end) < st.dates[2500]           # ended before the query started
    ev = [mt.event_id for mt in res.matches]
    assert max(ev.count(e) for e in set(ev)) <= 2               # max_per_event
    per_t = {}
    for mt in res.matches:
        per_t.setdefault(mt.ticker, []).append((mt.start, mt.end))
    for spans in per_t.values():                                # no overlap on same ticker
        spans.sort()
        for (a1, b1), (a2, b2) in zip(spans, spans[1:]):
            assert a2 > b1


def test_amplitude_filter(planted):
    eng, st, q_row, src_row, q_end, m, tgt = planted
    res = eng.search(PatternQuery(ticker=st.tickers[q_row], start=str(st.dates[q_end - m + 1]),
                                  end=str(st.dates[q_end]), amplitude_tolerance=1.5))
    qv = st.log_close[q_row, q_end - m + 1:q_end + 1]
    for mt in res.matches:
        i = st.index_of(mt.ticker)
        a, b = np.searchsorted(st.dates, np.datetime64(mt.start)), np.searchsorted(st.dates, np.datetime64(mt.end))
        ratio = st.log_close[i, a:b + 1].std() / qv.std()
        assert 1 / 1.5 - 1e-6 <= ratio <= 1.5 + 1e-6


def test_weekly_scale_and_universes(planted):
    eng, st, *_ = planted
    t = str(st.tickers[np.where(~np.isnan(st.log_close).any(axis=1))[0][1]])
    res = eng.search(PatternQuery(ticker=t, start=str(st.dates[1500]), end=str(st.dates[2400])))
    assert res.scale == "weekly" and res.matches
    for u in ("sector", "industry", "peers", ["T0001", "T0002", "T0010", t]):
        r = eng.search(PatternQuery(ticker=t, start=str(st.dates[2700]), end=str(st.dates[2760]), universe=u))
        sec = st.meta[t]["sector"]
        if u == "sector":
            assert all(m.sector == sec for m in r.matches)
    d = res.to_dict()
    import json; json.dumps(d)                                   # JSON-safe


def test_random_walk_shows_no_edge():
    """On pure random walks the engine must NOT claim predictive power."""
    st = make_store(n_tickers=200, n_days=4000, seed=3)
    eng = PatternEngine(st)
    out = walk_forward(eng, n_queries=80, window=60, horizon=63, min_history=1500)
    assert out["n_queries"] >= 50
    assert abs(out["rank_corr"]) < 0.3


def test_coarse_matches_exact(planted):
    """Multi-resolution search must find the planted match and agree with
    the exact full-resolution search on match quality."""
    eng, st, q_row, src_row, q_end, m, tgt = planted
    base = dict(ticker=st.tickers[q_row], start=str(st.dates[q_end - m + 1]), end=str(st.dates[q_end]))
    fast = eng.search(PatternQuery(**base))
    exact = eng.search(PatternQuery(**base, exact=True))
    assert any(k.startswith("scan_coarse") for k in fast.timings_ms)
    assert "scan" in exact.timings_ms
    assert fast.matches[0].ticker == st.tickers[src_row] and fast.matches[0].start == str(st.dates[tgt])
    rf = np.mean([x.correlation for x in fast.matches]); re_ = np.mean([x.correlation for x in exact.matches])
    assert rf >= re_ - 0.01


def test_result_cache(planted):
    eng, st, q_row, *_ = planted
    q = PatternQuery(ticker=st.tickers[q_row], start=str(st.dates[2700]), end=str(st.dates[2780]))
    assert eng.search(q) is eng.search(q)


def test_false_edge_rate_on_random_data():
    """Across all horizons together, random data should rarely be flagged
    as having an edge (target <= 5% of queries; allow sampling noise).
    Measured on this exact sample: 7/60 flagged with the earlier percentile
    bootstrap, 3/60 with the cluster-robust t interval."""
    st = make_store(n_tickers=300, n_days=4000, seed=21)
    eng = PatternEngine(st, result_cache=0)
    full = np.where(~np.isnan(st.log_close).any(axis=1))[0]
    rng = np.random.default_rng(3)
    flagged, N = 0, 60
    for _ in range(N):
        row = int(full[rng.integers(len(full))]); end = int(rng.integers(2000, 3700))
        r = eng.search(PatternQuery(ticker=st.tickers[row], start=str(st.dates[end - 62]), end=str(st.dates[end]),
                                    include_paths=False))
        flagged += any(s.verdict in ("above_baseline", "below_baseline") for s in r.stats)
    assert flagged / N <= 0.08


# ---------------------------------------------------------------- v1.1 honesty fixes
def test_outcomes_never_use_days_after_the_query(planted):
    """A match ending just before the query must not report outcomes that
    need data after the query's last day (look-ahead in backtests)."""
    eng, st, q_row, *_ = planted
    end = 2600
    r = eng.search(PatternQuery(ticker=st.tickers[q_row], start=str(st.dates[end - 59]), end=str(st.dates[end]),
                                horizons=[21, 252], top_k=50, include_paths=True))
    for mt in r.matches:
        e = int(np.searchsorted(st.dates, np.datetime64(mt.end)))
        for f in mt.forward:
            if e + f.horizon > end:
                assert f.ret is None, (mt.ticker, mt.end, f.horizon)
            else:
                assert f.ret is not None
        if mt.forward_path:
            known = [v for v in mt.forward_path if v is not None]
            assert len(known) <= end - e + 1


def test_benchmark_is_not_a_match():
    from pattern_engine import PriceStore
    st = make_store(n_tickers=60, n_days=2500, seed=5)
    # Make T0000 the benchmark: it becomes the market series and must not be matched.
    st2 = PriceStore(tickers=st.tickers, dates=st.dates, log_close=st.log_close, meta=st.meta,
                     market=np.nan_to_num(st.log_close[0]), benchmark=str(st.tickers[0]))
    eng = PatternEngine(st2)
    full = np.where(~np.isnan(st2.log_close).any(axis=1))[0]
    q = PatternQuery(ticker=st2.tickers[full[3]], start=str(st2.dates[2300]), end=str(st2.dates[2360]), top_k=40)
    assert all(m.ticker != st2.tickers[0] for m in eng.search(q).matches)


def test_store_roundtrip_keeps_benchmark(tmp_path):
    import pandas as pd
    from pattern_engine import PriceStore
    idx = pd.bdate_range("2020-01-01", periods=100)
    df = pd.DataFrame({"AAA": np.linspace(10, 20, 100), "SPY": np.linspace(100, 110, 100)}, index=idx)
    s = PriceStore.from_close_frame(df, benchmark="SPY")
    s.save(tmp_path / "x")
    s2 = PriceStore.load(tmp_path / "x")
    assert s2.benchmark == "SPY" and s2.benchmark_row() == 1


def test_verdict_is_market_adjusted():
    """Matches that went up only because the whole market went up are NOT an edge."""
    from pattern_engine.stats import horizon_stats
    rng = np.random.default_rng(0)
    events = np.arange(40)
    market_move = 0.20                                      # bull era for all matches
    rets = market_move + rng.normal(0, 0.05, 40)            # = market + noise
    excess = rets - market_move
    base = {"mean": 0.05, "median": 0.04, "hit": 0.55, "excess_mean": 0.0, "n": 50_000, "matched": True}
    s = horizon_stats(63, rets, events, base, excess=excess)
    assert s.edge_ci[0] > 0                                 # raw returns look like an edge...
    assert s.verdict == "no_clear_edge" and s.verdict_basis == "excess_vs_market"   # ...but it isn't
    # A real stock-specific edge is still detected.
    s2 = horizon_stats(63, rets + 0.1, events, base, excess=excess + 0.1)
    assert s2.verdict == "above_baseline"
    # Old tuple baselines still work (raw basis when no excess is given).
    s3 = horizon_stats(63, rets, events, (0.05, 0.04, 0.55))
    assert s3.verdict_basis == "raw" and s3.verdict == "above_baseline"


def test_overlapping_outcomes_widen_the_interval():
    """Matches years apart whose OUTCOMES fall in the same calendar block share
    the market's move: they are not independent evidence, so the interval
    must be wider than when each outcome comes from its own period."""
    from pattern_engine.stats import _cluster_ci
    rng = np.random.default_rng(1)
    shock = np.repeat(rng.normal(0, 0.1, 5), 8)           # 5 periods, 8 matches each
    vals = shock + rng.normal(0, 0.02, 40)
    events = np.arange(40)                                 # windows never overlap
    one = _cluster_ci(vals, events, 0.0, 0.05)
    two = _cluster_ci(vals, events, 0.0, 0.05, periods=np.repeat(np.arange(5), 8))
    assert (two[1] - two[0]) > 2 * (one[1] - one[0])
    # Separate periods for every match: same interval as the one-way version.
    same = _cluster_ci(vals, events, 0.0, 0.05, periods=np.arange(40))
    assert np.allclose(same, one)


def test_baseline_matches_query_volatility():
    """Calm stocks drift up, wild ones don't: the baseline for a wild window
    must come from wild windows."""
    from pattern_engine import PriceStore
    from pattern_engine.stats import baselines
    rng = np.random.default_rng(2)
    n, T = 100, 2000
    calm = np.cumsum(rng.normal(0.001, 0.005, (50, T)), axis=1)      # steady climbers
    wild = np.cumsum(rng.normal(-0.0005, 0.04, (50, T)), axis=1)     # volatile, flat-to-down
    st = PriceStore(tickers=[f"T{i}" for i in range(n)], dates=np.datetime64("2000-01-01") + np.arange(T).astype("timedelta64[D]"),
                    log_close=np.vstack([calm, wild]))
    rows = np.arange(n)
    plain = baselines(st, rows, [63], T)[63]
    wild_sd = float(np.median([wild[i, t - 62:t + 1].std() for i in range(50) for t in range(100, T, 200)]))
    m = baselines(st, rows, [63], T, m=63, band=(wild_sd / 1.5, wild_sd * 1.5))[63]
    assert m["matched"] and not plain["matched"]
    assert m["mean"] < plain["mean"] - 0.02          # unconditioned baseline would flatter wild matches


def test_walk_forward_reports_claim_calibration():
    st = make_store(n_tickers=150, n_days=3500, seed=8)
    out = walk_forward(PatternEngine(st), n_queries=40, window=60, horizon=63, min_history=1500)
    assert 0 <= out["claim_rate"] <= 0.25 and set(out["by_verdict"]) <= {
        "above_baseline", "below_baseline", "no_clear_edge", "insufficient_data"}


def test_agent_summary_shows_market_adjusted_edge(planted):
    from pattern_engine import summarize
    eng, st, q_row, *_ = planted
    r = eng.search(PatternQuery(ticker=st.tickers[q_row], start=str(st.dates[2700]), end=str(st.dates[2760]),
                                include_paths=False))
    o = summarize(r)["outcomes_by_horizon"][0]
    assert o["verdict_basis"] == "excess_vs_market" and "edge_vs_market" in o


def test_mixed_exchange_calendars():
    """A foreign stock next to US ones: the benchmark's calendar is kept,
    the foreign holiday carries the last price, and market-adjusted numbers
    stay finite (they were all NaN when the benchmark had gaps)."""
    import pandas as pd
    from pattern_engine import PriceStore
    from pattern_engine.stats import baselines
    idx = pd.bdate_range("2020-01-01", periods=400)
    rng = np.random.default_rng(0)
    df = pd.DataFrame({t: 100 * np.exp(np.cumsum(rng.normal(0, 0.01, 400))) for t in ("SPY", "AAA", "SAP.DE")}, index=idx)
    df.iloc[100, df.columns.get_loc("SPY")] = np.nan       # US holiday, Germany open
    df.iloc[101, df.columns.get_loc("AAA")] = np.nan
    df.iloc[200, df.columns.get_loc("SAP.DE")] = np.nan    # German holiday, US open
    df.iloc[-1, df.columns.get_loc("SAP.DE")] = np.nan     # today's close not in yet
    s = PriceStore.from_close_frame(df, benchmark="SPY")
    assert len(s.dates) == 399 and np.datetime64(idx[100].date()) not in s.dates
    assert not np.isnan(s.market).any()
    sap = s.log_close[s.index_of("SAP.DE")]
    assert not np.isnan(sap).any() and sap[199] == sap[198]          # row 200 is row 199 after the drop
    assert np.isnan(s.log_close).sum() == 0
    b = baselines(s, np.arange(s.n), [21], 399)[21]
    assert np.isfinite(b["excess_mean"])


def test_listing_gaps_stay_empty():
    from pattern_engine.store import _fill_closed_days
    x = np.array([[np.nan, 1, np.nan, 2] + [np.nan] * 10, [1.0, 2, np.nan, 3, 4, 5, 6, 7, 8, 9, 10, np.nan, np.nan, np.nan]])
    f = _fill_closed_days(x)
    assert np.isnan(f[0, 0]) and f[0, 2] == 1 and np.isnan(f[0, 4:]).all()     # delisted: tail stays empty
    assert f[1, 2] == 2 and (f[1, -3:] == 10).all()                          # short tail: carried
    assert _fill_closed_days(np.empty((0, 5))).shape == (0, 5) and _fill_closed_days(np.empty((3, 0))).shape == (3, 0)


def test_nan_baseline_gives_no_market_verdict():
    from pattern_engine.stats import horizon_stats
    base = {"mean": 0.01, "median": 0.01, "hit": 0.5, "excess_mean": float("nan"), "n": 1000, "matched": True}
    s = horizon_stats(21, np.full(20, 0.02), np.arange(20), base, excess=np.full(20, 0.01))
    assert s.verdict == "insufficient_data" and s.edge_excess is None
