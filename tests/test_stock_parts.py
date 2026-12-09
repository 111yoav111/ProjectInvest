"""Stock page parts read side by side, and only what the page shows (offline: yfinance is faked)."""
import pandas as pd

from invest import stock


class FakeTicker:
    """Answers the two analyst parts; anything else the page does not show must not be asked for."""
    asked: list[str] = []

    def __init__(self, t):
        self.t = t

    @property
    def recommendations_summary(self):
        self.asked.append("summary")
        return pd.DataFrame([{"period": "0m", "strongBuy": 3, "buy": 4, "hold": 2, "sell": 1, "strongSell": 0}])

    @property
    def upgrades_downgrades(self):
        self.asked.append("actions")
        now = pd.Timestamp.now().normalize()
        return pd.DataFrame({"Firm": ["A", "B", "C"], "ToGrade": ["Buy", "Hold", "Sell"], "Action": ["up", "main", "down"]},
                            index=pd.DatetimeIndex([now - pd.Timedelta(days=d) for d in (3, 40, 400)], name="GradeDate"))

    def __getattr__(self, name):                      # info, analyst_price_targets, sustainability ...
        raise AssertionError(f"the stock page does not show {name}")


def test_analyst_mix_reads_only_the_counts_and_the_recent_actions(monkeypatch):
    import yfinance as yf
    FakeTicker.asked = []
    monkeypatch.setattr(yf, "Ticker", FakeTicker)
    m = stock.analyst_mix("XYZ")
    assert FakeTicker.asked == ["summary", "actions"]
    assert m["mix"] == {"strong_buy": 3, "buy": 4, "hold": 2, "sell": 1, "strong_sell": 0} and m["buy_pct"] == 0.7
    assert [(x["firm"], x["action"], x["grade"]) for x in m["recent"]] == [("A", "up", "Buy"), ("B", "main", "Hold")]   # 120 days


def test_sector_page_reads_its_parts_side_by_side(monkeypatch):
    import threading
    import time

    import numpy as np
    import yfinance as yf

    from invest import sector
    cfg = sector.table()["sectors"]["Energy"]
    names = cfg["leaders"] + [sector.table()["benchmark"]]
    idx = pd.bdate_range("2025-01-01", periods=300)
    closes = pd.DataFrame({t: 50 + np.arange(300) * (k + 1) / 100 for k, t in enumerate(names)}, index=idx)
    running, most = [0], [0]
    lock, crowd = threading.Lock(), threading.Event()

    def slow(v):                                   # each Yahoo part is held until 4 run at once (one after another: they
        with lock:                                 # never are, and each waits out its 5 s: the test fails, slowly)
            running[0] += 1
            most[0] = max(most[0], running[0])
            if running[0] >= 4:
                crowd.set()
        crowd.wait(5)
        with lock:
            running[0] -= 1
        return v
    monkeypatch.setattr(yf, "download", lambda *a, **k: slow(pd.concat({"Close": closes}, axis=1)))
    monkeypatch.setattr("invest.tools.yahoo._info", lambda t: slow({"shortName": f"{t} Corp", "currency": "USD"}))
    monkeypatch.setattr("invest.tools.yahoo.news", lambda t, n=6: slow({"headlines": [{"title": "Oil", "url": "https://x.test/o"}]}))
    monkeypatch.setattr("invest.stock.detail", lambda t, q: slow({"ticker": t, "news": [{"title": "Fund", "url": "https://x.test/f"}]}))
    d = sector.detail("Energy", None)
    assert most[0] >= 4                                                  # side by side (it was one after another)
    assert [m["ticker"] for m in d["members"]] == cfg["leaders"] and d["members"][0]["name"] == f"{cfg['leaders'][0]} Corp"
    assert [h["title"] for h in d["news"]] == ["Fund", "Oil"] and d["etf_detail"]["news"] == []
    assert d["benchmark"]["ret_1y"] is not None
