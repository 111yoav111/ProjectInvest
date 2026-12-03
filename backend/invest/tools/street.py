"""`street`: estimate revisions and price-target dispersion from Yahoo's analyst data (the route `ratings` already
uses). Yahoo's consensus cannot be checked against a second source: the labels say so by citing Yahoo.

  python -m invest.tools street NVDA
"""
from __future__ import annotations

from typing import Any, Optional

from . import signals as S
from ._util import clean, yahoo_url


def _cell(df: Any, row: str, col: str) -> Optional[float]:
    try:
        v = df.loc[row, col]
        return None if v is None or v != v else float(v)
    except Exception:
        return None


def judge(trend: Any, revs: Any, est: Any, targets: dict, n_opinions: Optional[int], asof: Optional[str] = None) -> dict:
    """trend: eps_trend (rows 0q, +1q, 0y, +1y; columns current, 90daysAgo ...); revs: eps_revisions (upLast30days,
    downLast30days); est: earnings_estimate (numberOfAnalysts); targets: analyst_price_targets (high, low, mean)."""
    n = _cell(est, "+1y", "numberOfAnalysts")
    rev = S.revisions(_cell(trend, "+1y", "current"), _cell(trend, "+1y", "90daysAgo"),
                      _cell(revs, "+1y", "upLast30days"), _cell(revs, "+1y", "downLast30days"),
                      int(n) if n is not None else None, asof)
    disp = S.dispersion((targets or {}).get("high"), (targets or {}).get("low"), (targets or {}).get("mean"), n_opinions, asof)
    return {"rev": rev, "disp": disp}


def street(ticker: str) -> dict:
    from .fresh import _ny
    from .yahoo import FRESH, _info, _t
    t = _t(ticker)
    asof = _ny().date().isoformat()

    def get(name):
        try:
            return getattr(t, name)
        except Exception:
            return None
    try:
        n = _info(ticker, FRESH).get("numberOfAnalystOpinions")
    except Exception:
        n = None
    j = judge(get("eps_trend"), get("eps_revisions"), get("earnings_estimate"), get("analyst_price_targets") or {}, n, asof)
    return clean({"t": ticker, **j, "src": [yahoo_url(ticker, "analysis")]})
