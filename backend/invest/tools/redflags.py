"""`redflags`: filing red flags, offerings and an IPO lock-up from the company's SEC filing list (1-2 requests), plus a
filing's text only when one needs reading: an 8-K Item 4.01 (auditor change), up to 3 Item 5.02s (officer exits), the
latest 10-K when free cash flow is negative (going-concern opinion), the 424B4 of an IPO under 2 years old (lock-up
term). Through the SEC gate with the user's own contact; kept in memory only. Labels: tools/signals.py.

  python -m invest.tools redflags NVDA
"""
from __future__ import annotations

import datetime as dt
import re
from collections import Counter
from typing import Callable, Optional, Union

from . import signals as S
from ._util import clean

# 8-K Item 4.01: bear only when the auditor resigned or declined to stand for re-election, or the 8-K discloses a
# disagreement or a reportable event (Reg S-K Item 304(a)(1)(iv)/(v)). A plain dismissal with a successor: none.
RESIGNED = re.compile(r"\b(resign(?:ed|ation)|declin(?:ed|es|ing) to stand for re-?election)\b", re.I)
NO_DISAGREE = re.compile(r"\b(no|were not any|did not have any|there have been no)\s+(?:such\s+)?disagreements?\b", re.I)
NO_EVENTS = re.compile(r"\b(no|were not any|there have been no)\s+(?:other\s+)?[\"“]?reportable events?\b", re.I)
OFFICER = re.compile(r"\b(chief executive officer|chief financial officer)\b", re.I)
LEAVES = re.compile(r"\b(resign\w*|retire\w*|step(?:ped|ping|s)? down|depart\w*|terminat\w*|separat\w*|will leave|left the company)\b", re.I)
SUCCESSOR = re.compile(r"\b(appoint\w*|named|succeed\w*|successor|interim|promot\w*|will serve as|elected)\b", re.I)
GOING_CONCERN = re.compile(r"substantial doubt (?:about|as to|regarding) (?:the company's|our|its|the entity's) ability to continue as a going concern", re.I)
HEDGED = re.compile(r"\b(could|may|might|would|if|whether|no|not)\b[^.]{0,80}$", re.I)
LOCKUP = re.compile(r"(\d{2,3})\s*days\s+after\s+the\s+date\s+of\s+this\s+prospectus", re.I)


def auditor_change(text: str) -> Optional[str]:
    """Why an 8-K 4.01 is a red flag, or None for a plain dismissal."""
    if RESIGNED.search(text):
        return "auditor resigned or declined"
    if re.search(r"\bdisagreements?\b", text, re.I) and not NO_DISAGREE.search(text):
        return "disagreement with auditor disclosed"
    if re.search(r"\breportable events?\b", text, re.I) and not NO_EVENTS.search(text):
        return "reportable event disclosed"
    return None


def officer_exit(text: str) -> Optional[str]:
    """'CEO'/'CFO' when an 8-K 5.02 reports that officer leaving and names no successor (an interim counts as one)."""
    who = set()
    for s in re.split(r"(?<=[.;])\s+", text):
        m = OFFICER.search(s)
        if m and LEAVES.search(s):
            who.add("CEO" if "executive" in m.group(1).lower() else "CFO")
    if not who or SUCCESSOR.search(text):
        return None
    return "/".join(sorted(who))


def going_concern(text: str) -> bool:
    """A stated going-concern doubt; risk-factor wording ("could raise substantial doubt") does not count."""
    for m in GOING_CONCERN.finditer(text):
        before = text[max(0, m.start() - 120):m.start()]
        if not HEDGED.search(before):
            return True
    return False


def lockup_days(text: str) -> Optional[int]:
    days = [int(x) for x in LOCKUP.findall(text) if 30 <= int(x) <= 540]
    return Counter(days).most_common(1)[0][0] if days else None


def redflags(ticker: str, settings: Optional[dict] = None, fcf: Union[None, float, Callable[[], Optional[float]]] = None,
             today: Optional[dt.date] = None) -> dict:
    """`fcf` (free cash flow, from `health`) may be a function: it is asked only once the 8-K checks are done, so
    `health.run` loads the company facts meanwhile."""
    from ..disclosures import sec
    from . import edgar
    from .health import today as _today
    today = today or _today()
    try:
        ua = edgar.ua(settings)
    except sec.NeedsContact:
        n = edgar.needs_contact("redflags")
        return {"t": ticker, "red": n, "offer": n, "lockup": n, "needs": "SEC contact (Settings > Data sources)"}
    c, sub = edgar.submissions(ticker, ua)
    if c is None:
        n = S.sig(S.NONE, "no SEC filer (non-US listing)")
        return {"t": ticker, "red": n, "offer": n, "lockup": n}
    rows = edgar.filings_since(c, sub, ua, today - dt.timedelta(days=760))
    read, failed, src = 0, 0, []

    def txt(url: str) -> Optional[str]:
        nonlocal read, failed
        read += 1
        try:
            return edgar.text(url, ua)
        except sec.NeedsContact:
            raise
        except Exception:
            failed += 1
            return None
    year_ago = (today - dt.timedelta(days=366)).isoformat()
    auditor = None
    a401 = next((r for r in rows if r["form"] == "8-K" and "4.01" in str(r["items"] or "").split(",") and r["filed"] >= year_ago), None)
    if a401:
        t = txt(a401["url"])
        why = auditor_change(t) if t else None
        if why:
            auditor = {"filed": a401["filed"], "why": why}
            src.append(a401["index"])
    exits = []
    for r in [r for r in rows if r["form"] == "8-K" and "5.02" in str(r["items"] or "").split(",") and r["filed"] >= year_ago][:3]:
        t = txt(r["url"])
        who = officer_exit(t) if t else None
        if who:
            exits.append({"filed": r["filed"], "who": who})
            src.append(r["index"])
    gc = None
    if callable(fcf):
        fcf = fcf()
    if fcf is not None and fcf < 0:
        k10 = next((r for r in rows if r["form"] == "10-K"), None)
        if k10:
            t = txt(k10["url"])
            if t and going_concern(t):
                gc = {"filed": k10["filed"]}
                src.append(k10["index"])
    tenk = [r["filed"] for r in rows if r["form"] in ("10-K", "10-Q")]
    public_since = min(tenk) if tenk else None
    ipo = next((r for r in rows if r["form"] == "424B4"), None)
    days = None
    if ipo and (today - dt.date.fromisoformat(ipo["filed"])).days <= 731:
        t = txt(ipo["url"])
        days = lockup_days(t) if t else None
        src.append(ipo["index"])
    out = {"t": ticker, "red": S.red_flags(rows, today, auditor, exits, gc),
           "offer": S.offerings(rows, today, fcf, public_since),
           "lockup": S.lockup(ipo["filed"] if ipo else None, days, today),
           "src": [f"https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={c}&type=8-K&dateb=&owner=include&count=40", *src][:5]}
    if failed:
        out["unread"] = f"{failed} of {read} filing texts did not load"
    return clean(out)
