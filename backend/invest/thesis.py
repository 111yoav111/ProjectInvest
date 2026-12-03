"""Thesis tracker: why the user owns a stock, and 2-4 conditions that must stay true, checked by code (never by the AI).

A condition is {metric, op, value}, e.g. revenue growth y/y > 15. Each check says which number it used, its period and
where it came from; a number that is not available is "unknown" (never "holds"). A failed condition is shown as
"thesis condition failed": the user decides what it means. Reviews are prompted 3 and 12 months after the thesis was
written. The thesis is the user's own text and stays in the local database.
"""
from __future__ import annotations

import datetime as dt
import json
from typing import Any, Callable, Optional

from .db import DB

METRICS: dict[str, dict[str, str]] = {
    "price": {"label": "Price", "unit": ""},
    "revenue_growth": {"label": "Revenue growth y/y", "unit": "%"},
    "gross_margin": {"label": "Gross margin", "unit": "%"},
    "op_margin": {"label": "Operating margin", "unit": "%"},
    "pe": {"label": "P/E (trailing)", "unit": ""},
}
OPS = (">", "<")
MAX_CONDITIONS = 4
REVIEWS = ((3, "3-month"), (12, "12-month"))

SCHEMA = """CREATE TABLE IF NOT EXISTS theses (
    ticker      TEXT PRIMARY KEY,
    why         TEXT NOT NULL DEFAULT '',
    conditions  TEXT NOT NULL DEFAULT '[]',
    created_at  TEXT NOT NULL,
    reviewed_at TEXT,
    updated_at  TEXT NOT NULL
)"""


def _ensure(db: DB) -> None:
    with db.tx() as c:
        c.execute(SCHEMA)


def validate(conditions: Any) -> list[dict]:
    if not isinstance(conditions, list) or len(conditions) > MAX_CONDITIONS:
        raise ValueError(f"at most {MAX_CONDITIONS} conditions")
    out = []
    for c in conditions:
        if not isinstance(c, dict) or c.get("metric") not in METRICS or c.get("op") not in OPS:
            raise ValueError(f"a condition is a metric ({', '.join(METRICS)}), > or <, and a number")
        v = c.get("value")
        if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or abs(v) > 1e12:
            raise ValueError("a condition's value must be a number")
        out.append({"metric": c["metric"], "op": c["op"], "value": float(v)})
    return out


def text_of(c: dict) -> str:
    m = METRICS[c["metric"]]
    return f"{m['label']} {c['op']} {c['value']:g}{m['unit']}"


def get(db: DB, ticker: str) -> Optional[dict]:
    _ensure(db)
    r = db.one("SELECT * FROM theses WHERE ticker=?", (ticker,))
    if r:
        r["conditions"] = json.loads(r["conditions"])
    return r


def save(db: DB, ticker: str, why: str, conditions: Any, today: Optional[dt.date] = None) -> dict:
    conds = validate(conditions)
    why = str(why or "").strip()[:2000]
    day = (today or dt.date.today()).isoformat()
    _ensure(db)
    with db.tx() as c:
        c.execute("INSERT INTO theses(ticker, why, conditions, created_at, updated_at) VALUES(?,?,?,?,?) "
                  "ON CONFLICT(ticker) DO UPDATE SET why=excluded.why, conditions=excluded.conditions, updated_at=excluded.updated_at",
                  (ticker, why, json.dumps(conds), day, day))
    return get(db, ticker) or {}


def reviewed(db: DB, ticker: str, today: Optional[dt.date] = None) -> None:
    _ensure(db)
    with db.tx() as c:
        c.execute("UPDATE theses SET reviewed_at=? WHERE ticker=?", ((today or dt.date.today()).isoformat(), ticker))


def delete(db: DB, ticker: str) -> None:
    _ensure(db)
    with db.tx() as c:
        c.execute("DELETE FROM theses WHERE ticker=?", (ticker,))


def _months_after(d: dt.date, n: int) -> dt.date:
    y, m = divmod(d.month - 1 + n, 12)
    import calendar
    return dt.date(d.year + y, m + 1, min(d.day, calendar.monthrange(d.year + y, m + 1)[1]))


def review_due(t: dict, today: dt.date) -> Optional[str]:
    """The newest review milestone that has passed and was not reviewed after, e.g. "3-month"."""
    created = dt.date.fromisoformat(t["created_at"][:10])
    done = dt.date.fromisoformat(t["reviewed_at"][:10]) if t.get("reviewed_at") else None
    due = None
    for n, name in REVIEWS:
        at = _months_after(created, n)
        if today >= at and (done is None or done < at):
            due = name
    return due


# ------------------------------------------------------------------ the numbers (live, from the data tools)
def facts(ticker: str) -> dict[str, dict]:
    """{metric: {value, as_of, source}} for what could be read; a missing metric is simply absent."""
    from .tools import fresh, yahoo
    out: dict[str, dict] = {}
    try:
        q = (fresh.quote([ticker]).get("quotes") or {}).get(ticker) or {}
        if q.get("price") is not None:
            out["price"] = {"value": q["price"], "as_of": q.get("last_trade") or "", "source": f"https://finance.yahoo.com/quote/{ticker}"}
    except Exception:
        pass
    try:
        qs = yahoo.financials(ticker).get("quarterly")
        q0 = qs[0] if isinstance(qs, list) and qs else {}
        src = f"https://finance.yahoo.com/quote/{ticker}/financials"
        for k, key in (("revenue_growth", "revenue_growth_pct"), ("gross_margin", "gross_margin_pct"), ("op_margin", "op_margin_pct")):
            if q0.get(key) is not None:
                out[k] = {"value": q0[key], "as_of": f"quarter ending {q0.get('period')}", "source": src}
    except Exception:
        pass
    try:
        from .prices import confirm_pe, normalize_currency
        i = yahoo._info(ticker, 3600)
        raw = i.get("currentPrice") or i.get("regularMarketPrice")
        cur, price = normalize_currency(i.get("currency"), raw)
        pe = confirm_pe(i, "trailingPE", "trailingEps", price or 0, cur)        # double-checked against price / EPS
        if isinstance(pe, (int, float)) and pe > 0:
            out["pe"] = {"value": round(float(pe), 1), "as_of": "trailing 12 months", "source": f"https://finance.yahoo.com/quote/{ticker}/key-statistics"}
    except Exception:
        pass
    return out


def evaluate(conditions: list[dict], f: dict[str, dict]) -> list[dict]:
    rows = []
    for c in conditions:
        got = f.get(c["metric"])
        row: dict[str, Any] = {"text": text_of(c), "metric": c["metric"]}
        if not got or got.get("value") is None:
            row["status"] = "unknown"
        else:
            v = float(got["value"])
            ok = v > c["value"] if c["op"] == ">" else v < c["value"]
            row.update(status="holds" if ok else "failed", value=v, as_of=got.get("as_of"), source=got.get("source"))
        rows.append(row)
    return rows


def check(db: DB, ticker: str, facts_fn: Callable[[str], dict] = facts, today: Optional[dt.date] = None) -> dict:
    t = get(db, ticker)
    if not t:
        return {"ticker": ticker, "thesis": None}
    rows = evaluate(t["conditions"], facts_fn(ticker) if t["conditions"] else {})
    return {"ticker": ticker, "why": t["why"], "conditions": rows,
            "failed": [r["text"] for r in rows if r["status"] == "failed"],
            "review_due": review_due(t, today or dt.date.today()),
            "note": "Checked by code from the numbers shown. A failed condition is the user's own rule, not advice."}


def all_tickers(db: DB) -> list[str]:
    _ensure(db)
    return [r["ticker"] for r in db.all("SELECT ticker FROM theses ORDER BY ticker")]
