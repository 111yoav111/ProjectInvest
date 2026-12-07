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
