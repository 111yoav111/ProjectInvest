"""Scan areas #2 company, #3 ratings, #4 insiders/institutions, #6 financials,
#7 company news, from Yahoo Finance (free). Each function returns a compact
dict with a `sources` list."""
from __future__ import annotations

import datetime as dt
from typing import Any, Optional

import pandas as pd

from ..prices import MINOR_UNITS, confirm_pe, confirm_yield, drop_bad_prints, normalize_currency, one_currency, unit_fix
from ._util import big, cached, clean, pct, r, yahoo_url

DAY = 86400


def _t(ticker: str):
    """The process's shared yfinance Ticker for `ticker` (yahoo_cache): blocks asking for the same Yahoo data share one read."""
    from .yahoo_cache import ticker as shared
    return shared(ticker)


def _info(ticker: str, ttl_s: float = 6 * 3600) -> dict:
    """Yahoo's company snapshot. Bulk users (screens, peer tables) accept 6 hours;
    the stock being analyzed asks for FRESH (15 minutes)."""
    key, fetch = f"info:{ticker}", lambda: _t(ticker).info or {}
    v = cached(key, ttl_s, fetch)
    # Yahoo sometimes answers with half the snapshot (a price, but no sector, margins or targets): asked again after a
    # minute, never kept for hours.
    return one_currency(cached(key, 60, fetch) if _half(v) and ttl_s > 60 else v)


def _half(i: dict) -> bool:
    # refused: {"trailingPegRatio": None} and nothing else; half: a stock without its business figures
    return not i.get("quoteType") or i.get("quoteType") == "EQUITY" and not any(i.get(k) for k in ("sector", "financialCurrency", "totalRevenue"))


FRESH = 15 * 60


def _minor_div(cur_raw: Optional[str]) -> float:
    """Tel Aviv quotes in agorot, London often in pence: Yahoo's raw prices / this = ILS / GBP,
    the unit `quote` uses (same rule as stock.detail)."""
    return MINOR_UNITS[cur_raw][1] if cur_raw in MINOR_UNITS else 1.0


def _fund(ticker: str, i: dict) -> Optional[dict]:
    """What an ETF or fund costs, how big it is and its largest holdings (None for anything else)."""
    if i.get("quoteType") not in ("ETF", "MUTUALFUND"):
        return None
    top = None
    try:
        h = _t(ticker).funds_data.top_holdings
        top = [[str(s), str(x.get("Name") or ""), pct(x.get("Holding Percent"))] for s, x in h.head(10).iterrows()]
    except Exception:                                   # not every fund lists them
        pass
    return {"cost_pct_year": r(i.get("netExpenseRatio"), 2), "assets": big(i.get("totalAssets")), "category": i.get("category"), "top": top}


# --------------------------------------------------------------------------- #2
def company(ticker: str) -> dict:
    i = _info(ticker, FRESH)
    if not i or (i.get("quoteType") is None and i.get("shortName") is None):
        raise ValueError(f"No data for {ticker}")
    desc = (i.get("longBusinessSummary") or "")
    div = _minor_div(i.get("currency"))
    raw = i.get("currentPrice") or i.get("regularMarketPrice")
    lo, hi = (unit_fix(i.get(k), raw) for k in ("fiftyTwoWeekLow", "fiftyTwoWeekHigh"))   # double-checked units
    cur = normalize_currency(i["currency"], None)[0] if i.get("currency") else None
    return clean({
        "ticker": ticker, "name": i.get("longName") or i.get("shortName"), "type": i.get("quoteType"),
        "sector": i.get("sector"), "industry": i.get("industry"), "country": i.get("country"),
        "exchange": i.get("exchange"), "currency": cur, "fin_currency": i.get("financialCurrency"), "fund": _fund(ticker, i), "employees": i.get("fullTimeEmployees"),
        "website": i.get("website"),
        "about": desc[:420] + ("…" if len(desc) > 420 else ""),
        "market_cap": big(i.get("marketCap")),
        "range_52w": [r(lo / div) if lo else lo, r(hi / div) if hi else hi],
        "off_52w_high_pct": pct(raw / hi - 1) if hi and raw else None,
        "valuation": {
            "pe_ttm": r(confirm_pe(i, "trailingPE", "trailingEps", raw / div if raw else 0, cur), 1),
            "pe_fwd": r(confirm_pe(i, "forwardPE", "forwardEps", raw / div if raw else 0, cur), 1), "peg": r(i.get("trailingPegRatio"), 2),
            "ps": r(i.get("priceToSalesTrailing12Months"), 1), "pb": r(i.get("priceToBook"), 1),
            "ev_ebitda": r(i.get("enterpriseToEbitda"), 1),
        },
        "profitability_pct": {
            "gross_margin": pct(i.get("grossMargins")), "op_margin": pct(i.get("operatingMargins")),
            "net_margin": pct(i.get("profitMargins")), "roe": pct(i.get("returnOnEquity")),
        },
        "growth_yoy_pct": {"revenue": pct(i.get("revenueGrowth")), "earnings": pct(i.get("earningsGrowth"))},
        "balance": {"cash": big(i.get("totalCash")), "debt": big(i.get("totalDebt")),
                    "debt_to_equity": r(i.get("debtToEquity"), 0), "current_ratio": r(i.get("currentRatio"), 2)},
        "dividend_yield_pct": r(confirm_yield(i.get("dividendYield"), i.get("dividendRate"), raw), 2), "beta": r(i.get("beta"), 2),
        "short_pct_float": pct(i.get("shortPercentOfFloat")),
        "note": "Ratios are a snapshot (up to 15 min old) and no price is given here: take the price from `quote`.",
        "sources": [yahoo_url(ticker, "profile"), yahoo_url(ticker, "key-statistics")],
    })


# --------------------------------------------------------------------------- #3
def targets(t: Any, i: dict) -> dict:
    """Analysts' price targets: Yahoo's own block, or the same figures from the snapshot when that block did not load."""
    try:
        pt = t.analyst_price_targets or {}
    except Exception:
        pt = {}
    if pt.get("mean"):
        return pt
    got = {k: i.get(f"target{k.title()}Price") for k in ("mean", "median", "low", "high")}
    return {**pt, **got, "current": pt.get("current") or i.get("currentPrice")} if got["mean"] else pt


def ratings(ticker: str) -> dict:
    t = _t(ticker)
    i = _info(ticker, FRESH)
    out: dict[str, Any] = {"ticker": ticker}
    try:
        rs = t.recommendations_summary
        if rs is not None and len(rs):
            row = rs.iloc[0]
            counts = {k: int(row[k]) for k in ("strongBuy", "buy", "hold", "sell", "strongSell") if k in row}
            out["analysts_now"] = counts
            n = sum(counts.values())
            if n:
                out["share_buy_pct"] = round(100 * (counts.get("strongBuy", 0) + counts.get("buy", 0)) / n)
            if len(rs) > 3:
                old = rs.iloc[3]
                out["buy_count_3m_ago"] = int(old.get("strongBuy", 0) + old.get("buy", 0))
    except Exception:
        pass
    try:
        pt = targets(t, i)
        cur = pt.get("current") or i.get("currentPrice")
        out["price_target"] = {"mean": r(pt.get("mean")), "median": r(pt.get("median")), "low": r(pt.get("low")),
                               "high": r(pt.get("high")), "current": r(cur),
                               "upside_to_mean_pct": pct(pt["mean"] / cur - 1) if pt.get("mean") and cur else None,
                               "n_analysts": i.get("numberOfAnalystOpinions")}
    except Exception:
        pass
    try:
        ud = t.upgrades_downgrades
        if ud is not None and len(ud):
            ud = ud[ud.index >= pd.Timestamp.now() - pd.Timedelta(days=120)]
            out["recent_actions"] = summarize_rating_actions(ud)
    except Exception:
        pass
    try:
        esg = t.sustainability
        if esg is not None and len(esg):
            col = esg.columns[0]
            out["esg"] = {k: r(esg.loc[k, col], 1) for k in ("totalEsg", "esgPerformance", "highestControversy") if k in esg.index}
    except Exception:
        pass
    out["recommendation_key"] = i.get("recommendationKey")
    out["note"] = "Credit ratings (S&P/Moody's/Fitch) are not in free data: search the web if debt matters."
    out["sources"] = [yahoo_url(ticker, "analysis")]
    return clean(out)


def summarize_rating_actions(ud: pd.DataFrame, limit: int = 8) -> dict:
    """Upgrades/downgrades/target changes over the window, plus the latest few."""
    act = ud.get("Action", pd.Series(dtype=str)).astype(str)
    tgt = ud.get("priceTargetAction", pd.Series(dtype=str)).astype(str)
    latest = []
    for when, row in ud.head(limit).iterrows():
        latest.append({"date": str(when)[:10], "firm": row.get("Firm"), "grade": row.get("ToGrade"),
                       "action": row.get("Action"), "target": r(row.get("currentPriceTarget")),
                       "prior_target": r(row.get("priorPriceTarget")) or None})
    return {"window_days": 120, "upgrades": int((act == "up").sum()), "downgrades": int((act == "down").sum()),
            "initiations": int((act == "init").sum()), "targets_raised": int((tgt == "Raises").sum()),
            "targets_lowered": int((tgt == "Lowers").sum()), "latest": latest}


# --------------------------------------------------------------------------- #4
def insiders(ticker: str) -> dict:
    t = _t(ticker)
    out: dict[str, Any] = {"ticker": ticker}
    try:
        tx = t.insider_transactions
        if tx is not None and len(tx):
            out["insider_trades_6m"] = summarize_insiders(tx)
    except Exception:
        pass
    try:
        mh = t.major_holders
        if mh is not None and len(mh):
            v = mh.iloc[:, 0]
            out["ownership_pct"] = {"insiders": pct(v.get("insidersPercentHeld")),
                                    "institutions": pct(v.get("institutionsPercentHeld")),
                                    "n_institutions": r(v.get("institutionsCount"), 0)}
    except Exception:
        pass
    try:
        ih = t.institutional_holders
        if ih is not None and len(ih):
            out["top_funds_13f"] = [{"holder": row["Holder"], "pct_held": pct(row.get("pctHeld"), 2),
                                     "change_pct": pct(row.get("pctChange"), 1), "reported": str(row.get("Date Reported"))[:10]}
                                    for _, row in ih.head(8).iterrows()]
            ch = ih["pctChange"].dropna() if "pctChange" in ih else pd.Series(dtype=float)
            if len(ch):
                out["top_funds_adding"] = int((ch > 0.01).sum())
                out["top_funds_cutting"] = int((ch < -0.01).sum())
    except Exception:
        pass
    out["sources"] = [yahoo_url(ticker, "insider-transactions"), yahoo_url(ticker, "holders"),
                      f"https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={ticker}&type=4&dateb=&owner=include&count=40"]
    return clean(out)


def summarize_insiders(tx: pd.DataFrame, days: int = 183) -> dict:
    """Open-market buys vs sales. Grants/awards/option exercises are excluded
    from the buy/sell signal (they are compensation, not conviction)."""
    tx = tx.copy()
    tx["date"] = pd.to_datetime(tx["Start Date"], errors="coerce")
    tx = tx[tx["date"] >= pd.Timestamp.now() - pd.Timedelta(days=days)]
    text = tx["Text"].fillna("").str.lower()
    buys = tx[text.str.startswith("purchase")]
    sells = tx[text.str.startswith("sale")]
    def agg(d):
        return {"count": int(len(d)), "people": int(d["Insider"].nunique()), "value": big(d["Value"].fillna(0).sum())}
    biggest = sells.sort_values("Value", ascending=False).head(3)
    return {
        "window_days": days, "open_market_buys": agg(buys), "open_market_sales": agg(sells),
        "buyers": [f"{row['Insider']} ({row['Position']}) {big(row['Value'])} {str(row['date'])[:10]}" for _, row in buys.head(4).iterrows()],
        "largest_sales": [f"{row['Insider']} ({row['Position']}) {big(row['Value'])} {str(row['date'])[:10]}" for _, row in biggest.iterrows()],
        "note": "Sales are often planned (10b5-1) or for taxes; buys with own money are the stronger signal.",
    }


# --------------------------------------------------------------------------- #6
def financials(ticker: str) -> dict:
    t = _t(ticker)
    out: dict[str, Any] = {"ticker": ticker}
    try:
        out["annual"] = statement_table(t.financials, t.cashflow, t.balance_sheet, 4)
    except Exception as e:
        out["annual"] = {"error": str(e)[:120]}
    try:
        out["quarterly"] = statement_table(t.quarterly_financials, t.quarterly_cashflow, t.quarterly_balance_sheet, 5, lag=4)
    except Exception as e:
        out["quarterly"] = {"error": str(e)[:120]}
    try:
        eh = t.earnings_history
        if eh is not None and len(eh):
            out["eps_surprises"] = [{"quarter": str(q)[:10], "actual": r(row["epsActual"]), "estimate": r(row["epsEstimate"]),
                                     "surprise_pct": pct(row["surprisePercent"])} for q, row in eh.tail(4).iterrows()]
    except Exception:
        pass
    try:
        cal = t.calendar or {}
        ed = cal.get("Earnings Date")
        out["next_earnings"] = {"date": str(ed[0]) if ed else None, "eps_est": r(cal.get("Earnings Average")),
                                "revenue_est": big(cal.get("Revenue Average"))}
    except Exception:
        pass
    try:
        ee = t.earnings_estimate
        if ee is not None and len(ee):
            out["eps_growth_est_pct"] = {str(k): pct(v) for k, v in ee["growth"].items()}
    except Exception:
        pass
    out["sources"] = [yahoo_url(ticker, "financials"), yahoo_url(ticker, "cash-flow"),
                      f"https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={ticker}&type=10-&dateb=&owner=include&count=10"]
    return clean(out)


ROWS = {
    "revenue": ("Total Revenue",),
    "gross_profit": ("Gross Profit",),
    "op_income": ("Operating Income",),
    "net_income": ("Net Income", "Net Income Common Stockholders"),
    "eps": ("Diluted EPS",),
}


def _row(df: Optional[pd.DataFrame], names: tuple[str, ...]) -> Optional[pd.Series]:
    if df is None or df.empty:
        return None
    for n in names:
        if n in df.index:
            return df.loc[n]
    return None


def _revenue(inc: pd.DataFrame) -> Optional[pd.Series]:
    """The revenue line. Yahoo leaves "Total Revenue" out for many companies: then cost + gross profit (the same
    number by definition), else its operating revenue."""
    tot = _row(inc, ROWS["revenue"])
    if tot is not None and tot.notna().any():
        return tot
    cost, gross = _row(inc, ("Cost Of Revenue",)), _row(inc, ROWS["gross_profit"])
    if cost is not None and gross is not None and (cost + gross).notna().any():
        return cost + gross
    return _row(inc, ("Operating Revenue",))


def statement_table(inc: pd.DataFrame, cf: pd.DataFrame, bs: pd.DataFrame, n: int, lag: int = 1) -> list[dict]:
    """Newest first. Margins + YoY growth computed here so the agent doesn't do math."""
    if inc is None or inc.empty:
        return []
    cols = list(inc.columns[:n])
    rows = []
    rev = _revenue(inc)
    for i, c in enumerate(cols):
        d: dict[str, Any] = {"period": str(c)[:10]}
        vals = {k: (_row(inc, v)[c] if _row(inc, v) is not None else None) for k, v in ROWS.items()}
        vals["revenue"] = rev[c] if rev is not None and pd.notna(rev[c]) else None
        d["revenue"] = big(vals["revenue"])
        if vals["revenue"]:
            for k in ("gross_profit", "op_income", "net_income"):
                if vals[k] is not None and vals[k] == vals[k]:
                    d[k.replace("_profit", "").replace("_income", "") + "_margin_pct"] = pct(vals[k] / vals["revenue"])
        d["net_income"] = big(vals["net_income"])
        d["eps"] = r(vals["eps"])
        # growth vs the same period a year earlier: lag=1 annual, lag=4 quarterly
        if rev is not None and i + lag < len(rev) and rev.iloc[i + lag]:
            d["revenue_growth_pct"] = pct(rev.iloc[i] / rev.iloc[i + lag] - 1)
        fcf = _row(cf, ("Free Cash Flow",))
        if fcf is not None and c in fcf.index:
            d["free_cash_flow"] = big(fcf[c])
        cash = _row(bs, ("Cash Cash Equivalents And Short Term Investments", "Cash And Cash Equivalents"))
        debt = _row(bs, ("Total Debt",))
        if cash is not None and c in cash.index:
            d["cash"] = big(cash[c])
        if debt is not None and c in debt.index:
            d["debt"] = big(debt[c])
        rows.append(d)
    return rows


# --------------------------------------------------------------------------- #7 (company)
def news(ticker: str, limit: int = 8) -> dict:
    items = _t(ticker).news or []
    out = []
    for it in items[:limit]:
        c = it.get("content", it)
        url = ((c.get("canonicalUrl") or {}).get("url") or (c.get("clickThroughUrl") or {}).get("url") or c.get("link"))
        pub = c.get("pubDate") or ""
        try:
            ts = int(pd.Timestamp(pub).timestamp()) if pub else None
        except Exception:
            ts = None
        out.append({"date": pub[:10], "time": ts, "title": c.get("title"),
                    "publisher": (c.get("provider") or {}).get("displayName") or c.get("publisher"),
                    "summary": (c.get("summary") or "")[:140], "url": url})
    out.sort(key=lambda h: h.get("date") or "", reverse=True)
    return clean({"ticker": ticker, "headlines": out, "as_of": dt.date.today().isoformat(),
                  "note": "Company headlines only. World/country/sector news: use web search."})


# --------------------------------------------------------------------------- prices
def price_stats(ticker: str, bench: str = "SPY") -> dict:
    """Trend + drawdown context from 2y of daily closes (for dips/momentum)."""
    df = _closes_2y([ticker, bench])
    try:                 # agorot/pence -> ILS/GBP, like `quote` (returns are ratios and do not change)
        cur_raw = _info(ticker).get("currency")
    except Exception:
        cur_raw = None
    # Yahoo's units mistakes (a day or a run priced 100x off) out first: one bad print is a fake 52-week high,
    # drawdown and RSI.
    px = drop_bad_prints(df[ticker].dropna()).dropna() / _minor_div(cur_raw) if ticker in df else pd.Series(dtype=float)
    ref = drop_bad_prints(df[bench].dropna()).dropna() if bench in df else None
    return clean({**price_metrics(px, ref),
                  "currency": normalize_currency(cur_raw, None)[0] if cur_raw else None, "last_bar": str(px.index[-1])[:10] if len(px) else None,
                  "note": "`last` is the newest DAILY close in this series, for trend math. The current price comes from `quote`."})


def _closes_2y(tickers: list[str]) -> pd.DataFrame:
    """Two years of daily closes (raw units), one bulk download; a symbol it leaves empty (it fails as a whole when
    yfinance gets no answer from Yahoo) comes from the plain chart route instead, like the app's price history."""
    from ..prices import _direct_closes
    from .yahoo_cache import closes
    df = closes(tickers)                  # shared with tape and peers: one download per symbol per run
    empty = [t for t in tickers if t not in df.columns or not df[t].notna().any()]
    if empty:
        start = (pd.Timestamp.now().normalize() - pd.DateOffset(years=2)).strftime("%Y-%m-%d")
        got = {t: s for t in empty if (s := _direct_closes(t, start)) is not None and len(s)}
        if got:
            extra = pd.DataFrame(got)
            df = extra if df.empty else df.drop(columns=[c for c in got if c in df.columns]).join(extra, how="outer")
    return df


def months_back(px: pd.Series, months: int) -> Optional[int]:
    """Where "`months` ago" is in daily closes: the last close on or before that calendar day (not a count of bars: Tel Aviv
    trades other days, crypto all seven). None when the history starts later (a week's slack). The phone's monthsBack."""
    day = pd.Timestamp(px.index[-1]).normalize() - pd.DateOffset(months=months)
    n = int((px.index.normalize() <= day).sum())
    if n:
        return n - 1
    return 0 if px.index[0].normalize() - day <= pd.Timedelta(days=7) else None


def price_metrics(px: pd.Series, bench: Optional[pd.Series] = None) -> dict:
    if len(px) < 30:
        return {"error": "not enough price history"}
    last = px.iloc[-1]

    def ret(months):
        p = months_back(px, months)
        return pct(last / px.iloc[p] - 1) if p is not None else None

    hi = px.iloc[-252:].max()
    d = {
        "last": r(last), "ret_pct": {"1w": pct(last / px.iloc[-6] - 1), "1m": ret(1), "3m": ret(3), "6m": ret(6), "1y": ret(12)},
        "off_52w_high_pct": pct(last / hi - 1), "vs_200d_avg_pct": pct(last / px.iloc[-200:].mean() - 1) if len(px) >= 200 else None,
        "rsi14": r(rsi(px), 0), "volatility_ann_pct": pct(px.pct_change().iloc[-63:].std() * (252 ** 0.5)),
        "max_drawdown_1y_pct": pct((px.iloc[-252:] / px.iloc[-252:].cummax() - 1).min()),
    }
    y = months_back(px, 12)
    if bench is not None and len(bench) > 252 and y is not None:    # b is put on px's (maybe shorter) dates
        b = bench.reindex(px.index).ffill()
        if pd.notna(b.iloc[y]) and b.iloc[y]:                       # bench may start later (NaN)
            d["vs_market_1y_pct"] = r((ret(12) or 0) - pct(b.iloc[-1] / b.iloc[y] - 1), 1)
    return d


def rsi(px: pd.Series, n: int = 14) -> float:
    d = px.diff().dropna()
    up = d.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    rs = up.iloc[-1] / dn.iloc[-1] if dn.iloc[-1] else float("inf")
    return 100 - 100 / (1 + rs)
