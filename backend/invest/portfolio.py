"""Portfolio math: transactions -> positions -> valued snapshot.

Average-cost method. Everything is converted to the user's base currency
for totals; per-asset numbers are also kept in the asset's own currency.
"""
from __future__ import annotations

import datetime as dt
import time
from dataclasses import dataclass
from typing import Optional

import numpy as np
import pandas as pd

from .db import DB
from .prices import QuoteCache, fx_ticker

EPS = 1e-9


@dataclass
class Position:
    ticker: str
    shares: float = 0.0
    cost: float = 0.0               # total cost basis of open shares, asset currency
    realized: float = 0.0           # realized P/L, asset currency
    cost_known: bool = True
    first_date: Optional[str] = None

    @property
    def avg_cost(self) -> Optional[float]:
        return self.cost / self.shares if self.shares > EPS else None


def as_of(t: dict) -> str:
    """The day a row's share count was true. A trade: its own date (10 shares at $400, as on the broker's
    confirmation). A holding typed as "I own N shares": the day it was typed, whatever "since" date it carries."""
    if (t.get("source") or "trade") == "trade":
        return t["date"]
    return (t.get("created_at") or "9999-12-31")[:10]      # unknown: assume the number is current


def split_factor(t: dict, splits: list[tuple[str, float]]) -> float:
    """How many of today's shares one share of this row became: the product of every split after it."""
    f, day = 1.0, as_of(t)
    for date, ratio in splits:
        if date > day:
            f *= ratio
    return f


def split_adjust(txs: list[dict], splits: dict[str, list[tuple[str, float]]]) -> list[dict]:
    """Rows in today's share units (prices are already split-adjusted by the data source): a buy of 10 at
    $400 before a 10-for-1 split counts as 100 at $40. Money amounts (cost, proceeds, fees) do not change."""
    out = []
    for t in txs:
        f = split_factor(t, splits.get(t["ticker"]) or [])
        out.append({**t, "shares": t["shares"] * f, "price": t["price"] / f, "split_factor": f} if f != 1.0 else t)
    return out


def build_positions(txs: list[dict]) -> dict[str, Position]:
    pos: dict[str, Position] = {}
    for t in sorted(txs, key=lambda r: (r["date"], r["id"])):
        p = pos.setdefault(t["ticker"], Position(t["ticker"]))
        p.first_date = p.first_date or t["date"]
        if not t["cost_known"]:
            p.cost_known = False
        if t["side"] == "buy":
            p.shares += t["shares"]
            p.cost += t["shares"] * t["price"] + t["fee"]
        else:
            if t["shares"] > p.shares + EPS:
                raise ValueError(f"{t['ticker']}: selling {t['shares']} but only {p.shares:g} held on {t['date']}")
            avg = p.cost / p.shares if p.shares > EPS else 0.0
            p.realized += t["shares"] * (t["price"] - avg) - t["fee"]
            p.cost -= avg * t["shares"]
            p.shares -= t["shares"]
            if p.shares < EPS:
                p.shares, p.cost = 0.0, 0.0
    return pos


class Portfolio:
    def __init__(self, db: DB, quotes: QuoteCache):
        self.db = db
        self.quotes = quotes

    # ------------------------------------------------------------ settings
    def base_currency(self) -> str:
        from .settings import get_settings
        return get_settings(self.db)["base_currency"]

    # ------------------------------------------------------------ assets
    def ensure_asset(self, ticker: str) -> dict:
        a = self.db.one("SELECT * FROM assets WHERE ticker=?", (ticker,))
        if a:
            self._sync_currencies([ticker], {ticker: a})
            return a
        m = self.quotes.provider.meta(ticker)
        # The currency comes from the quote (validate_ticker just fetched it, so this is cached):
        # a failed meta() lookup must not save an ILS stock as USD.
        q = self.quotes.get([ticker]).get(ticker)
        with self.db.tx() as c:
            c.execute("INSERT OR REPLACE INTO assets(ticker,name,kind,currency,exchange,sector,industry,country,updated_at)"
                      " VALUES(?,?,?,?,?,?,?,?,datetime('now'))",
                      (ticker, m.get("name"), m.get("kind"), q.currency if q else m.get("currency"), m.get("exchange"),
                       m.get("sector"), m.get("industry"), m.get("country")))
        return self.db.one("SELECT * FROM assets WHERE ticker=?", (ticker,))

    def _sync_currencies(self, tickers: list[str], assets: dict[str, dict]) -> None:
        """Make assets.currency match the currency that comes with the price. Repairs rows saved
        with no currency, or with a guessed USD from a failed lookup. Updates `assets` in place."""
        if not tickers:
            return
        qs = self.quotes.get(tickers)
        fix = [(q.currency, t) for t, q in qs.items() if q.currency and (assets.get(t) or {}).get("currency") != q.currency]
        if not fix:
            return
        with self.db.tx() as c:
            c.executemany("UPDATE assets SET currency=?, updated_at=datetime('now') WHERE ticker=?", fix)
        for cur, t in fix:
            if t in assets:
                assets[t]["currency"] = cur
            else:
                assets[t] = {"ticker": t, "currency": cur}

    def validate_ticker(self, ticker: str) -> str:
        t = ticker.strip().upper()
        if not t or len(t) > 24 or not all(ch.isalnum() or ch in ".-=^" for ch in t):
            raise ValueError(f"Invalid ticker {ticker!r}")
        if t not in self.quotes.get([t]):
            raise ValueError(f"No price found for {t}. Check the symbol (e.g. VOD.L for London, BTC-USD for crypto).")
        return t

    # ------------------------------------------------------------ writes
    def add_trade(self, ticker: str, side: str, shares: float, price: float, date: Optional[str] = None,
                  fee: float = 0.0, note: Optional[str] = None) -> int:
        ticker = self.validate_ticker(ticker)
        if side not in ("buy", "sell"):
            raise ValueError("side must be 'buy' or 'sell'")
        if shares <= 0 or price < 0 or fee < 0:
            raise ValueError("shares must be > 0, price and fee >= 0")
        date = _date(date)
        txs = self._txs(ticker, extra=[dict(id=10**12, ticker=ticker, side=side, shares=shares, price=price,
                                            fee=fee, date=date, cost_known=1, source="trade")])
        build_positions(txs)  # raises if this would sell more than held
        self.ensure_asset(ticker)
        with self.db.tx() as c:
            cur = c.execute("INSERT INTO transactions(ticker,side,shares,price,fee,date,source,note)"
                            " VALUES(?,?,?,?,?,?, 'trade', ?)", (ticker, side, shares, price, fee, date, note))
            return int(cur.lastrowid)

    def set_shares(self, ticker: str, shares: float, avg_cost: Optional[float] = None,
                   date: Optional[str] = None) -> None:
        """Simple mode: 'I own N shares (bought at X)'. Replaces this ticker's history."""
        ticker = self.validate_ticker(ticker)
        if shares <= 0:
            raise ValueError("shares must be > 0 (delete the holding instead)")
        known = avg_cost is not None
        price = avg_cost if known else self.quotes.get([ticker])[ticker].price
        self._replace(ticker, shares, price, known, "shares", date)

    def set_amount(self, ticker: str, amount: float, currency: Optional[str] = None,
                   cost_basis: Optional[float] = None, date: Optional[str] = None) -> float:
        """Money mode: 'I have $5,000 in AAPL'. Converted to shares at the current
        price. Returns the share count."""
        ticker = self.validate_ticker(ticker)
        if amount <= 0:
            raise ValueError("amount must be > 0")
        q = self.quotes.get([ticker])[ticker]
        currency = (currency or self.base_currency()).upper()
        rate = self.quotes.fx(currency, q.currency)
        if rate is None:
            raise ValueError(f"No FX rate {currency}->{q.currency}")
        shares = amount * rate / q.price
        known = cost_basis is not None
        price = cost_basis * rate / shares if known else q.price
        self._replace(ticker, shares, price, known, "amount", date)
        return shares

    def _replace(self, ticker, shares, price, known, source, date):
        self.ensure_asset(ticker)
        with self.db.tx() as c:
            c.execute("DELETE FROM transactions WHERE ticker=?", (ticker,))
            c.execute("INSERT INTO transactions(ticker,side,shares,price,fee,date,cost_known,source)"
                      " VALUES(?, 'buy', ?, ?, 0, ?, ?, ?)", (ticker, shares, price, _date(date), int(known), source))

    def delete_holding(self, ticker: str) -> int:
        with self.db.tx() as c:
            return c.execute("DELETE FROM transactions WHERE ticker=?", (ticker.upper(),)).rowcount

    def delete_trade(self, tx_id: int) -> None:
        row = self.db.one("SELECT * FROM transactions WHERE id=?", (tx_id,))
        if not row:
            raise KeyError(f"No transaction {tx_id}")
        build_positions([t for t in self._txs(row["ticker"]) if t["id"] != tx_id])
        with self.db.tx() as c:
            c.execute("DELETE FROM transactions WHERE id=?", (tx_id,))

    def set_cash(self, currency: str, amount: float) -> None:
        currency = currency.upper()
        with self.db.tx() as c:
            if amount == 0:
                c.execute("DELETE FROM cash WHERE currency=?", (currency,))
            else:
                c.execute("INSERT INTO cash(currency, amount) VALUES(?, ?) "
                          "ON CONFLICT(currency) DO UPDATE SET amount=excluded.amount", (currency, amount))

    # ------------------------------------------------------------ reads
    def _raw(self, ticker: Optional[str] = None) -> list[dict]:
        if ticker:
            return self.db.all("SELECT * FROM transactions WHERE ticker=?", (ticker,))
        return self.db.all("SELECT * FROM transactions")

    def _txs(self, ticker: Optional[str] = None, extra: Optional[list[dict]] = None) -> list[dict]:
        """The trades all the math uses: as entered, converted to today's share units where a stock split
        came after them. Only tickers with a row from before today are looked up (a row from today is already in
        today's units). A row from yesterday is looked up too: a split whose ex-date is today applies to it."""
        rows = self._raw(ticker) + (extra or [])
        today = dt.date.today().isoformat()
        old = sorted({t["ticker"] for t in rows if as_of(t) < today})
        return split_adjust(rows, self.quotes.splits(old)) if old else rows

    def transactions(self, ticker: Optional[str] = None) -> list[dict]:
        """As the user entered them (newest first), each with `split_factor` when a later split applies."""
        raw = self._raw(ticker.upper() if ticker else None)
        f = {t["id"]: t.get("split_factor", 1.0) for t in self._txs(ticker.upper() if ticker else None)}
        rows = [{**t, "split_factor": f.get(t["id"], 1.0)} for t in raw]
        return sorted(rows, key=lambda r: (r["date"], r["id"]), reverse=True)

    def positions(self) -> dict[str, Position]:
        return {t: p for t, p in build_positions(self._txs()).items() if p.shares > EPS}

    def tickers(self) -> list[str]:
        return list(self.positions())

    def snapshot(self, force: bool = False) -> dict:
        """Everything the dashboard needs, valued now, in the base currency."""
        base = self.base_currency()
        pos = self.positions()
        tickers = list(pos)
        quotes = self.quotes.get(tickers, force=force)
        assets = {a["ticker"]: a for a in self.db.all("SELECT * FROM assets")}
        cash_rows = self.db.all("SELECT * FROM cash")
        currencies = {q.currency for q in quotes.values()} | {c["currency"] for c in cash_rows}
        # All exchange rates in one parallel fetch (fx() below then reads the cache).
        self.quotes.get([fx_ticker(c, base) for c in currencies if c != base], force=force)
        fx = {c: self.quotes.fx(c, base) for c in currencies}

        holdings, missing = [], []
        for t, p in pos.items():
            q = quotes.get(t)
            a = assets.get(t, {})
            if q is None or fx.get(q.currency) is None:
                missing.append(t)
                continue
            r = fx[q.currency]
            value = p.shares * q.price * r
            cost = p.cost * r if p.cost_known else None
            day = p.shares * (q.price - q.prev_close) * r if q.prev_close else None
            holdings.append({
                "ticker": t, "name": a.get("name") or t, "kind": a.get("kind"), "sector": a.get("sector"),
                "industry": a.get("industry"), "country": a.get("country"), "currency": q.currency,
                "shares": p.shares, "price": q.price, "prev_close": q.prev_close, "change_pct": q.change_pct,
                "avg_cost": p.avg_cost if p.cost_known else None, "value": value, "cost": cost,
                "pl": None if cost is None else value - cost,
                "pl_pct": None if not cost else value / cost - 1.0,
                "day_change": day, "realized": p.realized * r, "first_date": p.first_date,
                "quote_time": q.fetched_at, "market_state": q.market_state,
                "ext_session": q.ext["session"] if q.ext else None, "ext_price": q.ext["price"] if q.ext else None,
                "ext_change_pct": q.ext["change_pct"] if q.ext else None, "ext_time": q.ext["time"] if q.ext else None,
                "ext_change": p.shares * (q.ext["price"] - q.price) * r if q.ext else None,
            })
        cash = [{"currency": c["currency"], "amount": c["amount"],
                 "value": c["amount"] * fx[c["currency"]] if fx.get(c["currency"]) else None} for c in cash_rows]
        invested = sum(h["value"] for h in holdings)
        cash_total = sum(c["value"] or 0 for c in cash)
        total = invested + cash_total
        for h in holdings:
            h["weight"] = h["value"] / total if total else 0.0
        holdings.sort(key=lambda h: -h["value"])
        known = [h for h in holdings if h["cost"] is not None]
        day = sum(h["day_change"] or 0 for h in holdings)
        prev = invested - day
        # Market summary over exchange-traded holdings (same rules as the phone app).
        traded = [h for h in holdings if h.get("market_state") and h["market_state"] != "24h"]
        states = {h["market_state"] for h in traded}
        market = None
        if traded:
            st = next(x for x in ("open", "post", "pre", "closed") if x in states or x == "closed")
            market = {"state": st, "last_trade": None}
        ext_h = [h for h in holdings if h.get("ext_change") is not None]
        ext_session = (market["state"] if market and market["state"] in ("pre", "post")
                       else "post" if any(h["ext_session"] == "post" for h in ext_h) else "pre" if ext_h else None)
        return {
            "market": market, "ext_change": sum(h["ext_change"] for h in ext_h) if ext_h else None,
            "ext_session": ext_session,
            "base_currency": base,
            "total_value": total, "invested_value": invested, "cash_value": cash_total,
            "day_change": day, "day_change_pct": day / prev if prev else None,
            "total_cost": sum(h["cost"] for h in known) if known else None,
            "total_pl": sum(h["pl"] for h in known) if known else None,
            "total_pl_pct": (sum(h["pl"] for h in known) / sum(h["cost"] for h in known))
            if known and sum(h["cost"] for h in known) else None,
            "cost_coverage": len(known) / len(holdings) if holdings else None,
            "holdings": holdings, "cash": cash, "missing_quotes": missing,
            # Why the newest price could not be fetched (a price from earlier in this run, with its time, may still be shown).
            "price_errors": self.quotes.errors(tickers) or None,
            "prices_from": min((q.fetched_at for q in quotes.values()), default=None),
            "by_sector": _group(holdings, "sector", cash_total),
            "by_kind": _group(holdings, "kind", cash_total),
            "provider": self.quotes.provider.name, "as_of": time.time(),
        }

    # ------------------------------------------------------------ history
    HISTORY_TTL = 600.0

    def _closes(self, cols: list[str], start: str) -> pd.DataFrame:
        """Daily closes, kept for 10 minutes: switching range (1M/1Y/MAX) or Actual/Current
        slices what is already downloaded instead of fetching it again."""
        key = tuple(sorted(cols))
        hit = getattr(self, "_hist_cache", {}).get(key)
        if hit and time.time() - hit[0] < self.HISTORY_TTL and hit[1] <= start:
            df = hit[2]
            return df[df.index >= pd.Timestamp(start)].copy()
        df = self.quotes.provider.history(cols, start)
        if not df.empty:
            self._hist_cache = {key: (time.time(), start, df)}       # one portfolio: keep only the latest
        return df

    def history(self, start: str, mode: str = "actual") -> dict:
        """Daily portfolio value in base currency (holdings only, excludes cash).
        mode='actual': shares held on each day, from the transaction dates.
        mode='current': today's holdings, valued back in time (what-if)."""
        base = self.base_currency()
        txs = self._txs()
        pos = self.positions()
        tickers = sorted({t["ticker"] for t in txs}) if mode == "actual" else sorted(pos)
        if not tickers:
            return {"base_currency": base, "mode": mode, "points": []}
        assets = {a["ticker"]: a for a in self.db.all("SELECT * FROM assets")}
        # Currency from the quotes for what is held (already cached by the summary) and for any row
        # without one, so an ILS stock saved as USD by an old failed lookup is valued right.
        self._sync_currencies([t for t in tickers if t in pos or not (assets.get(t) or {}).get("currency")], assets)
        curs = {assets.get(t, {}).get("currency") or "USD" for t in tickers} - {base}
        fx_cols = [fx_ticker(c, base) for c in curs]
        px = self._closes(tickers + fx_cols, start)
        if px.empty:
            return {"base_currency": base, "mode": mode, "points": []}
        px = px.sort_index().ffill()
        if mode == "actual":        # nothing is held before the first trade: those days are not shown
            px = px[px.index >= pd.Timestamp(min(r["date"] for r in txs))]
            if px.empty:
                return {"base_currency": base, "mode": mode, "points": []}
        idx = px.index
        total = pd.Series(0.0, index=idx)
        # Start on the first day where every ticker HELD that day (shares > 0) has a price and, if
        # needed, an exchange rate (a range starting on a weekend: stocks are NaN, crypto is not; NaN
        # must not count as 0). A ticker sold before a newer one was listed no longer cuts the chart,
        # and a series with no closes at all is left out of the choice.
        ok = pd.Series(True, index=idx)
        gaps: dict[str, pd.Series] = {}       # per ticker: days it is held but has no price (they push the start)
        vals: dict[str, pd.Series] = {}       # per ticker: its value each day, NaN where it has no price
        by_ticker: dict[str, list[dict]] = {}
        for r in txs:
            by_ticker.setdefault(r["ticker"], []).append(r)
        for t in tickers:
            if t not in px or not px[t].notna().any():
                continue
            cur = assets.get(t, {}).get("currency") or "USD"
            rate = 1.0 if cur == base else px.get(fx_ticker(cur, base))
            if rate is None:
                continue
            if mode == "current":
                shares = pd.Series(pos[t].shares, index=idx)
            else:
                shares = _held(idx, by_ticker.get(t, []))
            priced = px[t].notna() if cur == base else px[t].notna() & rate.notna()
            gaps[t] = (shares > EPS) & ~priced
            ok &= ~gaps[t]
            total = total.add((shares * px[t] * rate).fillna(0.0), fill_value=0.0)
            vals[t] = shares * px[t] * rate
        if mode == "current":
            return {"base_currency": base, "mode": mode, **_chained(vals)}
        started_by: list[str] = []
        if ok.any():
            first = ok.idxmax()
            total = total.loc[first:]
            # Which holdings made the chart start late: held, with no price the day before the start. A start a
            # few days in (a weekend, a holiday) is not worth a note.
            k = idx.get_loc(first)
            if k > 0 and (first - idx[0]).days > 7:
                started_by = sorted(t for t, g in gaps.items() if bool(g.iloc[k - 1]))
        pts = [{"date": d.strftime("%Y-%m-%d"), "value": float(v)} for d, v in total.items() if np.isfinite(v)]
        return {"base_currency": base, "mode": mode, "points": thin(pts), "started_by": started_by}


def _held(idx: pd.DatetimeIndex, rows: list[dict]) -> pd.Series:
    """Shares held at the end of each day of `idx` (sorted): each trade counts from its own date on (one before
    the range counts from its first day). One pass over the trades and a running sum, not a pass over every
    day per trade."""
    delta = np.zeros(len(idx) + 1)
    if rows:
        at = idx.searchsorted(pd.DatetimeIndex([r["date"] for r in rows]), side="left")
        np.add.at(delta, at, [r["shares"] if r["side"] == "buy" else -r["shares"] for r in rows])
    return pd.Series(np.cumsum(delta[:-1]), index=idx)


MAX_POINTS = 1500      # a chart is ~1,000 px wide: more points only slow it down


def thin(pts: list[dict]) -> list[dict]:
    """Every k-th point of a very long series (decades of days), always keeping the last one."""
    if len(pts) <= MAX_POINTS:
        return pts
    k = -(-len(pts) // MAX_POINTS)
    out = pts[::k]
    return out if out[-1] is pts[-1] else out + [pts[-1]]


def _chained(vals: dict[str, pd.Series]) -> dict:
    """Today's holdings valued back in time, as far back as ANY of them has prices.

    A holding that only started trading later (a recent IPO) has no value before that, and adding it
    the day it appears would show a jump nobody earned. So each day's change is measured on the holdings
    priced on both days, and the line is chained back from today's value: before a holding existed, the line
    follows what the others did. `joined` says which holdings start later, and from when."""
    if not vals:
        return {"points": [], "joined": []}
    v = pd.DataFrame(vals)
    any_px = v.notna().any(axis=1)
    if not any_px.any():
        return {"points": [], "joined": []}
    v = v.loc[any_px.idxmax():]
    prev = v.shift(1)
    both = v.notna() & prev.notna()
    num, den = v.where(both).sum(axis=1), prev.where(both).sum(axis=1)
    r = (num / den).where(den > 0, 1.0)
    r.iloc[0] = 1.0
    last = float(v.iloc[-1].sum(skipna=True))
    after = r[::-1].cumprod()[::-1].shift(-1).fillna(1.0)      # the product of every later day's change
    total = last / after
    start = v.index[0]
    joined = []
    for t in v.columns:
        f = v[t].first_valid_index()
        if f is not None and (f - start).days > 7:
            joined.append({"ticker": t, "from": f.strftime("%Y-%m-%d")})
    joined.sort(key=lambda j: (j["from"], j["ticker"]))
    pts = [{"date": d.strftime("%Y-%m-%d"), "value": float(x)} for d, x in total.items() if np.isfinite(x)]
    return {"points": thin(pts), "joined": joined, "started_by": []}


def _group(holdings: list[dict], key: str, cash_total: float) -> list[dict]:
    g: dict[str, float] = {}
    for h in holdings:
        k = h.get(key) or "Unknown"
        g[k] = g.get(k, 0.0) + h["value"]
    if cash_total:
        g["Cash"] = g.get("Cash", 0.0) + cash_total
    total = sum(g.values())
    return sorted(({"name": k, "value": v, "weight": v / total if total else 0} for k, v in g.items()),
                  key=lambda r: -r["value"])


def _date(d: Optional[str]) -> str:
    if not d:
        return dt.date.today().isoformat()
    return dt.date.fromisoformat(d).isoformat()

