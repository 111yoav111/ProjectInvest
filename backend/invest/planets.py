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
import html
import logging
import math
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from typing import Any, Callable, Optional

log = logging.getLogger(__name__)

# Ready-made markets: a Wikipedia list each (title of the page) and the Yahoo suffix of its exchange.
MARKETS: dict[str, dict] = {
    "sp500": {"name": "S&P 500", "page": "List of S&P 500 companies", "suffix": "", "region": "US"},
    "ndx": {"name": "NASDAQ-100", "page": "Nasdaq-100", "suffix": "", "region": "US"},
    "dow": {"name": "Dow Jones 30", "page": "Dow Jones Industrial Average", "suffix": "", "region": "US"},
    "sp400": {"name": "S&P MidCap 400", "page": "List of S&P 400 companies", "suffix": "", "region": "US"},
    "ftse100": {"name": "FTSE 100", "page": "FTSE 100 Index", "suffix": ".L", "region": "UK"},
    "dax": {"name": "DAX 40", "page": "DAX", "suffix": ".DE", "region": "Germany"},
    "cac40": {"name": "CAC 40", "page": "CAC 40", "suffix": ".PA", "region": "France"},
    "ta35": {"name": "TA-35", "page": "TA-35 Index", "suffix": ".TA", "region": "Israel"},
}
PRESETS = ["sp500", "ndx"]
WIKI = "https://en.wikipedia.org/w/api.php"
UA = "ProjectInvest/1.0 (self-hosted personal portfolio app; reads index member lists)"
MAX_MEMBERS = 900
TTL = 20 * 60                 # quotes and scores: 20 minutes; the member lists: a day
LIST_TTL = 24 * 3600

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
    return s[:40]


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
    return t.replace(".", "-") + suffix


def parse_members(page_html: str, suffix: str) -> list[dict]:
    """The page's member table: the wikitable with a ticker column and the most rows. [{t, n, s}]."""
    p = _Tables()
    p.feed(page_html)
    best: list[dict] = []
    for tb in (t for t in p.tables if t):
        head = tb[0]
        ti = _col(head, r"^(ticker|symbol)", r"ticker|symbol|epic")
        if ti is None:
            continue
        ni = _col(head, r"^(security|company|name|constituent)", r"company|name", avoid=r"ticker|symbol")
        si = _col(head, r"gics sector", r"sector", r"^industry$", r"industry", avoid=r"sub-?industry")
        rows, seen = [], set()
        for r in tb[1:]:
            if len(r) <= ti:
                continue
            t = yahoo_symbol(r[ti], suffix)
            if not t or t in seen:
                continue
            seen.add(t)
            rows.append({"t": t, "n": (r[ni] if ni is not None and len(r) > ni else t)[:60],
                         "s": sector_name(r[si] if si is not None and len(r) > si else None)})
        if len(rows) > len(best):
            best = rows
    return best


def _wiki_html(page: str) -> str:
    import httpx
    r = httpx.get(WIKI, params={"action": "parse", "page": page, "prop": "text", "format": "json", "formatversion": 2,
                                "redirects": 1}, headers={"User-Agent": UA}, timeout=30, follow_redirects=True)
    r.raise_for_status()
    return r.json()["parse"]["text"]


_lists: dict[str, tuple[float, list[dict]]] = {}


def market_members(mid: str, fetch: Callable[[str], str] = _wiki_html) -> list[dict]:
    m = MARKETS[mid]
    hit = _lists.get(mid)
    if hit and time.time() - hit[0] < LIST_TTL:
        return hit[1]
    rows = parse_members(fetch(m["page"]), m["suffix"])
    if len(rows) < 10:
        raise ValueError(f"The {m['name']} list on Wikipedia could not be read")
    _lists[mid] = (time.time(), rows)
    return rows


# ------------------------------------------------------------------ quotes and closes (Yahoo)
def _yahoo_quotes(symbols: list[str]) -> list[dict]:
    from yfinance.data import YfData
    out: list[dict] = []
    for i in range(0, len(symbols), 100):
        d = YfData().get_raw_json("https://query2.finance.yahoo.com/v7/finance/quote",
                                  params={"symbols": ",".join(symbols[i:i + 100]), "formatted": "false"})
        out.extend((d.get("quoteResponse") or {}).get("result") or [])
    return out


def _yahoo_closes(symbols: list[str]):
    import pandas as pd
    import yfinance as yf
    if not symbols:
        return pd.DataFrame()
    df = yf.download(symbols, period="13mo", auto_adjust=True, progress=False, threads=True)["Close"]
    return df.to_frame(symbols[0]) if isinstance(df, pd.Series) else df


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
                      "text": f"Price {_pct(a)} vs its 200-day average, {abs(b) * 100:.0f}% below its 52-week high"})
    if mom is not None and median_mom is not None:
        rel = mom - median_mom
        parts.append({"k": "momentum", "w": 1, "s": _clip(rel / 0.3),
                      "text": f"12-month return {_pct(mom)} (this planet's median {_pct(median_mom)})"})
    ttm, fwd = _num(q.get("epsTrailingTwelveMonths")), _num(q.get("epsForward"))
    if ttm is not None and fwd is not None:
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
def links(closes, sectors: dict[str, str], top: int = 2, min_r: float = 0.45) -> tuple[list, list]:
    """Stock pairs whose residual daily returns (minus the planet's average that day) correlate at `min_r` or more over
    the last year, at most `top` per stock: [[a, b, r]]. And sector pairs (each sector's residual average): the
    strongest partner of each sector at 0.3 or more."""
    import numpy as np
    import pandas as pd
    if closes is None or closes.shape[1] < 3:
        return [], []
    ret = np.log(closes / closes.shift(1)).iloc[-252:]
    ret = ret.loc[:, ret.count() >= 150]
    if ret.shape[1] < 3:
        return [], []
    resid = ret.sub(ret.mean(axis=1), axis=0)
    c = resid.corr(min_periods=150).to_numpy(copy=True)
    names = list(resid.columns)
    np.fill_diagonal(c, np.nan)
    pairs: dict[tuple[str, str], float] = {}
    for i, a in enumerate(names):
        row = np.nan_to_num(c[i], nan=-1)
        for j in np.argsort(row)[::-1][:top]:
            if row[j] >= min_r:
                k = tuple(sorted((a, names[j])))
                pairs[k] = round(float(row[j]), 2)
    stock = [[a, b, r] for (a, b), r in sorted(pairs.items(), key=lambda x: -x[1])]
    by = pd.DataFrame({s: resid[[t for t in names if sectors.get(t) == s]].mean(axis=1)
                       for s in sorted({sectors.get(t, "Other") for t in names}) if any(sectors.get(t) == s for t in names)})
    sec: dict[tuple[str, str], float] = {}
    if by.shape[1] >= 3:
        sc = by.corr(min_periods=150).to_numpy(copy=True)
        np.fill_diagonal(sc, np.nan)
        for i, a in enumerate(by.columns):
            row = np.nan_to_num(sc[i], nan=-1)
            j = int(np.argmax(row))
            if row[j] >= 0.3:
                sec[tuple(sorted((a, by.columns[j])))] = round(float(row[j]), 2)
    return stock, [[a, b, r] for (a, b), r in sec.items()]


# ------------------------------------------------------------------ building a planet
def _ts_day(x) -> Optional[str]:
    v = _num(x)
    return dt.datetime.fromtimestamp(v, dt.timezone.utc).date().isoformat() if v else None


def build(spec: dict, *, holdings: list[dict], db=None, progress: Callable[[str, float], None] = lambda s, p: None,
          members_of: Callable[[str], list[dict]] = market_members, quotes_of: Callable[[list[str]], list[dict]] = _yahoo_quotes,
          closes_of=_yahoo_closes, fx_of: Callable[[set[str]], dict[str, float]] = _fx_rates,
          today: Optional[dt.date] = None) -> dict:
    """spec: {"markets": [ids], "tickers": [T], "portfolio": bool, "sectors": [names to keep] | None}."""
    from .prices import normalize_currency
    today = today or dt.date.today()
    members: dict[str, dict] = {}
    errors: list[str] = []
    progress("members", 0.05)
    for mid in [m for m in spec.get("markets") or [] if m in MARKETS]:
        try:
            for r in members_of(mid):
                members.setdefault(r["t"], {**r, "mk": []})["mk"].append(mid)
        except Exception as e:       # one list that cannot be read does not stop the others
            errors.append(f"{MARKETS[mid]['name']}: {str(e)[:120]}")
    if spec.get("portfolio"):
        for h in holdings:
            t = h["ticker"]
            members.setdefault(t, {"t": t, "n": h.get("name") or t, "s": sector_name(h.get("sector")), "mk": []})["mk"].append("portfolio")
    for t in spec.get("tickers") or []:
        members.setdefault(t, {"t": t, "n": t, "s": "Other", "mk": []})["mk"].append("added")
    keep = set(spec.get("sectors") or [])
    if keep:
        members = {t: m for t, m in members.items() if m["s"] in keep}
    syms = list(members)[:MAX_MEMBERS]
    progress("quotes", 0.15)
    quotes: dict[str, dict] = {}
    try:
        quotes = {q["symbol"]: q for q in quotes_of(syms) if q.get("symbol")}
    except Exception as e:
        errors.append(f"Quotes: {str(e)[:120]}")
    fx = fx_of({str(q.get("currency") or "") for q in quotes.values()} - {""})
    unknown = [t for t in syms if members[t]["s"] == "Other"]
    if unknown:                                           # tickers the user added: Yahoo's sector
        from .tools.yahoo import _info
        with ThreadPoolExecutor(6) as ex:
            for t, i in zip(unknown, ex.map(lambda t: _safe(lambda: _info(t)), unknown)):
                members[t]["s"] = sector_name((i or {}).get("sector"))
                if members[t]["n"] == t and (i or {}).get("shortName"):
                    members[t]["n"] = i["shortName"][:60]
    progress("history", 0.35)
    closes = None
    try:
        closes = closes_of(syms + ["SPY"])
    except Exception as e:
        errors.append(f"Price history: {str(e)[:120]}")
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
        cur_raw = q.get("currency")
        cur, cap = normalize_currency(cur_raw, _num(q.get("marketCap"))) if cur_raw else (None, None)
        rate = fx.get(cur or "", None)
        sc = score(q, moms.get(t), med, scans.get(t))
        earn = _ts_day(q.get("earningsTimestamp")) or _ts_day(q.get("earningsTimestampStart"))
        out.append({"t": t, "n": (q.get("shortName") or m["n"])[:60] if m["n"] == t else m["n"], "s": m["s"], "mk": m["mk"],
                    "cap": round(cap * rate) if cap and rate else None, "cur": cur,
                    "chg": _num(q.get("regularMarketChangePercent")), **sc,
                    "earn": earn if earn and today.isoformat() <= earn <= soon else None})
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
            stale = not j or (j.get("data") and time.time() - j["data"]["as_of"] > TTL) or (j.get("error") and time.time() - j["at"] > 60)
            if stale and not (j and j.get("running")):
                j = {**(j or {}), "running": True, "stage": "members", "p": 0.0, "at": time.time(), "error": None}
                self.jobs[key] = j
                if len(self.jobs) > 12:                  # memory only: the oldest planets go
                    for k in sorted(self.jobs, key=lambda k: self.jobs[k]["at"])[:len(self.jobs) - 12]:
                        if k != key:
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
                self.jobs[key].update(stage=stage, p=p)
        try:
            data = run(spec, prog)
            with self.lock:
                self.jobs[key].update(data=data, running=False, error=None)
        except Exception as e:  # noqa: BLE001 - shown to the user, the next request retries after a minute
            log.warning("planet %s failed: %s", key, e)
            with self.lock:
                self.jobs[key].update(running=False, error=html.escape(str(e)[:200]), at=time.time())


JOBS = Jobs()
