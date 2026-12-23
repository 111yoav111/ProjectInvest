"""Portfolio math: transactions -> positions -> valued snapshot.

Average-cost method. Everything is converted to the user's base currency
for totals; per-asset numbers are also kept in the asset's own currency.
"""
from __future__ import annotations

import datetime as dt
import logging
import threading
import time
from dataclasses import dataclass, field
from typing import Optional

import numpy as np
import pandas as pd

from .db import DB
from .prices import QuoteCache, fx_ticker

log = logging.getLogger("invest")

EPS = 1e-9


@dataclass
class Position:
    ticker: str
    shares: float = 0.0
    cost: float = 0.0               # total cost basis of open shares, asset currency
    realized: float = 0.0           # realized P/L, asset currency
    cost_known: bool = True
    first_date: Optional[str] = None
    # each sale: its date, shares and profit (asset currency; None when a buy price was missing)
    sales: list[dict] = field(default_factory=list)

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


class SellBeyondHolding(ValueError):
    """A sale of more shares than were held at that time (wrong input, or a stock split the app could not read)."""
    def __init__(self, ticker: str, msg: str):
        super().__init__(msg)
        self.ticker = ticker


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
            tol = max(EPS, 1e-12 * t["shares"])      # tens of millions of a coin leave a rounding rest: "sell all" is still all
            if t["shares"] > p.shares + tol:
                raise SellBeyondHolding(t["ticker"], f"{t['ticker']}: selling {t['shares']} but only {p.shares:g} held on {t['date']}")
            avg = p.cost / p.shares if p.shares > EPS else 0.0
            profit = t["shares"] * (t["price"] - avg) - t["fee"]
            p.realized += profit
            p.sales.append({"date": t["date"], "shares": t["shares"], "profit": profit if p.cost_known else None})
            p.cost -= avg * t["shares"]
            p.shares -= t["shares"]
            if p.shares < tol:                       # sold out: a later buy starts with its own price
                p.shares, p.cost, p.cost_known = 0.0, 0.0, True
    return pos


def session_of(q, today: str) -> tuple[str, Optional[tuple[float, float]]]:
    """What "today" means for one stock: (the date of the session its price and previous close belong to, the prices it
    could have been bought at since that previous close). Not the computer's date: after midnight, on a weekend and before
    the open the price is still the last session's, and so are the shares bought in it. A quote without a session: today."""
    if q is None or q.price is None:
        return today, None
    seen = [x for x in (q.day_low, q.day_high, q.price, q.prev_close) if x and q.price / 3 < x < q.price * 3]  # not one in agorot
    return min(q.session or today, today), (min(seen) * 0.999, max(seen) * 1.001)       # a typed price is rounded


def held_before(t: dict, day: str, span: Optional[tuple[float, float]] = None) -> bool:
    """Does this row count from the last close? `day`, `span`: `session_of`. A trade made before that session does. So does
    a holding typed in it ("I own N shares at an average of X") when the stock never traded at X since the last close: it is
    not a purchase made today, and counting it from X would show its whole gain as today's change. At a price
    inside that range it counts as bought today, at X."""
    if t["date"] < day:
        return True
    if (t.get("source") or "trade") == "trade":
        return False
    return not (t["cost_known"] and span and span[0] <= t["price"] <= span[1])


def day_change(txs: list[dict], day: str, price: float, prev_close: Optional[float],
               span: Optional[tuple[float, float]] = None) -> tuple[Optional[float], Optional[float]]:
    """One holding since the last close: (change, the amount it is measured against). Shares held before this session
    count from the last close (`held_before`); shares bought in it from the price paid (fee included, as in the average
    cost); shares sold in it at their sale price. Rows in today's share units (split-adjusted)."""
    s0 = s1 = paid = got = 0.0
    for t in txs:
        n = t["shares"] if t["side"] == "buy" else -t["shares"]
        if held_before(t, day, span):
            s0 += n
        elif t["side"] == "buy":
            paid += t["shares"] * t["price"] + t["fee"]
        else:
            got += t["shares"] * t["price"] - t["fee"]
        s1 += n
    if s0 > EPS and not prev_close:
        return None, None
    base = (s0 * prev_close if s0 > EPS else 0.0) + paid
    change = s1 * price - base + got
    return change, base or None


def closed_lately(txs: list[dict], today: str) -> list[str]:
    """Tickers no longer held that traded in the last week: a whole holding sold in the session on screen is not a row any
    more, but its move from the last close to the sale price is part of today's change. Which session that is comes with the
    quote (`session_of`; a long weekend is up to 5 days); one sold before it changes nothing in `day_change`."""
    since = (dt.date.fromisoformat(today) - dt.timedelta(days=7)).isoformat()
    open_ = {t for t, p in build_positions(txs).items() if p.shares > EPS}
    return sorted({t["ticker"] for t in txs if t["date"] >= since} - open_)


def ext_via(ext: Optional[dict]) -> Optional[str]:
    """Where an extended-hours price came from when it was not Yahoo (the optional night-price add-on)."""
    if not ext or not ext.get("source"):
        return None
    return ext["source"] + (", estimate" if ext.get("estimate") else "")


class Portfolio:
    def __init__(self, db: DB, quotes: QuoteCache):
        self.db = db
        self.quotes = quotes
        self._sector_tried: dict[str, dt.date] = {}      # ticker -> the day its missing sector was last asked for
        self._sector_busy = threading.Lock()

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

    def learn_details(self, ticker: str, m: dict) -> None:
        """Fill in what a holding's saved row still lacks (its sector did not load when it was added); known values stay."""
        if m.get("sector"):
            with self.db.tx() as c:
                c.execute("UPDATE assets SET sector=?, industry=COALESCE(industry,?), country=COALESCE(country,?),"
                          " kind=CASE WHEN kind IS NULL OR kind='other' THEN COALESCE(?,kind) ELSE kind END, updated_at=datetime('now')"
                          " WHERE ticker=? AND sector IS NULL", (m["sector"], m.get("industry"), m.get("country"), m.get("kind"), ticker))

    def sector_due(self, holdings: list[dict]) -> Optional[str]:
        """The next holding to ask the data source about again: no sector yet, and not asked today."""
        today = dt.date.today()
        return next((h["ticker"] for h in holdings if not h.get("sector") and self._sector_tried.get(h["ticker"]) != today), None)

    def retry_sector(self, ticker: str) -> None:
        """One lookup for one holding's missing sector (in the background; a second call while one runs does nothing)."""
        if not self._sector_busy.acquire(blocking=False):
            return
        try:
            self._sector_tried[ticker] = dt.date.today()
            self.learn_details(ticker, self.quotes.provider.meta(ticker))
        except Exception as e:
            log.info("sector of %s not read: %s", ticker, e)
        finally:
            self._sector_busy.release()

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
        if t not in self.quotes.get([t], retry=True):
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
        new = dict(id=10**12, ticker=ticker, side=side, shares=shares, price=price, fee=fee, date=date, cost_known=1, source="trade")
        self.ensure_asset(ticker)

        def insert(c) -> int:
            return int(c.execute("INSERT INTO transactions(ticker,side,shares,price,fee,date,source,note)"
                                 " VALUES(?,?,?,?,?,?, 'trade', ?)", (ticker, side, shares, price, fee, date, note)).lastrowid)
        return self._checked(ticker, lambda rows: rows + [new], insert)   # raises if this would sell more than held

    def _checked(self, ticker: str, change, write):
        """A write that must leave no sell of more than was held: the check and the write are one step. The ticker's
        trades are read again inside one write transaction (BEGIN IMMEDIATE: the tools CLI is another process), so two
        sells at once (a double click, the advisor editing too) cannot both pass. Splits are looked up before it
        (network), and only again inside it when another write added an older trade in between."""
        today = dt.date.today().isoformat()
        need = lambda rows: any(as_of(t) < today for t in rows)              # noqa: E731
        splits = self.quotes.splits([ticker]) if need(change(self._raw(ticker))) else {}
        with self.db.tx() as c:
            c.execute("BEGIN IMMEDIATE")
            rows = change([dict(r) for r in c.execute("SELECT * FROM transactions WHERE ticker=?", (ticker,)).fetchall()])
            if need(rows) and not splits:
                splits = self.quotes.splits([ticker])
            build_positions(split_adjust(rows, splits) if splits else rows)
            return write(c)

    def _quote(self, ticker: str):
        """This ticker's quote, or a clear error when there is none right now (not a bare KeyError)."""
        q = self.quotes.get([ticker], retry=True).get(ticker)
        if q is None:
            raise ValueError(f"No price for {ticker} right now: the data source did not answer. Try again in a minute.")
        return q

    def set_shares(self, ticker: str, shares: float, avg_cost: Optional[float] = None,
                   date: Optional[str] = None) -> None:
        """Simple mode: 'I own N shares (bought at X)'. Replaces this ticker's history."""
        ticker = self.validate_ticker(ticker)
        if shares <= 0:
            raise ValueError("shares must be > 0 (delete the holding instead)")
        known = avg_cost is not None
        price = avg_cost if known else self._quote(ticker).price
        self._replace(ticker, shares, price, known, "shares", date)

    def set_amount(self, ticker: str, amount: float, currency: Optional[str] = None,
                   cost_basis: Optional[float] = None, date: Optional[str] = None) -> float:
        """Money mode: 'I have $5,000 in AAPL'. Converted to shares at the current
        price. Returns the share count."""
        ticker = self.validate_ticker(ticker)
        if amount <= 0:
            raise ValueError("amount must be > 0")
        q = self._quote(ticker)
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
            # created_at in local time, as on the phone: a typed count is true on the local day it was typed
            # (SQLite's datetime('now') is UTC: a count typed after 8 pm in New York would be a day late for a split)
            c.execute("INSERT INTO transactions(ticker,side,shares,price,fee,date,cost_known,source,created_at)"
                      " VALUES(?, 'buy', ?, ?, 0, ?, ?, ?, ?)", (ticker, shares, price, _date(date), int(known), source,
                                                              dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")))

    def replace_trades(self, ticker: str, trades: list[dict]) -> int:
        """All of one stock's trades replaced in one step (an import from a backup or another device): checked first, so a
        refused import leaves what was there. Trades as entered; a typed holding keeps the day it was typed (`created_at`)."""
        ticker = ticker.strip().upper()
        if not trades:
            raise ValueError("no trades")
        if not self.db.one("SELECT 1 FROM assets WHERE ticker=?", (ticker,)):
            ticker = self.validate_ticker(ticker)           # a new stock needs its price source once (for its currency)
            self.ensure_asset(ticker)
        now = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        rows = [{"id": 10**12 + i, "ticker": ticker, "side": t["side"], "shares": t["shares"], "price": t["price"], "fee": t.get("fee") or 0.0,
                 "date": _date(t["date"]), "cost_known": int(t.get("cost_known", True)), "source": t.get("source") or "trade",
                 "note": t.get("note"), "created_at": t.get("created_at") or now} for i, t in enumerate(trades)]

        def write(c) -> int:
            c.execute("DELETE FROM transactions WHERE ticker=?", (ticker,))
            cols = ("ticker", "side", "shares", "price", "fee", "date", "cost_known", "source", "note", "created_at")
            c.executemany(f"INSERT INTO transactions({','.join(cols)}) VALUES({','.join('?' * len(cols))})",
                          [tuple(r[k] for k in cols) for r in rows])
            return len(rows)
        return self._checked(ticker, lambda _: rows, write)

    def delete_holding(self, ticker: str) -> int:
        with self.db.tx() as c:
            return c.execute("DELETE FROM transactions WHERE ticker=?", (ticker.upper(),)).rowcount

    def delete_trade(self, tx_id: int) -> None:
        row = self.db.one("SELECT * FROM transactions WHERE id=?", (tx_id,))
        if not row:
            raise KeyError(f"No transaction {tx_id}")
        self._checked(row["ticker"], lambda rows: [t for t in rows if t["id"] != tx_id],
                      lambda c: c.execute("DELETE FROM transactions WHERE id=?", (tx_id,)))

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
        txs = self._txs()
        every = build_positions(txs)
        pos = {t: p for t, p in every.items() if p.shares > EPS}
        tickers = list(pos)
        today = dt.date.today().isoformat()
        closed = closed_lately(txs, today)
        assets = {a["ticker"]: a for a in self.db.all("SELECT * FROM assets")}
        cash_rows = self.db.all("SELECT * FROM cash")
        sold = [t for t, p in every.items() if p.sales]
        sold_cur = {t: (assets.get(t) or {}).get("currency") or base for t in sold}
        # The exchange rates for the currencies already known (saved with each asset, and the cash) come in the same
        # fetch as the prices; only a currency the prices reveal for the first time needs a second one.
        known = {(assets.get(t) or {}).get("currency") for t in tickers + closed} | {c["currency"] for c in cash_rows} | set(sold_cur.values())
        early = [fx_ticker(c, base) for c in sorted(c for c in known if c and c != base)]
        got = self.quotes.get(tickers + closed + early, force=force)
        quotes = {t: got[t] for t in tickers if t in got}
        currencies = {got[t].currency for t in tickers + closed if t in got} | {c["currency"] for c in cash_rows} | set(sold_cur.values())
        # fx() below then reads the cache.
        self.quotes.get([x for x in (fx_ticker(c, base) for c in currencies if c != base) if x not in early], force=force)
        fx = {c: self.quotes.fx(c, base) for c in currencies}

        holdings, missing = [], []
        day_bases = []          # what each day change is measured against, base currency (the total's denominator)
        rows: dict[str, list[dict]] = {}
        for x in txs:
            rows.setdefault(x["ticker"], []).append(x)
        for t, p in pos.items():
            q = quotes.get(t)
            a = assets.get(t, {})
            if q is None or fx.get(q.currency) is None:
                missing.append(t)
                continue
            r = fx[q.currency]
            value = p.shares * q.price * r
            cost = p.cost * r if p.cost_known else None
            day_of, span = session_of(q, today)
            day, day_base = day_change(rows.get(t, []), day_of, q.price, q.prev_close, span)
            day = None if day is None else day * r
            if day is not None and day_base:
                day_bases.append(day_base * r)
            holdings.append({
                "ticker": t, "name": a.get("name") or t, "kind": a.get("kind"), "sector": a.get("sector"),
                "industry": a.get("industry"), "country": a.get("country"), "currency": q.currency,
                "shares": p.shares, "price": q.price, "prev_close": q.prev_close, "change_pct": q.change_pct,
                "avg_cost": p.avg_cost if p.cost_known else None, "value": value, "cost": cost,
                "pl": None if cost is None else value - cost,
                "pl_pct": None if not cost else value / cost - 1.0,
                "day_change": day, "day_change_pct": day / (day_base * r) if day is not None and day_base else None,
                "realized": p.realized * r, "first_date": p.first_date,
                "quote_time": q.fetched_at, "market_state": q.market_state,
                "ext_session": q.ext["session"] if q.ext else None, "ext_price": q.ext["price"] if q.ext else None,
                "ext_change_pct": q.ext["change_pct"] if q.ext else None, "ext_time": q.ext["time"] if q.ext else None,
                "ext_change": p.shares * (q.ext["price"] - q.price) * r if q.ext else None,
                "ext_via": ext_via(q.ext),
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
        for t in closed:            # sold out today: its move to the sale price still counts today
            q = got.get(t)
            r = fx.get(q.currency) if q else None
            if q is not None and r is not None:
                day_of, span = session_of(q, today)
                c, b = day_change(rows.get(t, []), day_of, q.price, q.prev_close, span)
                if c is not None:
                    day += c * r
                    if b:
                        day_bases.append(b * r)
        # Measured against what each holding was worth at the last close plus what was bought today (as each row's
        # own %): not against today's value less today's change, which is off as soon as anything was sold today.
        prev = sum(day_bases)
        # Market summary over exchange-traded holdings (same rules as the phone app).
        traded = [h for h in holdings if h.get("market_state") and h["market_state"] != "24h"]
        states = {h["market_state"] for h in traded}
        market = None
        if traded:
            st = next(x for x in ("open", "post", "pre", "night", "closed") if x in states or x == "closed")
            market = {"state": st, "last_trade": None}
        # Every sale with its profit (sale price minus the average buy price, minus fees), newest first.
        sales = []
        for t in sold:
            r = fx.get(sold_cur[t])
            for x in every[t].sales:
                sales.append({"ticker": t, "name": (assets.get(t) or {}).get("name") or t, "date": x["date"],
                              "shares": x["shares"], "profit": None if x["profit"] is None or r is None else x["profit"] * r})
        sales.sort(key=lambda x: x["date"], reverse=True)
        sold_known = [x["profit"] for x in sales if x["profit"] is not None]
        ext_h = [h for h in holdings if h.get("ext_change") is not None]
        # Session label: the market's own state when it is an extended session, else the newest trades' session.
        newest = max(ext_h, key=lambda h: h.get("ext_time") or 0)["ext_session"] if ext_h else None
        ext_session = market["state"] if market and market["state"] in ("pre", "post", "night") else newest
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
            "sales": sales, "sales_pl": sum(sold_known) if sold_known else None,
            "holdings": holdings, "cash": cash, "missing_quotes": missing,
            # stocks whose splits Yahoo has not told yet: their share counts may be off until it does
            "splits_unread": self.quotes.splits_unread(tickers) or None,
            # Why the newest price could not be fetched (a price from earlier in this run, with its time, may still be shown).
            "price_errors": self.quotes.errors(tickers) or None,
            "prices_from": min((q.fetched_at for q in quotes.values()), default=None),
            "by_sector": _group(holdings, "sector", cash_total),
            "by_kind": _group(holdings, "kind", cash_total),
            "provider": self.quotes.provider.name, "as_of": time.time(),
        }

    # ------------------------------------------------------------ history
    HISTORY_TTL = 600.0

    _closes_lock = threading.Lock()

    def _closes(self, cols: list[str], start: str) -> pd.DataFrame:
        """Daily closes, kept for 10 minutes: switching range (1M/1Y/MAX) or Actual/Current
        slices what is already downloaded instead of fetching it again. One download at a time: the page asks for
        "actual" and "current" together, and the second then slices the first's instead of downloading the same."""
        with self._closes_lock:
            return self._closes_now(cols, start)

    def _closes_now(self, cols: list[str], start: str) -> pd.DataFrame:
        # One frame per portfolio, reused for any set of columns inside it: "current" (what is held) is a part of
        # "actual" (every ticker ever traded), so switching between them does not download again.
        hit = getattr(self, "_hist_cache", None)
        if hit and time.time() - hit[0] < self.HISTORY_TTL and hit[1] <= start and set(cols) <= hit[3]:
            df = hit[2]
            return df.loc[df.index >= pd.Timestamp(start), [c for c in cols if c in df.columns]].copy()
        got = self.quotes.provider.history(cols, start)
        if got.empty or got.attrs.get("unsure"):          # a column whose currency was unread is not kept
            return got
        keep, have = got, set(cols)
        if hit and time.time() - hit[0] < self.HISTORY_TTL and hit[1] <= start:      # keep the other columns too
            more = [c for c in hit[2].columns if c not in got.columns]
            if more:
                keep = got.join(hit[2].loc[hit[2].index >= pd.Timestamp(start), more], how="outer")
            have |= hit[3]
        # A column that did not load (one failed download) is asked again in a minute, not drawn as gone for ten.
        short = any(c not in got.columns or got[c].isna().all() for c in cols)
        self._hist_cache = (time.time() - (self.HISTORY_TTL - 60 if short else 0), start, keep, have)
        return got

    def history(self, start: str, mode: str = "actual") -> dict:
        """Daily portfolio value in base currency (holdings only, excludes cash).
        mode='actual': shares held on each day, from the transaction dates.
        mode='current': today's holdings, valued back in time (what-if).
        `parts`: what moved the line, per holding (running totals, one per point: see `line_parts`)."""
        out, frame = self._history(start, mode)
        if frame is not None and out["points"]:
            out["parts"] = line_parts(frame)
        return out

    def _history(self, start: str, mode: str, whole: bool = False) -> tuple[dict, Optional[dict]]:
        """The history and the frame its line is made of: per holding, its closes, rates and shares on the line's days."""
        base = self.base_currency()
        txs = self._txs()
        pos = self.positions()
        tickers = sorted({t["ticker"] for t in txs}) if mode == "actual" else sorted(pos)
        if not tickers:
            return {"base_currency": base, "mode": mode, "points": []}, None
        assets = {a["ticker"]: a for a in self.db.all("SELECT * FROM assets")}
        # Currency from the quotes for what is held (already cached by the summary) and for any row
        # without one, so an ILS stock saved as USD by an old failed lookup is valued right.
        self._sync_currencies([t for t in tickers if t in pos or not (assets.get(t) or {}).get("currency")], assets)
        curs = {assets.get(t, {}).get("currency") or "USD" for t in tickers} - {base}
        fx_cols = [fx_ticker(c, base) for c in curs]
        px = self._closes(tickers + fx_cols, start)
        if px.empty:
            return {"base_currency": base, "mode": mode, "points": []}, None
        # days some stock traded (as on the phone): a stock-market holiday where only the exchange rate moved is no point
        traded = px[[t for t in tickers if t in px.columns]].notna().any(axis=1)
        px = px.sort_index().ffill()[traded.reindex(px.sort_index().index, fill_value=False)]
        if px.empty:
            return {"base_currency": base, "mode": mode, "points": []}, None
        if mode == "actual":        # nothing is held before the first trade: those days are not shown
            px = px[px.index >= pd.Timestamp(min(r["date"] for r in txs))]
            if px.empty:
                return {"base_currency": base, "mode": mode, "points": []}, None
        idx = px.index
        n = len(idx)
        total = np.zeros(n)
        # Start on the first day where every ticker HELD that day (shares > 0) has a price and, if
        # needed, an exchange rate (a range starting on a weekend: stocks are NaN, crypto is not; NaN
        # must not count as 0). A ticker sold before a newer one was listed no longer cuts the chart,
        # and a series with no closes at all is left out of the choice.
        # Plain arrays per column, one conversion each: the loop below runs once per holding over every day.
        arr = {c: px[c].to_numpy(dtype=float) for c in px.columns}
        ones = np.ones(n)
        ok = np.ones(n, dtype=bool)
        gaps: dict[str, np.ndarray] = {}      # per ticker: days it is held but has no price (they push the start)
        vals: dict[str, pd.Series] = {}       # per ticker: its value each day, NaN where it has no price
        cols: dict[str, tuple] = {}           # per ticker: (closes, rate, shares, currency) for the attribution
        by_ticker: dict[str, list[dict]] = {}
        for r in txs:
            by_ticker.setdefault(r["ticker"], []).append(r)
        missing: list[str] = []               # held in this range, but no closes (or no exchange rate): the line lacks them

        def held(t: str) -> bool:
            return mode == "current" or bool((_held(idx, by_ticker.get(t, [])) > EPS).any())
        for t in tickers:
            p = arr.get(t)
            if p is None or np.isnan(p).all():
                if held(t):
                    missing.append(t)
                continue
            cur = assets.get(t, {}).get("currency") or "USD"
            rate = ones if cur == base else arr.get(fx_ticker(cur, base))
            if rate is None or np.isnan(rate).all():
                if held(t):
                    missing.append(t)
                continue
            if mode == "current":
                shares = np.full(n, pos[t].shares)
            else:
                shares = _held(idx, by_ticker.get(t, [])).to_numpy()
            v = shares * p * rate
            gaps[t] = (shares > EPS) & np.isnan(v)
            ok &= ~gaps[t]
            total += np.nan_to_num(v, nan=0.0, posinf=0.0, neginf=0.0)
            if mode == "current":
                vals[t] = pd.Series(v, index=idx)
            cols[t] = (pd.Series(p, index=idx), pd.Series(rate, index=idx), pd.Series(shares, index=idx), cur)
        total = pd.Series(total, index=idx)
        if mode == "current":
            ch = _chained(vals)
            line, scale = ch.pop("_line", None), ch.pop("_scale", None)
            out = {"base_currency": base, "mode": mode, **ch, "missing": missing}
            if line is None:
                return out, None
            return out, _frame(line, cols, scale=scale)
        started_by: list[str] = []
        if ok.any():
            k = int(ok.argmax())
            first = idx[k]
            total = total.iloc[k:]
            # Which holdings made the chart start late: held, with no price the day before the start. A start a
            # few days in (a weekend, a holiday) is not worth a note.
            if k > 0 and (first - idx[0]).days > 7:
                started_by = sorted(t for t, g in gaps.items() if bool(g[k - 1]))
        ret = _twr(total, cols)
        pts = [{"date": d, "value": v, "ret": r} for d, v, r in zip(total.index.strftime("%Y-%m-%d").tolist(), total.tolist(), ret.tolist())
               if np.isfinite(v)]
        out = {"base_currency": base, "mode": mode, "points": thin(pts), "started_by": started_by, "missing": missing}
        return out, _frame(total, cols, trades=by_ticker, start=start, whole=whole)

    # ------------------------------------------------------------ dividends
    def dividends(self) -> dict:
        """Dividend income per holding and year, estimated from the trades (see dividend_income). `unread`: stocks whose
        dividends could not be read (asked again in 10 minutes)."""
        base = self.base_currency()
        txs = self._txs()
        tickers = sorted({t["ticker"] for t in txs})
        divs, unread = self.quotes.dividends(tickers)
        curs = {c for c, _ in divs.values()} - {base}
        q = self.quotes.get([fx_ticker(c, base) for c in curs]) if curs else {}
        rates = {c: (q.get(fx_ticker(c, base)).price if q.get(fx_ticker(c, base)) else None) for c in curs}
        return {**dividend_income(txs, divs, rates, base, dt.date.today().isoformat()), "unread": unread}

    # ------------------------------------------------------------ what moved the portfolio
    def attribution(self, start: Optional[str], whole: bool = False) -> dict:
        """What moved the portfolio since `start` (None: since the last close, at live prices), per holding, in the base
        currency: the price effect, the currency effect where the holding is priced in another currency, and the
        money put in or taken out by trades in the range (flows, not gains). The parts add up to the value change
        exactly, or nothing is shown (`exact` false, no rows). `whole`: since the first record (MAX), see `_frame`."""
        base = self.base_currency()
        if start is None:
            return explain(self._live_frame(base), base)
        frame = self._history(start, "actual", whole)[1]
        return explain(frame, base)

    def _live_frame(self, base: str) -> Optional[dict]:
        """Since the last close: two "days", each holding's previous close and its live price (the dashboard's Today),
        with today's trades as flows."""
        txs = self._txs()
        today = dt.date.today().isoformat()
        tickers = sorted({t for t, p in build_positions(txs).items() if p.shares > EPS} | set(closed_lately(txs, today)))
        if not tickers:
            return None
        qs = self.quotes.get(tickers)
        of = {t: session_of(qs.get(t), today) for t in tickers}
        rows = [r for r in txs if r["ticker"] in of]
        before = build_positions([r for r in rows if held_before(r, *of[r["ticker"]])])
        trades: dict[str, list[dict]] = {}
        for r in rows:
            if not held_before(r, *of[r["ticker"]]):
                trades.setdefault(r["ticker"], []).append(r)
        tickers = [t for t in tickers if t in trades or (t in before and before[t].shares > EPS)]
        if not tickers:
            return None
        curs = {q.currency for q in qs.values()} - {base}
        fq = self.quotes.get([fx_ticker(c, base) for c in curs]) if curs else {}
        cols, missing = {}, []
        for t in tickers:
            q = qs.get(t)
            f = None if q is None or q.currency == base else fq.get(fx_ticker(q.currency, base))
            if q is None or q.price is None or not q.prev_close or (q.currency != base and (f is None or f.price is None)):
                missing.append(t)
                continue
            # The rate at the last close: the pair's own previous close (none known: no currency effect is shown).
            x1 = 1.0 if q.currency == base else f.price
            x0 = 1.0 if q.currency == base else (f.prev_close or None)
            s0 = before[t].shares if t in before else 0.0
            tr = [(1, r["shares"] if r["side"] == "buy" else -r["shares"], r["price"], r["fee"]) for r in trades.get(t, [])]
            cols[t] = {"px": [q.prev_close, q.price], "fx": [x1 if x0 is None else x0, x1],
                       "sh": [s0, s0 + sum(x[1] for x in tr)], "tr": tr, "cur": q.currency, "fx_known": x0 is not None}
        line = [sum(c["sh"][i] * c["px"][i] * c["fx"][i] for c in cols.values()) for i in (0, 1)]
        return {"dates": [None, today], "cols": cols, "line": line, "scale": None, "from_empty": False, "missing": missing}


def _frame(line: pd.Series, cols: dict[str, tuple], scale: Optional[pd.Series] = None,
           trades: Optional[dict[str, list[dict]]] = None, start: Optional[str] = None, whole: bool = False) -> dict:
    """The line's days as plain lists (None = no price), for `attribute`. With `trades` (actual holdings): the trades
    after the first day are flows, placed on the first shown day on or after their date (as `_held` counts them). When
    nothing was held before `start`, the line starts from nothing and the trades up to its first day are flows too.
    A holding typed without a date ("I own N at X") carries the day it was typed, which is not the day it was bought: it
    comes in at that day's close, so its whole past gain is not shown as that week's (`whole`: it is, from the price paid)."""
    idx = line.index
    n = len(idx)
    out = {}
    held_before = False
    for t, (p, x, sh, cur) in cols.items():
        p, x, sh = p.reindex(idx), x.reindex(idx), sh.reindex(idx)
        tr = []
        rows = (trades or {}).get(t, [])
        if rows:
            if start is not None and any(r["date"] < start for r in rows):
                held_before = True
            # Each trade's day: the first shown day on or after its date (one on or before the first day: day 0).
            at = idx.searchsorted(pd.DatetimeIndex([r["date"] for r in rows]), side="left").tolist()
            for i, r in zip(at, rows):
                if i >= n:
                    continue
                typed = not whole and (r.get("source") or "trade") != "trade" and r["date"] == as_of(r)
                close = float(p.iloc[i]) if typed and np.isfinite(p.iloc[i]) else None
                tr.append((i, r["shares"] if r["side"] == "buy" else -r["shares"],
                           r["price"] if close is None else close, r["fee"] if close is None else 0.0))
        out[t] = {"px": _plain(p), "fx": _plain(x), "sh": sh.to_numpy(dtype=float).tolist(), "tr": tr, "cur": cur,
                  "fx_known": True}
    from_empty = trades is not None and not held_before
    for c in out.values():          # trades up to the first day: part of the starting value, unless the line starts from nothing
        c["tr"] = [r for r in c["tr"] if r[0] > 0 or from_empty]
    return {"dates": idx.strftime("%Y-%m-%d").tolist(), "cols": out, "line": line.to_numpy(dtype=float).tolist(),
            "scale": None if scale is None else [float(v) for v in scale.reindex(idx).fillna(1.0).tolist()],
            "from_empty": from_empty, "missing": []}


def _plain(s: pd.Series) -> list[Optional[float]]:
    a = s.to_numpy(dtype=float)
    out: list[Optional[float]] = a.tolist()
    for i in np.flatnonzero(np.isnan(a)).tolist():
        out[i] = None
    return out


def attribute(cols: dict[str, dict], n: int, scale: Optional[list[float]] = None, from_empty: bool = False) -> dict[str, dict]:
    """Each holding's part of the portfolio's value change, day by day, in the base currency.

    cols[t]: "px" its closes in its own currency (None = no price that day), "fx" the rate to the base currency, "sh" the
    shares held at the end of each day, "tr" the trades in the range as (day, shares: + buy / - sell, price, fee).
    Shares held from one day to the next earn the price move at the old rate (price effect) and the rate move on the new
    price (currency effect). A trade is money in or out (a flow), not a gain: shares bought at p that close at P that
    day gained shares x (P - p), less the fee. So each day: value change = price + currency + flow, exactly.
    `scale`: the chained line's factor per day (today's holdings valued back; 1 once every holding has a price).
    `from_empty`: nothing was held before the first day, so its trades are flows too (the line starts from 0).
    Returns per holding the running totals "price", "fx" and "flow", one per day.
    The same sums as the day-by-day loop of `attribute` in web/src/local/portfolio.ts, as whole-array steps: each day's
    moves at once, the trades added on their days, then running totals (years of days x dozens of holdings)."""
    out = {}
    k = np.asarray(scale, dtype=float)[1:n] if scale else 1.0
    for t, c in cols.items():
        px = np.asarray(c["px"], dtype=float)          # None (no price) becomes NaN
        fx = np.asarray(c["fx"], dtype=float)
        sh = np.asarray(c["sh"], dtype=float)
        dp, df, dw = np.zeros(n), np.zeros(n), np.zeros(n)
        if n > 1:
            s0 = sh[:-1]
            ok = (s0 > EPS) & np.isfinite(px[:-1]) & np.isfinite(fx[:-1]) & np.isfinite(px[1:]) & np.isfinite(fx[1:])
            with np.errstate(invalid="ignore"):
                dp[1:] = np.where(ok, k * s0 * (px[1:] - px[:-1]) * fx[:-1], 0.0)
                df[1:] = np.where(ok, k * s0 * px[1:] * (fx[1:] - fx[:-1]), 0.0)
        for d, q, p, f in c["tr"]:
            if (d > 0 or from_empty) and np.isfinite(px[d]) and np.isfinite(fx[d]):
                flow = (q * p + f) * fx[d]
                dw[d] += flow
                dp[d] += q * px[d] * fx[d] - flow
        out[t] = {"price": np.cumsum(dp).tolist(), "fx": np.cumsum(df).tolist(), "flow": np.cumsum(dw).tolist()}
    return out


def _adds_up(parts: dict[str, dict], line: list[float], from_empty: bool, i: int) -> bool:
    """Do the parts add up to the line's change from its start to day i? (A day a holding had no price breaks it.)"""
    got = sum(p["price"][i] + p["fx"][i] + p["flow"][i] for p in parts.values())
    want = line[i] - (0.0 if from_empty else line[0])
    return abs(got - want) <= 0.01 + 1e-9 * max(abs(line[i]), abs(line[0]))


def line_parts(frame: dict) -> Optional[dict]:
    """What moved the history line, per holding: running totals since the first point (price + currency effect), plus
    the money put in or taken out by trades, one per point (thinned like the points). A period's parts are the
    differences between its two ends; they add up to the line's change. None when they do not add up."""
    n = len(frame["dates"])
    parts = attribute(frame["cols"], n, frame["scale"], frame["from_empty"])
    if not n or not _adds_up(parts, frame["line"], frame["from_empty"], n - 1):
        return None
    keep = np.flatnonzero(np.isfinite(np.asarray(frame["line"], dtype=float)))
    keep = keep[_thin_idx(len(keep))]
    tickers = sorted(parts)
    flow = sum((np.asarray(parts[t]["flow"]) for t in tickers), np.zeros(n))
    return {"tickers": tickers,
            "gain": [np.round((np.asarray(parts[t]["price"]) + np.asarray(parts[t]["fx"]))[keep], 2).tolist() for t in tickers],
            "flow": np.round(flow[keep], 2).tolist()}


def explain(frame: Optional[dict], base: str) -> dict:
    """The attribution of a frame: per holding its gain (price + currency effect) and flows over the whole range, ranked
    by size. `pct` is the gain on what was at work (the starting value plus money put in); the portfolio's `pct` is
    the same over all holdings. Nothing to show, or parts that do not add up: no rows."""
    empty = {"base_currency": base, "from": None, "to": None, "start_value": None, "end_value": None, "flows": None,
             "gain": None, "pct": None, "exact": False, "rows": [], "missing": (frame or {}).get("missing", [])}
    if not frame or len(frame["dates"]) < 2 or not frame["cols"]:
        return empty
    n = len(frame["dates"])
    parts = attribute(frame["cols"], n, frame["scale"], frame["from_empty"])
    if not _adds_up(parts, frame["line"], frame["from_empty"], n - 1):
        return empty
    rows = []
    at_work = 0.0
    for t, c in frame["cols"].items():
        p = parts[t]
        start_v = 0.0 if frame["from_empty"] else c["sh"][0] * (c["px"][0] or 0.0) * (c["fx"][0] or 0.0)
        put_in = sum(max(0.0, (q * pr + f) * c["fx"][d]) for d, q, pr, f in c["tr"] if c["fx"][d] is not None)
        at_work += start_v + put_in
        price, fx, flow = p["price"][-1], p["fx"][-1], p["flow"][-1]
        gain = price + fx
        if abs(gain) < 0.005 and abs(flow) < 0.005:
            continue
        rows.append({"ticker": t, "currency": c["cur"], "gain": gain, "price": price,
                     "fx": fx if c["cur"] != base and c["fx_known"] else None, "flow": flow,
                     "pct": gain / (start_v + put_in) if start_v + put_in > EPS else None})
    rows.sort(key=lambda r: (-abs(r["gain"]), r["ticker"]))
    start_value = 0.0 if frame["from_empty"] else frame["line"][0]
    gain = sum(r["gain"] for r in rows)
    flows = sum(r["flow"] for r in rows)
    return {**empty, "from": frame["dates"][0], "to": frame["dates"][-1], "start_value": start_value,
            "end_value": frame["line"][-1], "flows": flows, "gain": gain,
            "pct": gain / at_work if at_work > EPS else None, "exact": True, "rows": rows}


DIVIDEND_NOTE = ("Estimated from your trades: the shares you held the day before each ex-dividend date times the dividend per "
                 "share, before tax and fees. Totals are in {base} at today's exchange rates.")


def dividend_income(txs: list[dict], divs: dict[str, tuple[str, list[tuple[str, float]]]], rates: dict[str, Optional[float]],
                    base: str, today: str) -> dict:
    """Dividend income per holding and year, estimated from the trades (in today's share units) and each stock's dividends
    per share (ex-date, amount, in its currency): shares held at the end of the day before the ex-date. Each year's total
    is in `base` at today's rates (`rates`: currency -> its price in base); a currency without a rate is left out of the
    total and the year is marked incomplete. Same rules as dividendIncome in web/src/local/portfolio.ts."""
    by: dict[str, list[dict]] = {}
    for r in txs:
        by.setdefault(r["ticker"], []).append(r)
    rows: dict[tuple[str, str], dict] = {}
    for tk in sorted(divs):
        cur, pays = divs[tk]
        trades = sorted(by.get(tk, []), key=lambda r: r["date"])
        for day, amount in sorted(pays):
            if day > today or not trades or trades[0]["date"] >= day:
                continue
            held = sum(r["shares"] if r["side"] == "buy" else -r["shares"] for r in trades if r["date"] < day)
            if held <= EPS:
                continue
            row = rows.setdefault((day[:4], tk), {"ticker": tk, "currency": cur, "year": day[:4], "amount": 0.0, "payments": 0})
            row["amount"] += held * amount
            row["payments"] += 1
    years: dict[str, dict] = {}
    for (year, _), row in rows.items():
        y = years.setdefault(year, {"year": year, "total": 0.0, "complete": True})
        rate = 1.0 if row["currency"] == base else rates.get(row["currency"])
        if rate is None:
            y["complete"] = False
        else:
            y["total"] += row["amount"] * rate
    return {"base_currency": base, "years": sorted(years.values(), key=lambda y: y["year"], reverse=True),
            "rows": sorted(rows.values(), key=lambda r: (-int(r["year"]), -r["amount"], r["ticker"])),
            "note": DIVIDEND_NOTE.format(base=base)}


def _twr(total: pd.Series, cols: dict[str, tuple]) -> np.ndarray:
    """Your return since the line's first day, time-weighted: each day's change of what was held the day before, chained.
    Your own buys and sells move the value but not this (a trade counts at that day's close); a day after holding
    nothing counts as no change. Prices and exchange rates only: fees and dividends are not in it (local/portfolio.ts twr)."""
    idx = total.index
    n = len(idx)
    held = np.zeros(n)                       # day i: the shares held at the end of day i-1, at day i's prices
    for p, rate, sh, _ in cols.values():
        p_, r_, s_ = (x.reindex(idx).to_numpy(dtype=float) for x in (p, rate, sh))
        held[1:] += np.nan_to_num(s_[:-1] * p_[1:] * r_[1:], nan=0.0, posinf=0.0, neginf=0.0)
    v = total.to_numpy(dtype=float)
    step = np.ones(n)
    for i in range(1, n):
        if v[i - 1] > EPS and np.isfinite(v[i - 1]):
            step[i] = held[i] / v[i - 1]
    return np.cumprod(step) - 1.0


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
    return [pts[i] for i in _thin_idx(len(pts))]


def _thin_idx(n: int) -> list[int]:
    """The positions `thin` keeps out of n."""
    if n <= MAX_POINTS:
        return list(range(n))
    k = -(-n // MAX_POINTS)
    out = list(range(0, n, k))
    return out if out[-1] == n - 1 else out + [n - 1]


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
    # For the attribution: each day the line moves by total[i-1] / den[i] times the sum of the holdings' own moves.
    scale = (total.shift(1) / den).where(den > 0, 1.0)
    scale.iloc[0] = 1.0
    return {"points": thin(pts), "joined": joined, "started_by": [], "_line": total, "_scale": scale}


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
    day = dt.date.fromisoformat(d)
    # A mistyped year (0202, 2062) would apply every split there ever was, or count shares not bought yet. One day ahead is
    # allowed: the server's clock can be behind the user's day (Docker runs in UTC).
    if day.year < 1900 or day > dt.date.today() + dt.timedelta(days=1):
        raise ValueError(f"The date {day.isoformat()} is not possible: check the year.")
    return day.isoformat()

