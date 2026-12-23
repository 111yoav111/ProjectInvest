"""How often the app asks its sources: every refresh the user chose, and never a long list again when a short one will do."""
from __future__ import annotations

from unittest.mock import MagicMock

from invest import prices
from invest.disclosures import oge
from invest.prices import QuoteCache


def test_a_price_is_new_at_every_refresh(provider, monkeypatch):
    clock = {"t": 1_800_000_000.0}
    monkeypatch.setattr(prices.time, "time", lambda: clock["t"])
    real, asked = provider.quotes, []

    def slow(tickers):
        asked.append(list(tickers))
        clock["t"] += 0.4                                    # Yahoo takes 0.4 s
        return real(tickers)
    monkeypatch.setattr(provider, "quotes", slow)
    q, t0 = QuoteCache(provider, ttl=60), clock["t"]
    for at in (0, 60, 120):                                  # the page asks every 60 s
        clock["t"] = t0 + at
        q.get(["AAPL"])
    assert len(asked) == 3
    clock["t"] = t0 + 150
    q.get(["AAPL"])
    assert len(asked) == 3


def test_a_refresh_keeps_the_long_oge_list(monkeypatch):
    kept = {"Transaction": (1e12, []), "278T": (1e12, []), "278-T": (1e12, [])}
    monkeypatch.setattr(oge, "_index", dict(kept))
    monkeypatch.setattr(oge, "index", lambda q="Transaction": [])
    oge.stream(MagicMock())
    assert set(oge._index) == {"Transaction"}               # only the two short searches are asked again
