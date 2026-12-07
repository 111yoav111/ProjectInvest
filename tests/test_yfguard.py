def test_yfinance_cookie_without_a3_is_dropped_not_raised(monkeypatch):
    from yfinance import cache
    from yfinance.data import YfData

    from invest import yfguard
    monkeypatch.setattr(YfData, "_load_cookie_curlCffi", YfData._load_cookie_curlCffi)   # restored after the test
    monkeypatch.setattr(yfguard, "_done", False)
    stored = []

    class Cookies:
        def lookup(self, k):
            return {"cookie": {".yahoo.com": {"/": {"GUC": object()}}}}     # saved without its "A3"

        def store(self, k, v):
            stored.append((k, v))
    monkeypatch.setattr(cache, "get_cookie_cache", lambda: Cookies())
    yfguard.install()
    fake = type("D", (), {"_session": object()})()
    assert YfData._load_cookie_curlCffi(fake) is False and stored == [("curlCffi", None)]
