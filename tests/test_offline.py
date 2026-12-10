"""When Yahoo does not answer (network down, outage, rate limit) or the market is closed:
saved prices, a second route, partial stock pages and readable errors. All offline."""
import pandas as pd
from fastapi.testclient import TestClient

from invest import prices, stock, yahoo_direct
from invest.app import create_app
from invest.portfolio import Portfolio
from invest.prices import QuoteCache


class Down:
    """A provider whose source is unreachable."""
    name = "down"

    def __init__(self):
        self.errors = {}

    def quotes(self, tickers):
        self.errors.update({t: "Yahoo Finance did not answer: ConnectError" for t in tickers})
        return {}

    def meta(self, t):
        raise ConnectionError("down")


def test_no_prices_are_stored_on_this_machine(db, provider):
    """Prices always come from the data source. After a restart with Yahoo unreachable the holdings
    are still there, listed as missing a price, with the reason; nothing was kept on disk."""
    p = Portfolio(db, QuoteCache(provider))
    p.set_shares("AAPL", 10, 150)
    assert p.snapshot(force=True)["holdings"][0]["price"] == 200.0
    tables = {r["name"] for r in db.all("SELECT name FROM sqlite_master WHERE type='table'")}
    assert "last_quotes" not in tables
    down = Portfolio(db, QuoteCache(Down()))
    snap = down.snapshot(force=True)
    assert snap["holdings"] == [] and snap["missing_quotes"] == ["AAPL"]
    assert "did not answer" in snap["price_errors"]["AAPL"]


def test_quote_falls_back_to_the_direct_route(monkeypatch):
    import yfinance as yf

    class Broken:
        @property
        def fast_info(self):
            raise KeyError("currentTradingPeriod")          # what yfinance raises after a failed download
    monkeypatch.setattr(yf, "Ticker", lambda t: Broken())
    monkeypatch.setattr(yahoo_direct, "quote", lambda t: {"price": 14060.0, "prev_close": 13970.0, "currency": "ILA"})
    p = prices.YFinanceProvider()
    q = p.quotes(["XYZ.TA"])["XYZ.TA"]
    assert (q.price, q.prev_close, q.currency) == (140.6, 139.7, "ILS") and p.errors == {}

    def missing(t):
        raise KeyError("No data found, symbol may be delisted")
    monkeypatch.setattr(yahoo_direct, "quote", missing)
    assert p.quotes(["ZZZQ"]) == {} and "no such symbol" in p.errors["ZZZQ"]

    def unreachable(t):
        raise yahoo_direct.YahooUnavailable("ConnectTimeout")
    monkeypatch.setattr(yahoo_direct, "quote", unreachable)
    assert p.quotes(["GD"]) == {} and "did not answer" in p.errors["GD"]


def test_yfinance_is_paused_after_it_keeps_failing(monkeypatch):
    """A machine where yfinance gets no answers: after 3 failures the app stops asking it for a while."""
    import yfinance as yf
    calls = []

    class Broken:
        @property
        def fast_info(self):
            calls.append(1)
            raise KeyError("currency")
    monkeypatch.setattr(yf, "Ticker", lambda t: Broken())
    monkeypatch.setattr(yahoo_direct, "quote", lambda t: {"price": 10.0, "prev_close": 9.0, "currency": "USD"})
    p = prices.YFinanceProvider(workers=1)
    for t in ["A", "B", "C", "D", "E"]:
        assert p.quotes([t])[t].price == 10.0
    assert len(calls) == 3 and not prices.YF.ok()
    prices.YF.until = 0.0                                   # the pause is over: yfinance is asked again
    p.quotes(["F"])
    assert len(calls) == 4


def test_unknown_symbols_never_pause_yfinance(monkeypatch):
    """A typo or a delisted stock fails on both routes: that is the symbol, not yfinance, so it keeps being asked."""
    import yfinance as yf

    class Broken:
        @property
        def fast_info(self):
            raise KeyError("currency")
    monkeypatch.setattr(yf, "Ticker", lambda t: Broken())

    def no_such(t):
        raise KeyError(t)
    monkeypatch.setattr(yahoo_direct, "quote", no_such)
    p = prices.YFinanceProvider(workers=1)
    for t in ["TYPO1", "TYPO2", "TYPO3", "TYPO4"]:
        assert p.quotes([t]) == {}
    assert prices.YF.ok()


def test_search_falls_back_to_the_direct_route(monkeypatch):
    import yfinance as yf

    def broken(*a, **k):
        raise RuntimeError("curl: (7) Failed to connect to query2.finance.yahoo.com:443")
    monkeypatch.setattr(yf, "Search", broken)
    monkeypatch.setattr(yahoo_direct, "search", lambda q, n=8: [{"symbol": "AAPL", "shortname": "Apple Inc.", "exchDisp": "NASDAQ", "quoteType": "EQUITY"}])
    assert prices.yf_search("apple") == [{"ticker": "AAPL", "name": "Apple Inc.", "exchange": "NASDAQ", "kind": "stock"}]


def test_stock_page_is_built_from_what_loads(monkeypatch, db, provider):
    import yfinance as yf

    class NoDetails:
        @property
        def info(self):
            raise ConnectionError("Failed to connect to query1.finance.yahoo.com:443")

        def history(self, **kw):
            return pd.DataFrame({"Close": [100.0 + i for i in range(60)]}, index=pd.date_range("2026-08-01", periods=60))
    monkeypatch.setattr(yf, "Ticker", lambda t: NoDetails())
    monkeypatch.setattr(yahoo_direct, "quote", lambda t: {"price": 363.46, "prev_close": 363.07, "currency": "USD", "time": 1,
        "name": "General Dynamics Corporation", "exchange": "NYSE", "type": "EQUITY", "low_52w": 306.77, "high_52w": 400.0,
        "day_high": 365.0, "day_low": 360.0, "volume": 1000})
    monkeypatch.setattr(yahoo_direct, "news", lambda t, n=8: [{"title": "Weekend news", "publisher": "X", "url": "https://x.test/a", "time": 1794652620}])
    monkeypatch.setattr("invest.tools.yahoo.news", lambda t, n=8: (_ for _ in ()).throw(ConnectionError("down")))
    monkeypatch.setattr(stock, "analyst_mix", lambda t: {})
    d = stock.detail("GD", QuoteCache(provider))
    assert d["name"] == "General Dynamics Corporation" and d["exchange"] == "NYSE"
    assert d["news"] == [{"title": "Weekend news", "publisher": "X", "url": "https://x.test/a", "time": 1794652620}]
    assert d["range_52w"] == [306.77, 400.0] and d["stats"]["ret_1m"] is not None
    assert any("Company details" in g for g in d["gaps"])


def test_unreachable_yahoo_is_a_readable_503_not_a_crash(db, provider, monkeypatch):
    def boom(t, quotes):
        raise yahoo_direct.YahooUnavailable("Failed to connect to query1.finance.yahoo.com:443")
    monkeypatch.setattr(stock, "detail", boom)
    c = TestClient(create_app(db=db, provider=provider, serve_web=False, background=False), raise_server_exceptions=False)
    r = c.get("/api/stock/GD")
    assert r.status_code == 503 and "not answering" in r.json()["detail"]


def test_a_failed_source_is_named_not_blamed_on_yahoo():
    import httpx
    import requests
    from invest.app import _source_of
    sec = httpx.ConnectError("boom", request=httpx.Request("GET", "https://efts.sec.gov/LATEST/search-index"))
    assert _source_of(sec) == "The SEC"
    wrapped = RuntimeError("read failed")
    wrapped.__cause__ = httpx.ReadTimeout("slow", request=httpx.Request("GET", "https://api.bls.gov/publicAPI/v2/timeseries/data/"))
    assert _source_of(wrapped) == "The BLS"
    assert _source_of(httpx.ConnectError("no request set")) == "Yahoo Finance"          # nothing to name: yfinance's own
    r = requests.exceptions.ConnectionError("x", request=requests.Request("GET", "https://example.org/a").prepare())
    assert _source_of(r) == "example.org"
