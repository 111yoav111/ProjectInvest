"""Ad-hoc pattern stores: the 65-company core is downloaded once and shared (offline: a fake downloader)."""
import types

import numpy as np
import pandas as pd
import pytest

pytest.importorskip("pattern_engine")


@pytest.fixture
def fake(tmp_path, monkeypatch):
    import pattern_engine
    from invest.tools import patterns, peers
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    calls = []
    idx = pd.bdate_range("2019-01-01", periods=300)

    def download(tickers, start="2000-01-01", benchmark="SPY", **kw):
        tickers = list(dict.fromkeys([*tickers, benchmark]))
        calls.append(tickers)
        cols = {t: 50 + (sum(map(ord, t)) % 50) + np.arange(300) * 0.1 for t in tickers}
        if "SAP.DE" in cols:
            cols["SAP.DE"][150] = np.nan                  # a German holiday
        return pattern_engine.PriceStore.from_close_frame(pd.DataFrame(cols, index=idx), benchmark=benchmark)

    monkeypatch.setattr(pattern_engine, "load_from_yfinance", download)
    monkeypatch.setattr(peers, "find_peers", lambda t, n=10: {"peers": ["PEER1"]})
    monkeypatch.setattr(patterns, "_services", {})
    # Store freshness compares file times with the clock. The suite may run with a travelled clock
    # (INVEST_TEST_TODAY) while the files get real times, so "now" here is the filesystem's own clock.
    probe = tmp_path / "clock"

    def fs_now():
        probe.write_bytes(b"")
        return probe.stat().st_mtime
    monkeypatch.setattr(patterns, "time", types.SimpleNamespace(time=fs_now))
    return patterns, calls


def test_core_downloaded_once_and_merged(fake):
    from pattern_engine import PriceStore
    patterns, calls = fake
    p1 = patterns._adhoc_store("ZZZ")
    p2 = patterns._adhoc_store("SAP.DE")
    assert [len(c) for c in calls] == [3, len(patterns.CORE) + 1, 3]        # ticker+peer+SPY, core once, ticker+peer+SPY
    s = PriceStore.load(p2)
    assert {"SAP.DE", "PEER1", "SPY", "AAPL"} <= set(s.tickers) and s.n == len(patterns.CORE) + 3
    assert not np.isnan(s.log_close).any() and not np.isnan(s.market).any()
    assert p1 != p2 and p2.name == "adhoc_SAP_DE"
    a = PriceStore.load(p1)                                                  # values survive the round trip
    assert np.allclose(np.exp(a.log_close[a.index_of("AAPL")]), np.exp(s.log_close[s.index_of("AAPL")]), rtol=1e-5)


def test_dotted_tickers_do_not_share_a_file(fake):
    patterns, _ = fake
    assert patterns._adhoc_store("SAP.DE").with_suffix(".npz") != patterns._adhoc_store("SAP").with_suffix(".npz")


def test_old_adhoc_stores_are_pruned(fake):
    import os
    patterns, _ = fake
    old = patterns._stores() / "adhoc_OLD.npz"
    old.write_bytes(b"x")
    os.utime(old, (patterns.time.time() - 5 * 86400,) * 2)
    patterns._adhoc_store("ZZZ")
    assert not old.exists() and (patterns._stores() / "adhoc_ZZZ.npz").exists()
