"""Planets (PC): a market, the portfolio or the user's own mix drawn as a planet of sectors and stocks.

What a planet needs, all read live and kept in memory (nothing written to disk but the user's own planet list):
- Members: a market's stocks and their sectors from its Wikipedia list (read with Wikipedia's API, with an honest
  User-Agent; facts only: ticker, name, sector), the portfolio's holdings, or tickers the user added.
- Quotes (Yahoo, a batch request per 100 stocks): market cap (dot size), the day's move (heat), analysts' mean rating,
  50/200-day averages, 52-week high, EPS last 12 months and forecast, next earnings day (events ring).
- One year of daily closes (Yahoo through yfinance): the time-lapse, 12-month momentum, and which stocks move together
  beyond the market (correlation of residual returns: each day's return minus the planet's average).
- The bull/bear position is code, never AI: up to five checks, each from -1 to +1 with its own number in words
  (`score`). A saved advisor scan of the stock counts double. Fewer than two checks: no position.
"""
from __future__ import annotations

import datetime as dt
import logging
import math
import re
import threading
import time
import warnings
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from typing import Any, Callable, Optional

log = logging.getLogger(__name__)

# Ready-made markets: Wikipedia pages with the member table (tried in order: Wikipedia moves lists to their own
# pages now and then) and the Yahoo suffix of its exchange.
MARKETS: dict[str, dict] = {
    "sp500": {"name": "S&P 500", "pages": ["List of S&P 500 companies"], "suffix": "", "region": "US"},
    "ndx": {"name": "NASDAQ-100", "pages": ["List of NASDAQ-100 companies", "Nasdaq-100"], "suffix": "", "region": "US"},
    "dow": {"name": "Dow Jones 30", "pages": ["List of Dow Jones Industrial Average companies", "Dow Jones Industrial Average"], "suffix": "", "region": "US"},
    "sp400": {"name": "S&P MidCap 400", "pages": ["List of S&P 400 companies"], "suffix": "", "region": "US"},
    "ftse100": {"name": "FTSE 100", "pages": ["FTSE 100 Index"], "suffix": ".L", "region": "UK"},
    "dax": {"name": "DAX 40", "pages": ["DAX"], "suffix": ".DE", "region": "Germany"},
    "cac40": {"name": "CAC 40", "pages": ["CAC 40"], "suffix": ".PA", "region": "France"},
    "ta35": {"name": "TA-35", "pages": ["TA-35 Index"], "suffix": ".TA", "region": "Israel"},
    # more markets, picked with "+ Market" (each list read and checked on Wikipedia; exchanges that open after 00:00 UTC only,
    # so the phone can date their prices from one batch answer)
    "sp600": {"name": "S&P SmallCap 600", "pages": ["List of S&P 600 companies"], "suffix": "", "region": "US"},
    "tsx60": {"name": "S&P/TSX 60", "pages": ["S&P/TSX 60"], "suffix": ".TO", "region": "Canada"},
    "ftse250": {"name": "FTSE 250", "pages": ["FTSE 250 Index"], "suffix": ".L", "region": "UK"},
    "stoxx50": {"name": "Euro Stoxx 50", "pages": ["EURO STOXX 50"], "suffix": "", "region": "Eurozone"},
    "mdax": {"name": "MDAX", "pages": ["MDAX"], "suffix": ".DE", "region": "Germany"},
    "aex": {"name": "AEX 25", "pages": ["AEX index"], "suffix": ".AS", "region": "Netherlands"},
    "ibex35": {"name": "IBEX 35", "pages": ["IBEX 35"], "suffix": ".MC", "region": "Spain"},
    "ftsemib": {"name": "FTSE MIB", "pages": ["FTSE MIB"], "suffix": ".MI", "region": "Italy"},
    "omxs30": {"name": "OMX Stockholm 30", "pages": ["OMX Stockholm 30"], "suffix": ".ST", "region": "Sweden"},
    "omxh25": {"name": "OMX Helsinki 25", "pages": ["OMX Helsinki 25"], "suffix": ".HE", "region": "Finland"},
    "psi": {"name": "PSI", "pages": ["PSI-20"], "suffix": ".LS", "region": "Portugal"},
}
PRESETS = ["sp500", "ndx"]
WIKI = "https://en.wikipedia.org/w/api.php"
WIKI_REST = "https://en.wikipedia.org/api/rest_v1/page/html/"
UA = "ProjectInvest/1.0 (self-hosted personal portfolio app; reads index member lists)"
MAX_MEMBERS = 900
TTL = 20 * 60                 # quotes and scores: 20 minutes; the member lists: a day
LIST_TTL = 24 * 3600
RETRY = 120                   # a planet with a part missing: tried again after 2 minutes

# GICS / ICB / Yahoo sector names -> the app's names (web/src/sectors.json), so planets from different lists merge.
SECTORS = {
    "information technology": "Technology", "technology": "Technology", "software": "Technology",
    "health care": "Healthcare", "healthcare": "Healthcare", "pharmaceuticals": "Healthcare",
    "financials": "Financial Services", "financial services": "Financial Services", "financial": "Financial Services",
    "banks": "Financial Services", "insurance": "Financial Services", "finance": "Financial Services",
    "consumer discretionary": "Consumer Cyclical", "consumer cyclical": "Consumer Cyclical",
    "consumer staples": "Consumer Defensive", "consumer defensive": "Consumer Defensive",
    "materials": "Basic Materials", "basic materials": "Basic Materials", "basic resources": "Basic Materials",
    "chemicals": "Basic Materials", "mining": "Basic Materials",
    "communication services": "Communication Services", "telecommunications": "Communication Services",
    "telecommunication services": "Communication Services", "media": "Communication Services",
    "industrials": "Industrials", "industrial": "Industrials", "energy": "Energy", "oil & gas": "Energy",
    "utilities": "Utilities", "real estate": "Real Estate",
}


def sector_name(raw: Optional[str]) -> str:
    s = re.sub(r"\s+", " ", (raw or "").strip())
    if not s:
        return "Other"
    k = s.lower()
    if k in SECTORS:
        return SECTORS[k]
    for word, name in SECTORS.items():         # "Industrial Goods & Services", "Banking" ...
        if len(word) > 5 and word in k:
            return name
    for word, name in SECTOR_WORDS:             # ICB sectors on the European lists: "Investment Banking and Brokerage Services" ...
        if word in k:
            return name
    return s[:40]

# Words in finer sector names (ICB sectors, local lists), checked in this order.
SECTOR_WORDS = [
    ("real estate", "Real Estate"), ("reit", "Real Estate"), ("bank", "Financial Services"), ("brokerage", "Financial Services"),
    ("insur", "Financial Services"), ("investment", "Financial Services"), ("credit", "Financial Services"),
    ("asset management", "Financial Services"), ("pharma", "Healthcare"), ("biotech", "Healthcare"), ("medical", "Healthcare"),
    ("health", "Healthcare"), ("software", "Technology"), ("computer", "Technology"), ("semiconductor", "Technology"),
    ("electronic", "Technology"), ("tech", "Technology"), ("telecom", "Communication Services"), ("media", "Communication Services"),
    ("oil", "Energy"), ("gas producers", "Energy"), ("energy", "Energy"), ("electricity", "Utilities"), ("water", "Utilities"),
    ("utilit", "Utilities"), ("gas", "Utilities"), ("mining", "Basic Materials"), ("metal", "Basic Materials"),
    ("chemical", "Basic Materials"), ("paper", "Basic Materials"), ("beverage", "Consumer Defensive"), ("food", "Consumer Defensive"),
    ("tobacco", "Consumer Defensive"), ("personal care", "Consumer Defensive"), ("household", "Consumer Defensive"),
    ("retail", "Consumer Cyclical"), ("travel", "Consumer Cyclical"), ("leisure", "Consumer Cyclical"), ("automo", "Consumer Cyclical"), ("commerce", "Consumer Cyclical"), ("hotel", "Consumer Cyclical"),
    ("touris", "Consumer Cyclical"), ("consumer goods", "Consumer Defensive"), ("logistic", "Industrials"), ("distribution", "Industrials"),
    ("consumer services", "Consumer Cyclical"), ("personal goods", "Consumer Cyclical"), ("apparel", "Consumer Cyclical"),
    ("aerospace", "Industrials"), ("defen", "Industrials"), ("construction", "Industrials"), ("transport", "Industrials"),
    ("support services", "Industrials"), ("engineering", "Industrials"), ("industrial", "Industrials"), ("waste", "Industrials"),
]

# ------------------------------------------------------------------ member lists (Wikipedia)
class _Tables(HTMLParser):
    """Every <table class="wikitable"> as rows of cell text (nested tables are skipped)."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables: list[list[list[str]]] = []
        self.depth = 0
        self.row: Optional[list[str]] = None
        self.cell: Optional[list[str]] = None
        self.skip = 0                          # inside <sup> (footnote marks) or <style>

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "table":
            self.depth += 1
            if self.depth == 1 and "wikitable" in (a.get("class") or ""):
                self.tables.append([])
            elif self.depth == 1:
                self.tables.append(None)       # type: ignore[arg-type]
        elif self.depth == 1 and self.tables and self.tables[-1] is not None:
            if tag == "tr":
                self.row = []
            elif tag in ("td", "th") and self.row is not None:
                self.cell = []
            elif tag in ("sup", "style"):
                self.skip += 1
            elif tag == "br" and self.cell is not None:
                self.cell.append(" ")

    def handle_endtag(self, tag):
        if tag == "table":
            self.depth -= 1
        elif self.depth == 1 and self.tables and self.tables[-1] is not None:
            if tag in ("sup", "style") and self.skip:
                self.skip -= 1
            elif tag in ("td", "th") and self.cell is not None and self.row is not None:
                self.row.append(re.sub(r"\s+", " ", "".join(self.cell)).strip())
                self.cell = None
            elif tag == "tr" and self.row is not None:
                if self.row:
                    self.tables[-1].append(self.row)
                self.row = None

    def handle_data(self, data):
        if self.cell is not None and not self.skip:
            self.cell.append(data)


def _col(head: list[str], *pats: str, avoid: str = "$^") -> Optional[int]:
    for p in pats:
        for i, h in enumerate(head):
            k = h.lower()
            if re.search(p, k) and not re.search(avoid, k):
                return i
    return None


def yahoo_symbol(raw: str, suffix: str) -> Optional[str]:
    """A list's ticker cell as a Yahoo symbol: "BRK.B" -> "BRK-B"; "BT.A" on a ".L" list -> "BT-A.L"."""
    t = re.sub(r"^(nyse|nasdaq|lse|xetra|tase|euronext)\s*:\s*", "", raw.strip(), flags=re.I).split(" ")[0].upper()
    t = t.strip(".,;")
    if not t or not re.fullmatch(r"[A-Z0-9][A-Z0-9.\-]{0,11}", t):
        return None
    if suffix and t.endswith(suffix.upper()):
        return t
    if re.search(r"\.(L|DE|PA|AS|BR|MI|MC|SW|TA|LS|VI|HE|CO|ST|OL|IR)$", t):   # listed with its own exchange (Airbus "AIR.PA" on the DAX)
        return t
    return t.replace(".", "-") + suffix


def parse_members(page_html: str, suffix: str) -> list[dict]:
    """The page's member table: the wikitable with a ticker column and the most rows. [{t, n, s}]."""
    p = _Tables()
    p.feed(page_html)
    best: list[dict] = []
    for tb in (t for t in p.tables if t):
        # the header is the first row with a ticker column (a title row such as "TA-35 Components" can come first)
        at = next((k for k, row in enumerate(tb[:3]) if _col(row, r"^(ticker|symbol)", r"ticker|symbol|epic") is not None), None)
        if at is None:
            continue
        head, tb = tb[at], tb[at:]
        ti = _col(head, r"^(ticker|symbol)", r"ticker|symbol|epic")
        ni = _col(head, r"^(security|company|name|constituent|corporation)", r"company|name|corporation", avoid=r"ticker|symbol")
        si = _col(head, r"gics sector", r"icb industry", r"sector", r"^industry$", r"industry", avoid=r"sub-?(industry|sector)")
        rows, seen = [], set()
        for r in tb[1:]:
            if len(r) <= ti:
                continue
            t = yahoo_symbol(r[ti], suffix)
            if not t or t in seen:
                continue
            seen.add(t)
            rows.append({"t": t, "n": re.sub(r"\s*\[[a-z]{2,3}\]$", "", r[ni] if ni is not None and len(r) > ni else t)[:60],   # "[he]": a link to another language
                         "s": sector_name(r[si] if si is not None and len(r) > si else None)})
        if len(rows) > len(best):
            best = rows
    return best


def _wiki_html(page: str) -> str:
    """The page's HTML from Wikipedia's page API; its action API when that one is busy (both are Wikipedia's own,
    for programs, with this app's own User-Agent)."""
    import httpx
    from urllib.parse import quote

    def get(url: str, params: Optional[dict] = None):
        r = httpx.get(url, params=params, headers={"User-Agent": UA}, timeout=30, follow_redirects=True)
        if r.status_code == 429:                       # busy: wait as Wikipedia asks (a few seconds at most), once
            try:
                wait = min(5.0, float(r.headers.get("retry-after") or 2))
            except ValueError:
                wait = 2.0
            time.sleep(wait)
            r = httpx.get(url, params=params, headers={"User-Agent": UA}, timeout=30, follow_redirects=True)
        return r

    r = get(WIKI_REST + quote(page.replace(" ", "_"), safe=""))
    if r.status_code == 404:
        raise LookupError(f"no Wikipedia page {page!r}")
    if r.status_code < 400:
        return r.text
    r = get(WIKI, {"action": "parse", "page": page, "prop": "text", "format": "json", "formatversion": 2, "redirects": 1})
    if r.status_code == 429:
        raise ConnectionError("Wikipedia is busy (too many requests); the planet tries again in 2 minutes")
    r.raise_for_status()
    return r.json()["parse"]["text"]


_lists: dict[str, tuple[float, list[dict]]] = {}


def market_members(mid: str, fetch: Callable[[str], str] = _wiki_html) -> list[dict]:
    m = MARKETS[mid]
    hit = _lists.get(mid)
    if hit and time.time() - hit[0] < LIST_TTL:
        return hit[1]
    rows: list[dict] = []
    for page in m["pages"]:
        try:
            rows = parse_members(fetch(page), m["suffix"])
        except LookupError:                              # the page is gone: try the next one
            continue
        if len(rows) >= 10:
            break
    if len(rows) < 10:
        raise ValueError(f"The {m['name']} member table was not found on Wikipedia")
    _lists[mid] = (time.time(), rows)
    return rows


# ------------------------------------------------------------------ quotes and closes (Yahoo)
def _yahoo_quotes(symbols: list[str]) -> dict:
    """Yahoo's quotes, a request per 100 stocks, four side by side. Each quote's currency is handed to the price
    provider, so the closes need not look it up again stock by stock (500 lookups: ~18 s of a 500-stock planet).
    {"rows": quotes, "missed": stocks in batches that failed, "error": the first failure} (as the phone's yahooQuotes)."""
    from yfinance.data import YfData
    from .prices import YFinanceProvider

    failed: list[tuple[int, str]] = []

    def batch(part: list[str]) -> list[dict]:
        try:
            d = YfData().get_raw_json("https://query2.finance.yahoo.com/v7/finance/quote",
                                      params={"symbols": ",".join(part), "formatted": "false"})
            return (d.get("quoteResponse") or {}).get("result") or []
        except Exception as e:                       # one batch that fails keeps the others' quotes
            failed.append((len(part), f"{type(e).__name__} {str(e)[:60]}"))
            return []
    parts = [symbols[i:i + 100] for i in range(0, len(symbols), 100)]
    with ThreadPoolExecutor(min(4, max(1, len(parts)))) as ex:
        out = [q for got in ex.map(batch, parts) for q in got]
    YFinanceProvider._cur_cache.update({q["symbol"]: q["currency"] for q in out
                                        if q.get("symbol") and isinstance(q.get("currency"), str) and q["currency"]})
    return {"rows": out, "missed": sum(n for n, _ in failed), "error": failed[0][1] if failed else None}


# Yahoo's sector and name of a stock no list gave one for (added stocks, holdings without a sector): memory only, a day.
_sectors: dict[str, tuple[float, dict]] = {}


def _sector_info(t: str) -> dict:
    hit = _sectors.get(t)
    if hit and time.time() - hit[0] < LIST_TTL:
        return hit[1]
    from .tools.yahoo import _t
    i = _t(t).info or {}
    got = {"sector": i.get("sector"), "shortName": i.get("shortName")}
    if len(_sectors) >= 2000:
        _sectors.pop(next(iter(_sectors)))
    _sectors[t] = (time.time(), got)
    return got


# One year of closes per stock, kept in memory a short while: planets share most of their stocks (the NASDAQ-100 is
# nearly all in the S&P 500), so the next planet downloads only what is new. Public prices, memory only, bounded.
CLOSES_TTL = 15 * 60
CLOSES_MAX = 3000
_closes_memo: dict[str, tuple[float, Any]] = {}
_closes_lock = threading.Lock()


def _yahoo_closes(symbols: list[str], fetch=None, now: Optional[float] = None):
    """13 months of daily closes, through the app's price provider: when yfinance's bulk download fails, each
    ticker is read on the direct route. Stocks read in the last 15 minutes come from memory."""
    import pandas as pd
    symbols = list(dict.fromkeys(symbols))                # each once (SPY can also be a member)
    now = time.time() if now is None else now
    if fetch is None:
        from .prices import YFinanceProvider
        start = (dt.date.today() - dt.timedelta(days=400)).isoformat()
        fetch = lambda syms: YFinanceProvider().history(syms, start)       # noqa: E731
    with _closes_lock:
        have = {t: v[1] for t in symbols if (v := _closes_memo.get(t)) and now - v[0] < CLOSES_TTL}
    todo = [t for t in symbols if t not in have]
    got = fetch(todo) if todo else pd.DataFrame()
    if got is not None and len(got.columns):
        with _closes_lock:
            for t in got.columns:
                col = got[t].dropna()
                if len(col):
                    _closes_memo[t] = (now, col)
            if len(_closes_memo) > CLOSES_MAX:                    # the oldest go
                for k in sorted(_closes_memo, key=lambda k: _closes_memo[k][0])[:len(_closes_memo) - CLOSES_MAX]:
                    _closes_memo.pop(k, None)
    if not have:
        return got
    frames = [pd.DataFrame(have)] + ([got] if got is not None and len(got.columns) else [])
    df = pd.concat(frames, axis=1).sort_index()
    return df[[t for t in symbols if t in df.columns]]


def fill_from_closes(q: dict, s) -> dict:
    """The price, 200-day average, 52-week high and day's change from the closes, for a stock whose Yahoo quote did
    not come (or came without them): its trend can still be scored. All four from the closes, so they share units."""
    s = s.dropna() if s is not None else None
    if s is None or len(s) < 200 or all(q.get(k) is not None for k in ("regularMarketPrice", "twoHundredDayAverage", "fiftyTwoWeekHigh")):
        return q
    px = float(s.iloc[-1])
    chg = (px / float(s.iloc[-2]) - 1) * 100 if float(s.iloc[-2]) else None
    return {**q, "regularMarketPrice": px, "twoHundredDayAverage": float(s.iloc[-200:].mean()),
            "fiftyTwoWeekHigh": float(s.iloc[-252:].max()),
            "regularMarketChangePercent": q.get("regularMarketChangePercent", chg)}


def _fx_rates(currencies: set[str]) -> dict[str, float]:
    """USD per unit of each currency (market caps in USD, so planets of several markets compare)."""
    from .prices import YFinanceProvider, fx_ticker
    want = {c: fx_ticker(c, "USD") for c in currencies if c and c != "USD"}
    qs = YFinanceProvider().quotes(list(want.values())) if want else {}
    return {"USD": 1.0, **{c: qs[t].price for c, t in want.items() if t in qs and qs[t].price}}


# ------------------------------------------------------------------ the bull/bear score (code)
def _num(x) -> Optional[float]:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(v) or math.isinf(v) else v


def _clip(x: float) -> float:
    return max(-1.0, min(1.0, x))


def _pct(x: float) -> str:
    return f"{x * 100:+.0f}%"


RATING_WORDS = {1: "Strong Buy", 2: "Buy", 3: "Hold", 4: "Underperform", 5: "Sell"}


def score(q: dict, mom: Optional[float], median_mom: Optional[float], scan: Optional[dict] = None) -> dict:
    """The stock's place from bearish (-1) to bullish (+1): the weighted mean of the checks that have data.
    q: the Yahoo quote; mom: its 12-1 month return; median_mom: the planet's median; scan: a saved advisor scan."""
    parts: list[dict] = []
    m = re.match(r"\s*([\d.]+)", str(q.get("averageAnalystRating") or ""))
    r = _num(m.group(1)) if m else None
    if r is not None and 1 <= r <= 5:                     # 1 Strong Buy ... 5 Sell; 2.5 sits in the middle
        parts.append({"k": "analysts", "w": 1, "s": _clip((2.5 - r) / 1.0),
                      "text": f"Analysts' mean rating {r:.1f} ({RATING_WORDS[min(5, max(1, round(r)))]})"})
    px, ma200, hi = (_num(q.get(k)) for k in ("regularMarketPrice", "twoHundredDayAverage", "fiftyTwoWeekHigh"))
    if px and ma200 and hi:
        a, b = px / ma200 - 1, px / hi - 1
        parts.append({"k": "trend", "w": 1, "s": _clip((_clip(a / 0.15) + _clip((b + 0.15) / 0.15)) / 2),
                      "text": f"Price {_pct(a)} vs its 200-day average, " + ("at a new 52-week high" if b >= 0 else f"{abs(b) * 100:.0f}% below its 52-week high")})
    if mom is not None and median_mom is not None:
        rel = mom - median_mom
        parts.append({"k": "momentum", "w": 1, "s": _clip(rel / 0.3),
                      "text": f"12-month return {_pct(mom)} (this planet's median {_pct(median_mom)})"})
    ttm, fwd = _num(q.get("epsTrailingTwelveMonths")), _num(q.get("epsForward"))
    # Tel Aviv: the past year's EPS comes in shekels and the forecast in the currency the company reports in (Teva: dollars)
    mixed = q.get("currency") == "ILA" and q.get("financialCurrency") not in (None, "ILS")
    if ttm is not None and fwd is not None and not mixed:
        if ttm > 0:
            g = fwd / ttm - 1
            parts.append({"k": "outlook", "w": 1, "s": _clip(g / 0.25), "text": f"Next-year EPS forecast {_pct(g)} vs the last 12 months"})
        elif fwd > 0:
            parts.append({"k": "outlook", "w": 1, "s": 0.5, "text": "Forecast to turn a profit next year (a loss in the last 12 months)"})
        else:
            parts.append({"k": "outlook", "w": 1, "s": -0.75, "text": "Losses in the last 12 months and forecast for next year"})
    if scan:
        bu, be = int(scan.get("bull") or 0), int(scan.get("bear") or 0)
        if bu + be:
            stance = f"; AI stance: {scan['stance']}" if scan.get("stance") else ""
            parts.append({"k": "scan", "w": 2, "s": (bu - be) / (bu + be), "report": scan.get("id"),
                          "text": f"Advisor scan {scan.get('date', '')}: {bu} bullish, {be} bearish votes{stance}"})
    w = sum(p["w"] for p in parts)
    val = round(sum(p["w"] * p["s"] for p in parts) / w, 3) if len(parts) >= 2 else None
    for p in parts:
        p["s"] = round(p["s"], 2)
    return {"score": val, "parts": parts}


def saved_scans(db, days: int = 60) -> dict[str, dict]:
    """Each stock's latest one-stock advisor scan (within `days`) that has code votes: {T: {bull, bear, stance, date, id}}."""
    import json
    since = (dt.date.today() - dt.timedelta(days=days)).isoformat()
    out: dict[str, dict] = {}
    for r in db.all("SELECT id, created_at, tickers, body FROM reports WHERE kind IN ('scan','analysis') AND created_at >= ? "
                    "ORDER BY created_at DESC", (since,)):
        ts = [t for t in (r["tickers"] or "").split(",") if t]
        if len(ts) != 1 or ts[0] in out:
            continue
        try:
            b = json.loads(r["body"])
        except ValueError:
            continue
        tally = (((b.get("votes") or {}).get(ts[0]) or {}).get("tally") or {})
        if tally:
            out[ts[0]] = {"bull": tally.get("bull", 0), "bear": tally.get("bear", 0), "id": r["id"], "date": str(r["created_at"])[:10],
                          "stance": ((b.get("ai_opinion") or {}).get("stance") or "")[:60]}
    return out


# ------------------------------------------------------------------ links: what moves together beyond the market
def log_returns(closes):
    """Daily log returns, each stock on its own trading days: a day the stock did not trade (its exchange's holiday on a
    planet that mixes markets, a bad print taken out) is a gap, and the next close's return spans it (the move is kept,
    not lost with the day after it). Days without a close stay empty. numpy array (days x stocks), first row empty."""
    import numpy as np
    c = closes.to_numpy(dtype=float, copy=True)
    c[~(c > 0)] = np.nan                                  # a zero or negative close is no price
    have = ~np.isnan(c)
    # the last close up to each day (forward fill along the days)
    idx = np.where(have, np.arange(len(c))[:, None], 0)
    np.maximum.accumulate(idx, axis=0, out=idx)
    prev = np.take_along_axis(c, idx, axis=0)             # the last close up to and including each day
    out = np.full(c.shape, np.nan)
    with np.errstate(invalid="ignore", divide="ignore"):
        out[1:] = np.log(c[1:] / prev[:-1])               # NaN where today has no close or nothing came before
    return out


def pair_corr(x, min_periods: int):
    """Pearson correlation of every pair of columns over the days both have (pairwise complete, as pandas'
    DataFrame.corr(min_periods=...)), built from five matrix products instead of a loop over pairs: 10x faster for a
    500-stock planet. Pairs with fewer than `min_periods` shared days are NaN."""
    import numpy as np
    m = ~np.isnan(x)
    if m.all():                                           # no gaps: one plain product
        n = len(x)
        z = x - x.mean(axis=0)
        sd = np.sqrt((z * z).sum(axis=0))
        den = np.outer(sd, sd)
        with np.errstate(invalid="ignore", divide="ignore"):
            r = np.where(den > 0, (z.T @ z) / den, np.nan)
        if n < min_periods:
            r[:] = np.nan
        return np.clip(r, -1, 1)
    mf = m.astype(float)
    z = np.where(m, x - np.nanmean(x, axis=0), 0.0)       # centred first: the sums below stay small and exact
    n = mf.T @ mf                                         # shared days
    sx = z.T @ mf                                         # sx[i, j]: sum of x_i over the days i and j share
    sxx = (z * z).T @ mf
    sxy = z.T @ z
    with np.errstate(invalid="ignore", divide="ignore"):
        cov = sxy - sx * sx.T / n
        vx = sxx - sx * sx / n
        den = vx * vx.T
        r = np.where(den > 0, cov / np.sqrt(den), np.nan)  # a flat line (no moves) correlates with nothing
    r[n < min_periods] = np.nan
    return np.clip(r, -1, 1)


def links(closes, sectors: dict[str, str], top: int = 2, min_r: float = 0.45) -> tuple[list, list]:
    """Stock pairs whose residual daily returns (minus the planet's average that day) correlate at `min_r` or more over
    the last year, at most `top` per stock: [[a, b, r]]. And sector pairs (each sector's residual average): the
    strongest partner of each sector at 0.3 or more."""
    import numpy as np
    if closes is None or closes.shape[1] < 3:
        return [], []
    ret = log_returns(closes)[-252:]
    keep = (~np.isnan(ret)).sum(axis=0) >= 150
    if keep.sum() < 3:
        return [], []
    ret = ret[:, keep]
    names = [t for t, k in zip(closes.columns, keep) if k]
    with warnings.catch_warnings():                       # a day no stock traded: empty, not a warning
        warnings.simplefilter("ignore", RuntimeWarning)
        day = np.nanmean(ret, axis=1)                     # the planet's average move each day
    resid = ret - day[:, None]
    c = pair_corr(resid, 150)
    np.fill_diagonal(c, np.nan)
    c = np.nan_to_num(c, nan=-1)
    k = min(top, len(names) - 1)
    best = np.argpartition(-c, k - 1, axis=1)[:, :k]      # each stock's strongest partners
    pairs: dict[tuple[str, str], float] = {}
    for i, a in enumerate(names):
        for j in best[i]:
            if c[i, j] >= min_r:
                pairs[tuple(sorted((a, names[j])))] = round(float(c[i, j]), 2)
    stock = [[a, b, r] for (a, b), r in sorted(pairs.items(), key=lambda x: -x[1])]
    groups = sorted({sectors.get(t, "Other") for t in names})
    cols = [[i for i, t in enumerate(names) if sectors.get(t, "Other") == s] for s in groups]
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        by = np.column_stack([np.nanmean(resid[:, ix], axis=1) for ix in cols]) if cols else np.empty((len(resid), 0))
    sec: dict[tuple[str, str], float] = {}
    if by.shape[1] >= 3:
        sc = pair_corr(by, 150)
        np.fill_diagonal(sc, np.nan)
        sc = np.nan_to_num(sc, nan=-1)
        for i, a in enumerate(groups):
            j = int(np.argmax(sc[i]))
            if sc[i, j] >= 0.3:
                sec[tuple(sorted((a, groups[j])))] = round(float(sc[i, j]), 2)
    return stock, [[a, b, r] for (a, b), r in sec.items()]


# ------------------------------------------------------------------ building a planet
def _ts_day(x) -> Optional[str]:
    v = _num(x)
    return dt.datetime.fromtimestamp(v, dt.timezone.utc).date().isoformat() if v else None


def build(spec: dict, *, holdings: list[dict], db=None, progress: Callable[[str, float], None] = lambda s, p: None,
          members_of: Callable[[str], list[dict]] = market_members, quotes_of: Callable[[list[str]], Any] = _yahoo_quotes,
          closes_of=_yahoo_closes, fx_of: Callable[[set[str]], dict[str, float]] = _fx_rates,
          sector_of: Callable[[str], dict] = _sector_info,
          today: Optional[dt.date] = None) -> dict:
    """spec: {"markets": [ids], "tickers": [T], "portfolio": bool, "sectors": [names to keep] | None}."""
    from .prices import normalize_currency
    today = today or dt.date.today()
    members: dict[str, dict] = {}
    errors: list[str] = []
    progress("members", 0.05)
    for mid in [m for m in dict.fromkeys(spec.get("markets") or []) if m in MARKETS]:
        try:
            for r in members_of(mid):
                members.setdefault(r["t"], {**r, "mk": []})["mk"].append(mid)
        except Exception as e:       # one list that cannot be read does not stop the others
            errors.append(f"{MARKETS[mid]['name']}: {str(e)[:120]}")
    if spec.get("portfolio"):
        for h in holdings:
            t = h["ticker"]
            m = members.setdefault(t, {"t": t, "n": h.get("name") or t, "s": sector_name(h.get("sector")), "mk": []})
            m["mk"].append("portfolio")
            m["pos"] = _num(h.get("value"))                # the user's holding, in the portfolio's base currency
    for t in dict.fromkeys(spec.get("tickers") or []):
        members.setdefault(t, {"t": t, "n": t, "s": "Other", "mk": []})["mk"].append("added")
    # a sector filter keeps stocks whose sector is not known yet ("Other"): Yahoo's sector is read below, then they are filtered
    keep = set(spec.get("sectors") or [])
    if keep:
        members = {t: m for t, m in members.items() if m["s"] in keep or m["s"] == "Other"}
    # past the limit, the user's own stocks (holdings, added) stay and the markets' last ones go
    syms = sorted(members, key=lambda t: 0 if {"portfolio", "added"} & set(members[t]["mk"]) else 1)[:MAX_MEMBERS]
    progress("quotes", 0.15)
    quotes: dict[str, dict] = {}
    try:
        got = quotes_of(syms)                             # a list, or {"rows", "missed", "error"} (some batches failed)
        rows = got if isinstance(got, list) else got["rows"]
        quotes = {q["symbol"]: q for q in rows if q.get("symbol")}
        if isinstance(got, dict) and got.get("missed"):
            errors.append(f"Ratings and market caps (Yahoo) did not load for {got['missed']} of {len(syms)} stocks"
                          + (f" ({got['error']})" if got.get("error") else ""))
    except Exception as e:
        errors.append(f"Ratings and market caps (Yahoo) did not load: {type(e).__name__} {str(e)[:100]}")
    # The year of closes is the long part (a 500-stock download: ~25 s): it starts now, and the exchange rates and the
    # sectors of added stocks are read while it runs.
    progress("history", 0.35)
    bg = ThreadPoolExecutor(1)
    closes_job = bg.submit(closes_of, list(dict.fromkeys(syms + ["SPY"])))
    bg.shutdown(wait=False)
    fx = fx_of({normalize_currency(q["currency"], None)[0] for q in quotes.values() if q.get("currency")})   # ILA (agorot) -> ILS
    unknown = [t for t in syms if members[t]["s"] == "Other"]
    if unknown:                                           # tickers the user added: Yahoo's sector
        with ThreadPoolExecutor(6) as ex:
            for t, i in zip(unknown, ex.map(lambda t: _safe(lambda: sector_of(t)), unknown)):
                members[t]["s"] = sector_name((i or {}).get("sector"))
                if members[t]["n"] == t and (i or {}).get("shortName"):
                    members[t]["n"] = i["shortName"][:60]
    if keep:
        syms = [t for t in syms if members[t]["s"] in keep]
        members = {t: m for t, m in members.items() if m["s"] in keep or t not in unknown}
    closes = None
    try:
        closes = closes_job.result()
    except Exception as e:
        errors.append(f"Price history did not load: {type(e).__name__} {str(e)[:100]}")
    progress("scores", 0.85)
    moms: dict[str, float] = {}
    if closes is not None and len(closes) > 253:
        for t in syms:
            if t in closes:
                s = closes[t].dropna()
                if len(s) > 253 and s.iloc[-253] > 0:
                    moms[t] = float(s.iloc[-22] / s.iloc[-253] - 1)
    med = sorted(moms.values())[len(moms) // 2] if len(moms) >= 5 else None
    scans = saved_scans(db) if db is not None else {}
    soon = (today + dt.timedelta(days=21)).isoformat()
    out = []
    for t in syms:
        m, q = members[t], quotes.get(t, {})
        if closes is not None and t in closes:
            q = fill_from_closes(q, closes[t])
        cur_raw = q.get("currency")
        # the quote's currency can be a minor unit (GBp, ILA), but Yahoo gives marketCap in the major one (pounds, shekels)
        cur, cap = (normalize_currency(cur_raw, None)[0], _num(q.get("marketCap"))) if cur_raw else (None, None)
        rate = fx.get(cur or "", None)
        sc = score(q, moms.get(t), med, scans.get(t))
        # Yahoo's earningsTimestamp is often the LAST report and ...Start the next one: the nearest day still ahead
        earn = min((d for d in (_ts_day(q.get("earningsTimestamp")), _ts_day(q.get("earningsTimestampStart")))
                    if d and today.isoformat() <= d <= soon), default=None)
        out.append({"t": t, "n": (q.get("shortName") or m["n"])[:60] if m["n"] == t else m["n"], "s": m["s"], "mk": m["mk"],
                    "cap": round(cap * rate) if cap and rate else None, "cur": cur,
                    "chg": _num(q.get("regularMarketChangePercent")), **sc,
                    "earn": earn,
                    **({"pos": round(m["pos"], 2) if m.get("pos") is not None else None} if "pos" in m else {})})
    stock_links, sector_links = [], []
    series = None
    if closes is not None and len(closes):
        tail = closes.iloc[-130:]
        series = {"dates": [d.date().isoformat() if hasattr(d, "date") else str(d)[:10] for d in tail.index],
                  "c": {t: [None if v != v else float(f"{v:.5g}") for v in tail[t].tolist()] for t in tail.columns if t in members or t == "SPY"}}
        try:
            stock_links, sector_links = links(closes[[t for t in syms if t in closes]], {t: members[t]["s"] for t in syms})
        except Exception as e:
            errors.append(f"Links: {str(e)[:120]}")
    progress("done", 1.0)
    return {"members": out, "links": stock_links, "sector_links": sector_links, "series": series, "errors": errors,
            "truncated": len(members) > MAX_MEMBERS, "as_of": time.time(),
            "sources": ["Members: Wikipedia lists (CC BY-SA)" if spec.get("markets") else None, "Prices and ratings: Yahoo Finance"]}


def _safe(f):
    try:
        return f()
    except Exception:
        return None


# ------------------------------------------------------------------ jobs: one per planet spec, served while they run
def spec_key(spec: dict) -> str:
    return "|".join([",".join(sorted(m for m in spec.get("markets") or [] if m in MARKETS)),
                     ",".join(sorted({str(t).upper() for t in spec.get("tickers") or []})),
                     "p" if spec.get("portfolio") else "", ",".join(sorted(spec.get("sectors") or []))])


class Jobs:
    def __init__(self):
        self.lock = threading.Lock()
        self.jobs: dict[str, dict] = {}

    def get(self, spec: dict, run: Callable[[dict, Callable[[str, float], None]], dict]) -> dict:
        """The planet's data when ready (a fresh build starts in the background after TTL), else its progress."""
        key = spec_key(spec)
        with self.lock:
            j = self.jobs.get(key)
            # a planet missing a part (a list or the quotes did not load) is built again after 2 minutes, not 20
            age = time.time() - j["data"]["as_of"] if j and j.get("data") else 0
            stale = not j or (j.get("data") and age > (RETRY if j["data"].get("errors") else TTL)) or (j.get("error") and time.time() - j["at"] > 60)
            if stale and not (j and j.get("running")):
                j = {**(j or {}), "running": True, "stage": "members", "p": 0.0, "at": time.time(), "error": None}
                self.jobs[key] = j
                if len(self.jobs) > 12:                  # memory only: the oldest planets go
                    idle = [k for k in self.jobs if k != key and not self.jobs[k].get("running")]   # a running build is never dropped
                    for k in sorted(idle, key=lambda k: self.jobs[k]["at"])[:len(self.jobs) - 12]:
                        self.jobs.pop(k, None)
                threading.Thread(target=self._run, args=(key, spec, run), daemon=True).start()
            j = self.jobs[key]
            if j.get("data"):
                return {"state": "ready", **j["data"], "refreshing": bool(j.get("running"))}
            if j.get("error"):
                return {"state": "error", "error": j["error"]}
            return {"state": "loading", "stage": j["stage"], "progress": round(j["p"], 2)}

    def _run(self, key: str, spec: dict, run):
        def prog(stage: str, p: float):
            with self.lock:
                self.jobs.get(key, {}).update(stage=stage, p=p)
        try:
            data = run(spec, prog)
            with self.lock:
                self.jobs.get(key, {}).update(data=data, running=False, error=None)
        except Exception as e:  # noqa: BLE001 - shown to the user (as text), the next request retries after a minute
            log.warning("planet %s failed: %s", key, e)
            with self.lock:
                self.jobs.get(key, {}).update(running=False, error=str(e)[:200], at=time.time())


JOBS = Jobs()
