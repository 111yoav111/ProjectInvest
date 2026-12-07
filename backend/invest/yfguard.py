"""A guard for one yfinance bug: when the cookie it saved on this machine has no "A3" entry (Yahoo does not set it
in every region), yfinance raises KeyError('A3') before every request, and company details, news, earnings dates and
bulk downloads all fail. The guard treats such a saved cookie as missing: it drops it and lets yfinance fetch a new one."""
from __future__ import annotations

import logging

log = logging.getLogger(__name__)
_done = False


def install() -> None:
    global _done
    if _done:
        return
    _done = True
    try:
        from yfinance import cache
        from yfinance.data import YfData
    except Exception:                       # another yfinance layout: nothing to guard
        return
    orig = getattr(YfData, "_load_cookie_curlCffi", None)
    if orig is None:
        return

    def load(self, *a, **k):
        try:
            return orig(self, *a, **k)
        except (KeyError, IndexError, AttributeError) as e:
            log.info("yfinance's saved Yahoo cookie is unusable (%r): fetching a new one", e)
            try:
                cache.get_cookie_cache().store("curlCffi", None)
            except Exception:
                pass
            return False

    YfData._load_cookie_curlCffi = load
