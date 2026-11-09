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
    as having an edge (target <= 5% of queries; allow sampling noise)."""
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
    assert flagged / N <= 0.12
