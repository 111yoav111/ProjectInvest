"""Data-code fixes: splits on their ex-date, the split cache across midnight, the held-shares series, and
Yahoo's direct route not waiting twice on a server that does not answer. Offline and date-independent."""
import datetime as dt
import random

import pandas as pd

from invest import yahoo_direct
from invest.portfolio import Portfolio, _held
from invest.prices import QuoteCache


def test_a_trade_from_yesterday_counts_a_split_whose_ex_date_is_today(db, provider):
    today = dt.date.today()
    provider.splits = lambda t: [(today.isoformat(), 10.0)] if t == "AAPL" else []
    pf = Portfolio(db, QuoteCache(provider))
    pf.add_trade("AAPL", "buy", 10, 2000.0, date=(today - dt.timedelta(days=1)).isoformat())
    p = pf.positions()["AAPL"]
    assert p.shares == 100 and p.cost == 20000.0       # today's prices already count the split
    pf.add_trade("NVDA", "buy", 3, 100.0, date=today.isoformat())
    assert pf.positions()["NVDA"].shares == 3          # entered today: already in today's units


def test_split_list_from_an_earlier_day_is_asked_again(provider, monkeypatch):
    calls = []
    provider.splits = lambda t: calls.append(t) or []
    q = QuoteCache(provider)
    q.splits(["AAPL"])
    q.splits(["AAPL"])
    assert calls == ["AAPL"]                           # same day: from memory
    until, day, sp = q._splits["AAPL"]
    q._splits["AAPL"] = (until, (dt.date.fromisoformat(day) - dt.timedelta(days=1)).isoformat(), sp)
    q.splits(["AAPL"])
    assert calls == ["AAPL", "AAPL"]                   # asked yesterday: a split may have taken effect today


def _held_reference(idx, rows):
    d = pd.Series(0.0, index=idx)
    for r in rows:
        when = max(pd.Timestamp(r["date"]), idx[0])
        d.loc[d.index >= when] += r["shares"] if r["side"] == "buy" else -r["shares"]
    return d


def test_held_shares_match_the_day_by_day_count():
    rnd = random.Random(7)
    idx = pd.bdate_range("2021-01-04", periods=300)
    for _ in range(30):
        rows = [{"date": (pd.Timestamp("2020-12-01") + pd.Timedelta(days=rnd.randrange(480))).strftime("%Y-%m-%d"),
                 "side": rnd.choice(["buy", "sell"]), "shares": rnd.choice([0.5, 1.0, 3.0, 10.0])} for _ in range(rnd.randrange(0, 25))]
        got, want = _held(idx, rows), _held_reference(idx, rows)
        assert (got - want).abs().max() < 1e-9
    assert _held(idx, []).eq(0).all()


def test_history_actual_mode_counts_shares_from_each_trade_date(db, provider):
    provider.splits = lambda t: []
    pf = Portfolio(db, QuoteCache(provider))
    start = (dt.date.today() - dt.timedelta(days=60)).isoformat()
    df = provider.history(["BTC-USD"], start)          # crypto: a price every day
    d1, d2 = df.index[5].strftime("%Y-%m-%d"), df.index[20].strftime("%Y-%m-%d")
    pf.add_trade("BTC-USD", "buy", 2, 1.0, date=d1)
    pf.add_trade("BTC-USD", "sell", 1, 1.0, date=d2)
    pts = {p["date"]: p["value"] for p in pf.history(start)["points"]}
    px = df["BTC-USD"]
    assert abs(pts[d1] - 2 * px[d1]) < 1e-6
    assert abs(pts[df.index[19].strftime("%Y-%m-%d")] - 2 * px.iloc[19]) < 1e-6
    assert abs(pts[d2] - 1 * px[d2]) < 1e-6


def test_direct_route_does_not_retry_a_server_that_did_not_answer(monkeypatch):
    import httpx
    tried = []

    def get(url, **kw):
        tried.append(url.split("/v8")[0])
        raise httpx.ConnectTimeout("no answer")
    monkeypatch.setattr(httpx, "get", get)
    try:
        yahoo_direct.chart("AAPL")
    except yahoo_direct.YahooUnavailable:
        pass
    else:
        raise AssertionError("expected YahooUnavailable")
    assert sorted(tried) == sorted(yahoo_direct.HOSTS)     # each server once, not once per User-Agent
