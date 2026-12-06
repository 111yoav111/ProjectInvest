"""`report save`'s verdict check for a one-stock analysis: the stance follows the labelled signals.

- The four data sections (street, price, insiders, health) carry the label `brief` voted, nothing else.
- A severe red flag makes the health section bearish, puts the flag first in the summary and forces "low" confidence.
- A stance that goes against the votes (data sections' tally plus the four judged sections) needs a stated reason
  (`ai_opinion.disagrees`).
- Every signal `brief` could not compute (no SEC contact, data not available) is listed in `data_gaps`.

Refusals say exactly what to fix; the draft stays for a retry.
"""
from __future__ import annotations

import re
from typing import Any

DATA = ("street", "price", "insiders", "health")
JUDGED = ("company", "government", "news", "competitors")
LABELS = {"bull", "bear", "none", "mixed"}
TO_SIGNAL = {"bull": {"bullish"}, "bear": {"bearish"}, "mixed": {"mixed"}, "none": {"neutral", "n/a"}}
BULL_WORDS = re.compile(r"\b(buy|accumulate|add|bullish|overweight|long)\b", re.I)
BEAR_WORDS = re.compile(r"\b(sell|trim|reduce|avoid|exit|bearish|underweight|short)\b", re.I)


def direction(stance: str) -> str:
    b, s = bool(BULL_WORDS.search(stance or "")), bool(BEAR_WORDS.search(stance or ""))
    return "bull" if b and not s else "bear" if s and not b else "neutral"


def check(body: dict, kind: str) -> dict:
    sections = [s for s in body.get("sections") or [] if isinstance(s, dict)]
    by_id = {s.get("id"): s for s in sections if s.get("id")}
    tickers = [str(t).upper() for t in body.get("tickers") or []]
    if kind == "analysis" and len(tickers) > 1:
        return _check_each(body, sections, tickers)
    if kind != "analysis" or len(tickers) != 1 or not any(i in by_id for i in DATA):
        return body
    t = tickers[0]
    votes = (body.get("votes") or {}).get(t) if isinstance(body.get("votes"), dict) else None
    if not isinstance(votes, dict) or not isinstance(votes.get("sections"), dict):
        raise ValueError(f'"votes" is missing {t}: copy the "votes" block from `brief {t}` as printed, e.g. "votes": {{"{t}": {{...}}}}')
    vs = votes["sections"]
    if any(v not in LABELS for v in vs.values()):
        raise ValueError(f'"votes" for {t} is not as `brief` printed it (labels are bull, bear, mixed, none)')
    problems = []
    for i in DATA:
        s = by_id.get(i)
        want = TO_SIGNAL.get(vs.get(i, "none"), {"neutral", "n/a"})
        if s is not None and s.get("signal", "n/a") not in want:
            problems.append(f"section {i!r} says {s.get('signal', 'n/a')!r}, but brief voted {vs.get(i, 'none')!r}: "
                            f"use {' or '.join(sorted(want))}")
    if problems:
        raise ValueError("; ".join(problems))
    op = body.get("ai_opinion") if isinstance(body.get("ai_opinion"), dict) else None
    severe = votes.get("severe")
    if severe:
        flag = f"Severe red flag: {severe}."
        if str(severe)[:20].lower() not in str(body.get("summary") or "").lower():
            body["summary"] = f"{flag} {body.get('summary') or ''}".strip()
        if op is not None and op.get("confidence") != "low":
            op["confidence"] = "low"
            op.setdefault("risks", [])
            if isinstance(op["risks"], list):
                op["risks"].insert(0, flag)
    if op is not None:
        tally = dict(votes.get("tally") or {})
        for i in JUDGED:
            sig = (by_id.get(i) or {}).get("signal")
            if sig in ("bullish", "bearish"):
                k = "bull" if sig == "bullish" else "bear"
                tally[k] = tally.get(k, 0) + 1
        bull, bear = int(tally.get("bull", 0)), int(tally.get("bear", 0))
        d = direction(str(op.get("stance") or ""))
        against = (d == "bull" and bear > bull) or (d == "bear" and bull > bear) or (severe and d == "bull")
        if against and not str(op.get("disagrees") or "").strip():
            raise ValueError(f"ai_opinion.stance {op.get('stance')!r} goes against the votes (bull {bull}, bear {bear}"
                             f"{', severe red flag' if severe else ''}): say why in ai_opinion.disagrees, or change the stance")
    gaps = [g for g in votes.get("gaps") or [] if isinstance(g, str)]
    if gaps:
        have = " ".join(str(x) for x in body.get("data_gaps") or []).lower()
        missing = [g for g in gaps if g.split(":", 1)[0].lower() not in have]
        if missing:
            body["data_gaps"] = [*(body.get("data_gaps") or []), *missing]
    return body


def _check_each(body: dict, sections: list[dict], tickers: list[str]) -> dict:
    """A report on several stocks: each stock's data sections (`"ticker": T`, id `<area>-<t>`) carry T's own votes."""
    votes = body.get("votes") if isinstance(body.get("votes"), dict) else {}
    problems = []
    for t in tickers:
        own = {str(s.get("id") or "").lower().rsplit("-", 1)[0]: s for s in sections if str(s.get("ticker") or "").upper() == t}
        if not any(i in own for i in DATA):
            continue
        v = votes.get(t)
        if not isinstance(v, dict) or not isinstance(v.get("sections"), dict):
            raise ValueError(f'"votes" is missing {t}: copy the "votes" block from `brief {t}` as printed')
        for i in DATA:
            s = own.get(i)
            want = TO_SIGNAL.get(v["sections"].get(i, "none"), {"neutral", "n/a"})
            if s is not None and s.get("signal", "n/a") not in want:
                problems.append(f"{t} section {s.get('id')!r} says {s.get('signal', 'n/a')!r}, but brief voted "
                                f"{v['sections'].get(i, 'none')!r}: use {' or '.join(sorted(want))}")
    if problems:
        raise ValueError("; ".join(problems))
    return body
