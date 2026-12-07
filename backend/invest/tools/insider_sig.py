"""The `insiders` signal (Cohen, Malloy & Pomorski 2012): open-market trades from the company's Form 4s of the last
90 days, minus 10b5-1 plan trades and "routine" insiders (who traded in the same month in each of the prior 3
years). Routine checks read only the owner's own filing list and that month's Form 4s. Through the SEC gate with the
user's own contact; kept in memory only, never on disk. A filing that cannot be read is counted and shown.
"""
from __future__ import annotations

import datetime as dt
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

from . import signals as S

MAX_READS = 160
WORKERS = 4          # Form 4 reads in flight: enough to keep the SEC gate (8 a second) busy, never past it
OWNER_CIK = re.compile(r"<rptOwnerCik>\s*0*(\d+)\s*</rptOwnerCik>")


def _form4(row: dict, ua: str, state: dict) -> Optional[list[dict]]:
    """One Form 4's open-market rows with the owner's CIK; None when it could not be read."""
    from ..disclosures import sec
    with state["lock"]:
        hit = state["seen"].get(row["acc"])
        if hit is not None:
            return hit
        if state["reads"] >= MAX_READS:
            state["skipped"] += 1
            return None
        state["reads"] += 1
    raw = row["url"].rsplit("/", 1)[0].rsplit("/xsl", 1)[0] + "/" + row["url"].rsplit("/", 1)[1]
    try:
        xml = sec._get(raw, ua, "text")
        m = OWNER_CIK.search(xml)
        rows = [{"owner": m.group(1) if m else x["name"], "name": x["name"], "code": x["code"], "date": x["date"],
                 "value": x["value"], "planned_10b5_1": x["planned_10b5_1"]}
                for x in sec.parse_form4(xml, row["index"]) if x["code"] in ("P", "S")]
    except sec.NeedsContact:
        raise
    except Exception:
        with state["lock"]:
            state["failed"] += 1
        return None
    with state["lock"]:
        state["seen"][row["acc"]] = rows
    return rows


def _routine(trades: list[dict], rows: list[dict], today: dt.date, ua: str, state: dict, ex: ThreadPoolExecutor) -> set[str]:
    """The "routine" insiders among those active in the last 90 days: traded in the same month in each of the prior
    3 years. One check per owner (their own filing list, then that month's Form 4s), owners checked side by side."""
    from ..disclosures import sec
    cutoff = (today - dt.timedelta(days=90)).isoformat()
    active: dict[str, str] = {}
    for t in trades:
        if t["date"] >= cutoff and not t["planned_10b5_1"]:
            active[t["owner"]] = max(active.get(t["owner"], ""), t["date"])

    def check(owner: str, last: str) -> bool:
        y, m = int(last[:4]), int(last[5:7])
        try:
            own = sec._cached(f"sub:{owner}", lambda: sec._get(f"https://data.sec.gov/submissions/CIK{int(owner):010d}.json", ua))
            mine = set((own.get("filings") or {}).get("recent", {}).get("accessionNumber") or [])
        except sec.NeedsContact:
            raise
        except Exception:
            with state["lock"]:
                state["failed"] += 1
            return False
        months: dict[int, set[int]] = {}
        for back in (1, 2, 3):
            ym = f"{y - back}-{m:02d}"
            cands = [r for r in rows if r["acc"] in mine and (r["report"] or r["filed"])[:7] == ym][:4]
            if any(t["owner"] == owner and t["date"][:7] == ym for r in cands for t in (_form4(r, ua, state) or [])):
                months.setdefault(y - back, set()).add(m)
            else:
                break
        return S.is_routine(months, m, y)

    owners = [(o, last) for o, last in active.items() if o.isdigit()]
    return {o for (o, _), yes in zip(owners, ex.map(lambda a: check(*a), owners)) if yes}


def signal(ticker: str, settings: Optional[dict] = None, today: Optional[dt.date] = None) -> dict:
    from ..disclosures import sec
    from . import edgar
    from .health import today as _today
    today = today or _today()
    try:
        ua = edgar.ua(settings)
    except sec.NeedsContact:
        return edgar.needs_contact("insider signal")
    c, sub = edgar.submissions(ticker, ua)
    if c is None:
        return S.sig(S.NONE, "no SEC filer (non-US listing)")
    rows = [r for r in edgar.filings_since(c, sub, ua, dt.date(today.year - 4, 1, 1)) if r["form"] == "4"]
    state = {"seen": {}, "reads": 0, "failed": 0, "skipped": 0, "lock": threading.Lock()}
    recent = [r for r in rows if (today - dt.date.fromisoformat(r["filed"])).days <= 100]
    with ThreadPoolExecutor(WORKERS) as ex:      # in order; each read still passes the SEC gate
        trades = [t for got in ex.map(lambda r: _form4(r, ua, state), recent) for t in (got or [])]
        routine = _routine(trades, rows, today, ua, state, ex)
    out = S.insiders(trades, routine, today)
    if routine:
        out["routine"] = len(routine)
    bad = state["failed"] + state["skipped"]
    if bad:
        out["unread"] = f"{bad} Form 4 filings not read"
    out["src"] = f"https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={c}&type=4&owner=include&count=40"
    return out
