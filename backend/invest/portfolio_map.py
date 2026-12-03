"""The Portfolio Constellation: the whole portfolio as one map report (PC only).

Each holding is an area, sized by its share of the portfolio and coloured by its latest advisor scan (a scan more
than MAX_AGE_DAYS old, or none, leaves it grey). Under it: that scan's strongest facts, copied with their own
signal, source and date. Lines join holdings whose daily moves over the last year were correlated at TOGETHER or more
(the same rule as the phone's and the web's risk card, local/risk.ts). Nothing here is new research: it is a view of
reports and prices the app already has, so it costs no AI tokens. A map chat can add facts and links to it like to
any report.
"""
from __future__ import annotations

import datetime as dt
import math
import re
from typing import Optional

KIND = "portfolio-map"
TICKER = "PORTFOLIO"
MAX_AGE_DAYS = 120
FACTS_PER_HOLDING = 3
TOGETHER = 0.7
MIN_DAYS = 60
MAX_PAIRS = 12

_BEAR = re.compile(r"\b(sell|trim|reduce|avoid|exit|short)\b", re.I)
_HOLD = re.compile(r"\b(hold|wait|neutral|watch)\b", re.I)
_BULL = re.compile(r"\b(buy|accumulate|add|bullish)\b", re.I)


def area_id(ticker: str) -> str:
    """A ticker as a map id (a letter first, then letters, digits, _ and -): "ESLT.TA" -> "ESLT_TA"."""
    s = re.sub(r"[^\w-]", "_", ticker)[:40]
    return s if s[:1].isalpha() else f"t{s}"[:41]


def stance_signal(body: dict) -> str:
    """A report's verdict as a section signal: its stance's words first (sell/trim > hold > buy/add), else the balance
    of its sections' signals by weight."""
    st = str((body.get("ai_opinion") or {}).get("stance") or "")
    if _BEAR.search(st):
        return "bearish"
    if _HOLD.search(st):
        return "neutral"
    if _BULL.search(st):
        return "bullish"
    bull = sum(int(s.get("weight") or 2) for s in body.get("sections") or [] if s.get("signal") == "bullish")
    bear = sum(int(s.get("weight") or 2) for s in body.get("sections") or [] if s.get("signal") == "bearish")
    if not bull and not bear:
        return "n/a"
    return "bullish" if bull > 1.25 * bear else "bearish" if bear > 1.25 * bull else "neutral"


def top_facts(body: dict, n: int = FACTS_PER_HOLDING) -> list[dict]:
    """The report's strongest facts: bull or bear ones first, then by weight; each keeps its text, label, signal,
    weight, source and date (removed or chat-added points are left out)."""
    sig = {"bullish": "bull", "bearish": "bear"}
    out = []
    for si, s in enumerate(body.get("sections") or []):
        for p in s.get("points") or []:
            if isinstance(p, str):
                p = {"text": p}
            if not isinstance(p, dict) or not str(p.get("text") or "").strip() or p.get("source") == "chat":
                continue
            ps = p.get("signal") or sig.get(s.get("signal"), "neutral")
            out.append((ps == "neutral", -(p.get("weight") or 1), si, {
                k: v for k, v in {"text": p["text"], "label": p.get("label"), "signal": ps, "weight": p.get("weight") or 1,
                                  "url": p.get("url"), "date": p.get("date")}.items() if v is not None}))
    out.sort(key=lambda x: x[:3])
    return [x[3] for x in out[:n]]


def correlation(x: list[float], y: list[float]) -> Optional[float]:
    n = min(len(x), len(y))
    if n < 3:
        return None
    mx, my = sum(x[:n]) / n, sum(y[:n]) / n
    sxy = sum((a - mx) * (b - my) for a, b in zip(x[:n], y[:n]))
    sxx = sum((a - mx) ** 2 for a in x[:n])
    syy = sum((b - my) ** 2 for b in y[:n])
    return sxy / math.sqrt(sxx * syy) if sxx > 0 and syy > 0 else None


def move_pairs(history: Optional[dict], held: set[str]) -> list[tuple[str, str, float]]:
    """Pairs of held tickers whose daily money moves (the history's per-holding parts, today's shares) are correlated
    at TOGETHER or more over at least MIN_DAYS days, strongest first."""
    parts = (history or {}).get("parts") or {}
    tickers, gain = parts.get("tickers") or [], parts.get("gain") or []
    diffs = [[b - a for a, b in zip(g, g[1:])] for g in gain]
    if not diffs or len(diffs[0]) < MIN_DAYS:
        return []
    out = []
    for i in range(len(tickers)):
        for j in range(i + 1, len(tickers)):
            if tickers[i] in held and tickers[j] in held:
                c = correlation(diffs[i], diffs[j])
                if c is not None and c >= TOGETHER:
                    out.append((tickers[i], tickers[j], c))
    return sorted(out, key=lambda p: -p[2])[:MAX_PAIRS]


def build(snapshot: dict, latest: dict[str, dict], history: Optional[dict], today: dt.date) -> dict:
    """The map report's body. `latest`: ticker -> its newest scan or analysis report ({"id", "created_at", "body"}).
    Copied points carry "from_report" (that report's id): the map says where they come from."""
    holdings = sorted([h for h in snapshot.get("holdings") or [] if (h.get("value") or 0) > 0], key=lambda h: -h["value"])
    total = snapshot.get("total_value") or sum(h["value"] for h in holdings) or 1
    sections, lean, scanned = [], {"bullish": 0.0, "bearish": 0.0}, 0
    for h in holdings:
        w = h["value"] / total
        rep = latest.get(h["ticker"])
        day = None
        if rep:
            try:
                day = dt.date.fromisoformat(str(rep.get("created_at", ""))[:10])
            except ValueError:
                day = None
        fresh = rep is not None and day is not None and (today - day).days <= MAX_AGE_DAYS
        sig = stance_signal(rep["body"]) if fresh else "n/a"
        sec = {"id": area_id(h["ticker"]), "title": f"{h['ticker']} {round(w * 100)}%", "signal": sig,
               "weight": 3 if w >= 0.2 else 2 if w >= 0.08 else 1, "points": []}
        if fresh:
            scanned += 1
            if sig in lean:
                lean[sig] += w
            stance = str((rep["body"].get("ai_opinion") or {}).get("stance") or "").strip()
            if stance:
                sec["points"].append({"text": f"Advisor's verdict on {day.isoformat()}: {stance}", "label": stance[:32],
                                      "signal": {"bullish": "bull", "bearish": "bear"}.get(sig, "neutral"), "weight": 2,
                                      "date": day.isoformat(), "from_report": rep.get("id")})
            sec["points"] += [{**f, "from_report": rep.get("id")} for f in top_facts(rep["body"])]
        else:
            sec["points"].append({"text": "No advisor scan in the last 4 months: ask for one to colour this holding.",
                                  "label": "Not scanned recently", "signal": "neutral", "weight": 1, "note": True})
        sections.append(sec)
    ids = {h["ticker"]: area_id(h["ticker"]) for h in holdings}
    links = [{"from": ids[a], "to": ids[b], "why": f"Move together: daily moves {c:.2f} correlated over the last year"}
             for a, b, c in move_pairs(history, set(ids))]
    pb, pr = round(lean["bullish"] * 100), round(lean["bearish"] * 100)
    body = {
        "summary": f"Your {len(holdings)} holdings by size, each coloured by its latest advisor scan ({scanned} scanned in "
                   f"the last 4 months). Lines join holdings that move together. Ask the map chat what they share.",
        "tickers": [TICKER],
        "sections": sections,
        "links": links[:40],
        "ai_opinion": {"stance": f"Bull {pb}% · Bear {pr}%",
                       "text": f"Shares of the portfolio's value in holdings whose latest scan leans bullish ({pb}%) or "
                               f"bearish ({pr}%); the rest is neutral or not scanned recently. A view of saved scans, not a new opinion."},
    }
    return body


def carry_chat(old: dict, new: dict) -> None:
    """Facts and links a map chat added to the previous portfolio map stay on the new one when their holding is still
    there (a holding sold since takes its chat facts with it)."""
    from .reports import point_ids, section_ids
    olds = old.get("sections") or []
    news = new.get("sections") or []
    nids = section_ids(news)
    for sid, s in zip(section_ids(olds), olds):
        chat = [p for p in s.get("points") or [] if isinstance(p, dict) and p.get("source") == "chat"]
        if chat and sid in nids:
            news[nids.index(sid)]["points"] += chat
    have = set(point_ids(new)) | set(nids)
    kept = [k for k in old.get("links") or [] if isinstance(k, dict) and k.get("source") == "chat"
            and k.get("from") in have and k.get("to") in have]
    new["links"] = (new.get("links") or []) + kept


def refresh(pf, reports, today: Optional[dt.date] = None) -> int:
    """Builds the portfolio map from the current holdings, their newest single-stock scans and one year of history,
    saves it as a report (replacing the previous portfolio map, chat additions carried over) and returns its id."""
    from .reports import MAX_LINKS
    today = today or dt.date.today()
    snap = pf.snapshot()
    latest: dict[str, dict] = {}
    for h in snap.get("holdings") or []:
        for r in reports.list(25, h["ticker"]):
            if r["kind"] in ("scan", "analysis") and [t.upper() for t in r["tickers"]] == [h["ticker"].upper()]:
                full = reports.get(r["id"])
                if full:
                    latest[h["ticker"]] = {"id": r["id"], "created_at": r["created_at"], "body": full["body"]}
                break
    try:
        hist = pf.history((today - dt.timedelta(days=365)).isoformat(), "current")
    except Exception:                       # no prices right now: the map still shows the holdings and their scans
        hist = None
    body = build(snap, latest, hist, today)
    old = [r for r in reports.list(1000, TICKER) if r["kind"] == KIND]
    if old:
        prev = reports.get(old[0]["id"])
        if prev:
            carry_chat(prev["body"], body)
    body["links"] = body["links"][:MAX_LINKS]
    rid = reports.add("Portfolio map", body, KIND, [TICKER], "app")
    for r in old:
        reports.delete(r["id"])
    return rid
