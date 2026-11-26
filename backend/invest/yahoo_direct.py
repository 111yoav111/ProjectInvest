"""Plain Yahoo Finance requests, used when yfinance fails.

yfinance pins some calls to one Yahoo server (query1) and reports a failed
download as "possibly delisted". When that server does not answer, these
helpers ask the other one (query2 first, then query1): the same approach the
phone app uses. They return plain dicts and raise `YahooUnavailable` (no answer
from either server) or `KeyError` (Yahoo says the symbol does not exist).
"""
from __future__ import annotations

import time
from typing import Any, Optional

HOSTS = ("https://query2.finance.yahoo.com", "https://query1.finance.yahoo.com")
# Yahoo answers 429 to a full browser string without a browser's cookies, but serves the short form.
# Both are tried, on both servers, before giving up.
UAS = ("Mozilla/5.0", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36")
TIMEOUT = 8.0


class YahooUnavailable(ConnectionError):
    """Neither Yahoo server answered (network down, Yahoo outage, or rate limit)."""


def _get(path: str, params: dict) -> dict:
    import httpx
    last: Optional[Exception] = None
    down: set[str] = set()                      # servers that did not answer at all: another User-Agent will not help
    for host, ua in ((h, u) for u in UAS for h in HOSTS):
        if host in down:
            continue
        try:
            r = httpx.get(host + path, params=params, headers={"User-Agent": ua}, timeout=TIMEOUT, follow_redirects=True)
        except httpx.HTTPError as e:            # connect / read timeout, DNS, TLS: try the other server
            last = e
            down.add(host)
            continue
        if r.status_code == 404:
            try:
                desc = (r.json().get("chart") or {}).get("error", {}).get("description")
            except Exception:
                desc = None
            raise KeyError(desc or "symbol not found")
        if r.status_code >= 400:                # 429 rate limit, 5xx: try the other server
            last = YahooUnavailable(f"HTTP {r.status_code}")
            continue
        return r.json()
    raise YahooUnavailable(f"Yahoo Finance did not answer ({str(last)[:120] or type(last).__name__})")


def chart(ticker: str, rng: str = "1d", interval: str = "5m", prepost: bool = False,
          period1: Optional[int] = None, period2: Optional[int] = None) -> dict:
    """One chart result: {"meta": {...}, "timestamp": [...], "indicators": {...}}.
    With period1/period2 (epoch seconds) it covers exactly those dates; Yahoo then keeps the bar size asked
    (with a long `range` such as "max" it switches daily bars to monthly by itself)."""
    params: dict = {"interval": interval, "includePrePost": str(prepost).lower()}
    if period1 is not None:
        params.update(period1=int(period1), period2=int(period2 if period2 is not None else time.time()))
    else:
        params["range"] = rng
    j = _get(f"/v8/finance/chart/{ticker}", params)
    res = ((j.get("chart") or {}).get("result") or [None])[0]
    if not res:
        err = (j.get("chart") or {}).get("error") or {}
        raise KeyError(err.get("description") or f"No data for {ticker}")
    return res


def quote(ticker: str) -> dict:
    """Last price, previous close and currency (raw Yahoo currency, e.g. ILA for agorot).
    On days the market is closed this is the last session's close, like the rest of the app."""
    m = chart(ticker, "1d", "5m")["meta"]
    price = m.get("regularMarketPrice")
    if price is None:
        raise KeyError(f"No price for {ticker}")
    return {"price": float(price), "prev_close": m.get("previousClose") or m.get("chartPreviousClose"),
            "currency": m.get("currency") or "USD", "time": m.get("regularMarketTime"),
            "name": m.get("longName") or m.get("shortName"), "exchange": m.get("fullExchangeName") or m.get("exchangeName"),
            "type": m.get("instrumentType"), "low_52w": m.get("fiftyTwoWeekLow"), "high_52w": m.get("fiftyTwoWeekHigh"),
            "day_high": m.get("regularMarketDayHigh"), "day_low": m.get("regularMarketDayLow"), "volume": m.get("regularMarketVolume")}


def search(query: str, limit: int = 8) -> list[dict[str, Any]]:
    """Symbols matching a name or a symbol (Yahoo's search endpoint), in yfinance's shape (symbol, shortname, ...)."""
    j = _get("/v1/finance/search", {"q": query, "quotesCount": limit, "newsCount": 0, "listsCount": 0})
    return [q for q in j.get("quotes") or [] if q.get("symbol")][:limit]


def news(ticker: str, limit: int = 8) -> list[dict[str, Any]]:
    """Headlines from Yahoo's search endpoint, newest first, each with its publish time (epoch seconds).
    News keeps coming on weekends and holidays, so this never depends on the market being open."""
    j = _get("/v1/finance/search", {"q": ticker, "quotesCount": 0, "newsCount": limit + 6, "listsCount": 0})
    out = []
    base = ticker.split(".")[0].split("-")[0].upper()
    for n in j.get("news") or []:
        url = n.get("link")
        tags = [str(t).upper() for t in n.get("relatedTickers") or []]
        # The search matches any text; keep the headlines Yahoo tagged with this stock (or that name its symbol).
        about = ticker.upper() in tags or (len(base) > 1 and any(t.split(".")[0].split("-")[0] == base for t in tags)) \
            or (len(base) >= 3 and base.lower() in str(n.get("title") or "").lower().split())
        if n.get("title") and str(url or "").startswith("http") and about:
            out.append({"title": n["title"], "publisher": n.get("publisher"), "url": url, "time": n.get("providerPublishTime")})
    out.sort(key=lambda x: x.get("time") or 0, reverse=True)
    return out[:limit]

