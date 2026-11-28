"""`earnings`: the company's own results press release (8-K Item 2.02, Exhibit 99.1) read through the filing reader,
and its guidance next to the guidance in the release before it.

Primary source only: what the company filed with the SEC. Every guidance line is the release's exact sentence, with
the period and units it states. A direction (raised / lowered / unchanged) is given only when both releases guide the
same metric, on the same basis (GAAP or non-GAAP), for the same period, in the same units; anything else is shown
side by side and called what it is (a new period, new, no longer guided). Nothing is inferred.
"""
from __future__ import annotations

import re
from typing import Any, Optional

from . import filing

FORWARD = re.compile(r"\b(expect(s|ed|ing)?|anticipat\w*|project(s|ed)?|guidance|outlook|forecast\w*|is (now )?seen|"
                     r"guid(e|es|ing)|reaffirm\w*|rais(e|es|ed|ing) (its |our )?(full[- ]year |annual )?(outlook|guidance))\b", re.I)
BOILER = re.compile(r"forward-looking|undue reliance|risks and uncertainties|safe harbor|private securities litigation", re.I)
OUTLOOK_HEAD = re.compile(r"^(business |financial |fiscal \d{4} |full[- ]year |\w+ quarter )?(outlook|guidance)\b.{0,60}$", re.I)
STOP_HEAD = re.compile(r"^(about |forward-looking|cautionary|non-gaap|conference call|reconciliation|media contact|investor contact)", re.I)
_Q = r"(first|second|third|fourth|1st|2nd|3rd|4th)"
PERIOD = re.compile(rf"\b({_Q} quarter( of)?( (fiscal|calendar))?( year)? (19|20)\d\d|q[1-4] ?(fy|cy)? ?'?(19|20)?\d\d|"
                    r"(full[- ]year |the full year )?(fiscal|calendar) (year )?(19|20)\d\d|full[- ]year (19|20)\d\d|"
                    rf"fy ?'?(19|20)?\d\d|{_Q} quarter|(the )?full (fiscal )?year)\b", re.I)
METRICS = [("gross margin", r"gross margins?"), ("operating expenses", r"operating expenses|opex"),
           ("operating margin", r"operating margins?"), ("operating income", r"operating income|operating profit"),
           ("EPS", r"earnings per (diluted )?share|\bEPS\b|net income per (diluted )?share"),
           ("free cash flow", r"free cash flow"), ("capital expenditures", r"capital expenditures|\bcapex\b"),
           ("tax rate", r"tax rate"), ("other income", r"other income"), ("net income", r"net income"),
           ("revenue", r"revenues?|net sales|\bsales\b")]
VALUE = re.compile(r"(?P<neg>-|\()?(?P<cur>\$|€|£|¥)?\s?(?P<n>\d{1,3}(,\d{3})+(\.\d+)?|\d+(\.\d+)?)\s?"
                   r"(?P<u>billion|million|thousand|trillion|bn\b|[BMK]\b|%|percent|basis points|bps)?", re.I)
SCALE = {"billion": "billion", "bn": "billion", "b": "billion", "million": "million", "m": "million", "thousand": "thousand",
         "k": "thousand", "trillion": "trillion"}


def sentences(lines: list[str]) -> list[tuple[str, bool, Optional[str]]]:
    """(sentence, inside an Outlook section, the period its lead-in names). Stops at the boilerplate at the end."""
    out = []
    inside, lead = False, None
    for ln in lines:
        if STOP_HEAD.match(ln) and len(ln) < 90:
            inside = False
            if re.match(r"^(forward-looking|cautionary|about )", ln, re.I):
                continue
        if OUTLOOK_HEAD.match(ln) and len(ln) < 90:
            inside, lead = True, None
            continue
        for s in re.split(r"(?<=[.;!?])\s+(?=[A-Z••(])|\s*[••]\s*", ln):
            s = s.strip(" |")
            if len(s) < 12 or BOILER.search(s):
                continue
            if inside and s.rstrip().endswith(":"):
                m = PERIOD.search(s)
                lead = m.group(0) if m else lead
            out.append((s, inside, lead if inside else None))
    return out


def values(s: str) -> list[dict]:
    out = []
    for m in VALUE.finditer(s):
        n, u, cur = m.group("n"), (m.group("u") or "").lower(), m.group("cur")
        start = m.start("n")
        if not u and not cur:
            # a bare number: a year, a day, a count of weeks... not a guidance value
            continue
        unit = ("%" if u in ("%", "percent") else "bps" if u in ("basis points", "bps") else
                f"{'USD' if cur == '$' else cur} {SCALE[u]}".strip() if u in SCALE else ("USD" if cur == "$" else cur or u))
        if unit and unit.startswith("USD") and re.search(r"per (diluted )?share", s[start:start + 60], re.I):
            unit += " per share"
        out.append({"v": float(n.replace(",", "")) * (-1 if m.group("neg") and m.group("neg") == "-" else 1), "unit": unit,
                    "as_written": s[m.start():m.end()].strip()})
    return out


def metric(s: str) -> Optional[str]:
    for name, rx in METRICS:
        if re.search(rx, s, re.I):
            return name
    return None


def basis(s: str) -> str:
    g = re.search(r"non-gaap|adjusted", s, re.I), re.search(r"(?<!non-)\bgaap\b", s, re.I)
    return "GAAP and non-GAAP" if g[0] and g[1] else "non-GAAP" if g[0] else "GAAP" if g[1] else ""


def norm_period(p: Optional[str]) -> Optional[str]:
    if not p:
        return None
    s = p.lower().replace("1st", "first").replace("2nd", "second").replace("3rd", "third").replace("4th", "fourth")
    q = re.search(r"(first|second|third|fourth)|q([1-4])", s)
    y = re.search(r"((19|20)\d\d)|'?(\d\d)\b", s)
    year = (y.group(1) or ("20" + y.group(3))) if y else None
    qn = {"first": 1, "second": 2, "third": 3, "fourth": 4}.get(q.group(1)) if q and q.group(1) else int(q.group(2)) if q else None
    fiscal = "fiscal" in s or "fy" in s
    if qn:
        return f"Q{qn} {'FY' if fiscal else ''}{year or '?'}"
    if year:
        return f"{'FY' if fiscal or 'full' in s else 'CY' if 'calendar' in s else 'year '}{year}"
    return None


def guidance(lines: list[str]) -> list[dict]:
    out, seen = [], set()
    for s, inside, lead in sentences(lines):
        if not (inside or FORWARD.search(s)):
            continue
        m, vs = metric(s), values(s)
        if not m or not vs:
            continue
        own = PERIOD.search(s)
        period = own.group(0) if own else lead
        key = re.sub(r"\s+", " ", s)
        if key in seen:
            continue
        seen.add(key)
        g: dict[str, Any] = {"metric": m, "basis": basis(s) or None, "period": period, "period_key": norm_period(period),
                             "quote": key, "values": [{"v": x["v"], "unit": x["unit"]} for x in vs]}
        if not own and lead:
            g["period_from"] = "the Outlook lead-in"
        if not period:
            g["period"] = None
            g["flag"] = "the release does not state the period in this sentence"
        out.append(g)
    return out[:20]


def headline(lines: list[str]) -> list[str]:
    """The release's own sentences that report the quarter (not guidance): up to 4, as written."""
    out = []
    for s, inside, _ in sentences(lines):
        if inside or FORWARD.search(s) or not values(s) or metric(s) not in ("revenue", "EPS", "net income", "gross margin", "operating income"):
            continue
        out.append(re.sub(r"\s+", " ", s))
        if len(out) >= 4:
            break
    return out


def compare(now: list[dict], before: list[dict]) -> tuple[list[dict], list[dict]]:
    used: set[int] = set()
    rows = []
    for g in now:
        cand = [i for i, b in enumerate(before) if i not in used and b["metric"] == g["metric"] and (b["basis"] or "") == (g["basis"] or "")]
        same = [i for i in cand if g["period_key"] and before[i]["period_key"] == g["period_key"]]
        pick = (same or cand or [None])[0]
        row = {k: v for k, v in g.items() if k != "period_key"}
        if pick is None:
            row["change"] = "new (not guided in the prior release)"
            rows.append(row)
            continue
        used.add(pick)
        b = before[pick]
        row["prior"] = {"period": b["period"], "quote": b["quote"], "values": b["values"]}
        units_match = [x["unit"] for x in g["values"]] == [x["unit"] for x in b["values"]]
        if not same:
            row["change"] = "new period (the prior release guided " + (b["period"] or "an unstated period") + ")"
            if units_match and g["values"] and b["values"][0]["v"]:
                a0, b0, u = g["values"][0]["v"], b["values"][0]["v"], g["values"][0]["unit"]
                if u in ("%", "bps"):           # a margin's change is in points, not a percent of a percent
                    row["vs_prior_guide_pts"] = round(a0 - b0, 2)
                else:
                    row["vs_prior_guide_pct"] = round((a0 / b0 - 1) * 100, 1)
        elif not units_match:
            row["change"] = "not comparable (different units)"
        else:
            a, c = [x["v"] for x in g["values"]], [x["v"] for x in b["values"]]
            row["change"] = ("unchanged" if a == c else "raised" if all(x >= y for x, y in zip(a, c)) else
                             "lowered" if all(x <= y for x, y in zip(a, c)) else "changed (see quotes)")
        rows.append(row)
    dropped = [{"metric": b["metric"], "basis": b["basis"], "period": b["period"], "quote": b["quote"]}
               for i, b in enumerate(before) if i not in used]
    return rows, dropped


def digest(ticker: str, settings: Optional[dict] = None) -> dict:
    ua = filing._ua(settings)
    cik, name, fs = filing.filings(ticker, ua, "8-K", "2.02", 2)
    if not fs:
        raise KeyError(f"no results 8-K (Item 2.02) among {ticker}'s recent SEC filings")
    gaps: list[str] = []
    rel: list[dict] = []
    for f in fs:
        pr, why = filing.press_release(f, ua)
        cite = {"filed": f["filed"], "accepted": f["accepted"], "accession": f["accession"], "filing": f["index"]}
        if pr:
            cite["press_release"] = pr["url"]
        else:
            gaps.append(f"8-K {f['filed']}: {why}")
        rel.append({"cite": cite, "lines": pr["lines"] if pr else None})
    out: dict[str, Any] = {"ticker": ticker, "company": name, "source": "SEC 8-K Item 2.02 press releases (the company's own filing)",
                           "current": rel[0]["cite"]}
    cur = guidance(rel[0]["lines"]) if rel[0]["lines"] else []
    if rel[0]["lines"]:
        out["headline"] = headline(rel[0]["lines"])
        if not cur:
            gaps.append(f"no guidance sentence found in the {fs[0]['filed']} release (the company may give guidance only on the call)")
    prior = []
    if len(rel) > 1:
        out["prior"] = rel[1]["cite"]
        prior = guidance(rel[1]["lines"]) if rel[1]["lines"] else []
    else:
        gaps.append("no earlier results 8-K among the recent filings: no comparison")
    out["guidance"], dropped = compare(cur, prior)
    if dropped:
        out["no_longer_guided"] = dropped
    out["rules"] = ("Quote guidance exactly as written, with its period and units. 'raised/lowered' only where `change` says so; "
                    "'new period' compares guides for different periods. Call remarks not in the release are not covered here.")
    if gaps:
        out["data_gaps"] = gaps
    return out
