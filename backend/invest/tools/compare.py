"""`compare A B [C D]`: companies side by side, each figure with the end of the period it is for.

Built on the same reads as `peers` (company ratios) and `financials` (the statements). A figure's period end travels
with it; when the companies' latest quarters (or fiscal years) end more than 20 days apart, the row is flagged: the
numbers are not for the same months. A value the source does not have is "n/a", never filled in.
`table` is ready to put in a report section as it is (ReportView draws it).
"""
from __future__ import annotations

import datetime as dt
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Optional

from ._util import big, pct, r, yahoo_url

NA = "n/a"
APART_DAYS = 20


def _fetch(t: str) -> dict:
    from .peers import _safe_info
    from .yahoo import _t, statement_table
    y = _t(t)
    out: dict[str, Any] = {"info": _safe_info(t)}
    for k, args in (("q", ("quarterly_financials", "quarterly_cashflow", "quarterly_balance_sheet", 5, 4)),
                    ("a", ("financials", "cashflow", "balance_sheet", 2, 1))):
        try:
            out[k] = statement_table(getattr(y, args[0]), getattr(y, args[1]), getattr(y, args[2]), args[3], lag=args[4])
        except Exception:
            out[k] = []
    return out


# (label, unit, where: q = latest quarter, a = latest fiscal year, now = as of the read, key)
ROWS = [("Revenue", "reported currency", "q", "revenue"), ("Revenue growth y/y", "%", "q", "revenue_growth_pct"),
        ("Gross margin", "%", "q", "gross_margin_pct"), ("Operating margin", "%", "q", "op_margin_pct"),
        ("Net margin", "%", "q", "net_margin_pct"), ("EPS (diluted)", "per share", "q", "eps"),
        ("Free cash flow", "reported currency", "q", "free_cash_flow"),
        ("Cash", "reported currency", "q", "cash"), ("Debt", "reported currency", "q", "debt"),
        ("Revenue", "reported currency", "a", "revenue"), ("Revenue growth y/y", "%", "a", "revenue_growth_pct"),
        ("Operating margin", "%", "a", "op_margin_pct"),
        ("Market cap", "trading currency", "now", "marketCap"), ("Forward P/E", "x", "now", "forwardPE"),
        ("Price / sales (TTM)", "x", "now", "priceToSalesTrailing12Months"), ("1y price change", "%", "now", "52WeekChange")]
WHERE = {"q": "latest quarter", "a": "latest fiscal year", "now": "as of this read"}


def _days_apart(ends: list[Optional[str]]) -> Optional[int]:
    ds = [dt.date.fromisoformat(e) for e in ends if e]
    return (max(ds) - min(ds)).days if len(ds) > 1 else None


def _now_value(info: dict, key: str) -> Any:
    v = info.get(key)
    if v is None:
        return NA
    if key == "marketCap":
        return big(v) or NA
    if key == "52WeekChange":
        return pct(v)
    return r(v, 1)


def compare(tickers: list[str], fetch: Callable[[str], dict] = _fetch) -> dict:
    tickers = list(dict.fromkeys(tickers))[:4]
    if len(tickers) == 1:                        # one name: against its first peers
        from .peers import find_peers
        tickers += find_peers(tickers[0])["peers"][:3]
    if len(tickers) < 2:
        raise ValueError("compare needs at least two tickers (or one with known peers)")
    with ThreadPoolExecutor(len(tickers)) as ex:
        data = dict(zip(tickers, ex.map(fetch, tickers)))
    ends = {w: [((data[t].get(w) or [{}])[0] or {}).get("period") for t in tickers] for w in ("q", "a")}
    flags: list[str] = []
    for w, label in (("q", "quarters"), ("a", "fiscal years")):
        apart = _days_apart(ends[w])
        if apart is not None and apart > APART_DAYS:
            flags.append(f"Latest {label} end {apart} days apart ({', '.join(f'{t} {e or NA}' for t, e in zip(tickers, ends[w]))}): "
                         "not the same months, compare with care")
    rows: list[list[Any]] = [["Quarter ended", "date", *[e or NA for e in ends["q"]]],
                             ["Fiscal year ended", "date", *[e or NA for e in ends["a"]]]]
    for label, unit, w, key in ROWS:
        if w == "now":
            vals = [_now_value(data[t].get("info") or {}, key) for t in tickers]
        else:
            vals = [(((data[t].get(w) or [{}])[0] or {}).get(key)) for t in tickers]
            vals = [NA if v is None else v for v in vals]
        if all(v == NA for v in vals):
            continue
        rows.append([f"{label} ({'Q' if w == 'q' else 'FY' if w == 'a' else 'now'})", unit, *vals])
    currencies = {t: (data[t].get("info") or {}).get("financialCurrency") or (data[t].get("info") or {}).get("currency") for t in tickers}
    if len({c for c in currencies.values() if c}) > 1:
        flags.append("Statements are in different currencies (" + ", ".join(f"{t} {c or NA}" for t, c in currencies.items()) + "): sizes are not comparable as they are")
    return {"tickers": tickers, "as_of": dt.date.today().isoformat(),
            "cols": "[figure (Q = latest quarter, FY = latest fiscal year, now = as of this read), unit, one value per ticker]",
            "rows": rows, "flags": flags or None, "currencies": currencies,
            "table": {"columns": ["", *tickers], "rows": [[row[0], *[str(v) for v in row[2:]]] for row in rows],
                      **({"flags": flags} if flags else {})},
            "note": "Each figure is for the period in its row's 'ended' line. n/a = the source has no value: say so, do not fill it.",
            "sources": [yahoo_url(t, "financials") for t in tickers]}
