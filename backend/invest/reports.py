"""Advisor reports: what the Claude Code agent saves so the web app can show it.

A report body is a JSON document (see docs/report-format.md):
  {
    "summary": "2-4 short lines",
    "tickers": ["NVDA"],
    "sections": [{"id": "insiders", "title": "...", "signal": "bullish|bearish|neutral|mixed|n/a",
                  "points": ["fact ..."], "sources": [{"title": "...", "url": "..."}],
                  "chart": {...optional...}}],
    "ai_opinion": {...optional, shown only when the user clicks the button...}
  }
Optional, for the map view: a point may be {"text", "label": "short", "signal": "bull|bear|neutral", "weight": 1-3}; a section may have
"weight": 1-3; top level "links": [{"from": id, "to": id, "why": "short"}] between sections or points. Ids are derived,
never written by the AI: a section's "id" (else "sec<n>"), a point "<section id>.<n>" (n from 1, in order; see point_ids).
"""
from __future__ import annotations

import json
import re
from typing import Optional

from .db import DB

SIGNALS = {"bullish", "bearish", "neutral", "mixed", "n/a"}
POINT_SIGNALS = {"bull", "bear", "neutral"}
MAX_BODY_BYTES = 512_000
MAX_LINKS = 40
_ID_OK = re.compile(r"^[A-Za-z][\w-]{0,40}$")


def section_ids(sections: list) -> list[str]:
    """Each section's map id: its own "id" when it is a plain unique word, else "sec<n>" (web/src/components/reportGraph.ts
    uses the same rule)."""
    out: list[str] = []
    for i, s in enumerate(sections):
        sid = s.get("id") if isinstance(s, dict) else None
        out.append(sid if isinstance(sid, str) and _ID_OK.match(sid) and sid not in out else f"sec{i + 1}")
    return out


def point_ids(body: dict) -> list[str]:
    """Every id a link may name: the sections, then each kept point "<section id>.<n>". n is the point's place as the
    advisor wrote it: a point the fact check removed keeps its number (listed in "fact_ids"), so later ids never shift."""
    secs = [s for s in body.get("sections") or []]
    gone = {str((r or {}).get("id")) for r in ((body.get("fact_ids") or {}).get("removed") or []) if isinstance(r, dict)}
    ids: list[str] = []
    for sid, s in zip(section_ids(secs), secs):
        ids.append(sid)
        n = 0
        for _ in (s.get("points") or []) if isinstance(s, dict) else []:
            n += 1
            while f"{sid}.{n}" in gone:
                n += 1
            ids.append(f"{sid}.{n}")
    return ids


def _weight_ok(w) -> bool:
    return w is None or (isinstance(w, int) and not isinstance(w, bool) and 1 <= w <= 3)


def validate_body(body: dict) -> dict:
    if not isinstance(body, dict):
        raise ValueError("report body must be an object")
    if not isinstance(body.get("summary", ""), str):
        raise ValueError("summary must be a string")
    for s in body.get("sections", []) or []:
        if not isinstance(s, dict) or "title" not in s:
            raise ValueError("each section needs a title")
        sig = s.get("signal", "n/a")
        if sig not in SIGNALS:
            raise ValueError(f"signal must be one of {sorted(SIGNALS)}, got {sig!r}")
        if not _weight_ok(s.get("weight")):
            raise ValueError(f"section weight must be 1, 2 or 3, got {s.get('weight')!r}")
        for p in s.get("points", []) or []:
            if isinstance(p, dict):
                if p.get("signal") is not None and p.get("signal") not in POINT_SIGNALS:
                    raise ValueError(f"point signal must be one of {sorted(POINT_SIGNALS)}, got {p.get('signal')!r}")
                if not _weight_ok(p.get("weight")):
                    raise ValueError(f"point weight must be 1, 2 or 3, got {p.get('weight')!r}")
                if p.get("label") is not None and (not isinstance(p["label"], str) or len(p["label"]) > 32):
                    raise ValueError("a point's label is a short string for the map (32 characters at most)")
            elif not isinstance(p, str):
                raise ValueError("a point is a string or an object with text")
        for src in s.get("sources", []) or []:
            url = (src or {}).get("url", "")
            if url and not str(url).startswith(("http://", "https://")):
                raise ValueError(f"source url must be http(s): {url!r}")
    links = body.get("links")
    if links is not None:
        if not isinstance(links, list) or len(links) > MAX_LINKS:
            raise ValueError(f"links must be a list of at most {MAX_LINKS}")
        for k in links:
            if not isinstance(k, dict) or not all(isinstance(k.get(f), str) and k.get(f) for f in ("from", "to")):
                raise ValueError('each link needs "from" and "to" ids, e.g. {"from": "financials.1", "to": "competitors.2", "why": "..."}')
            if not isinstance(k.get("why", ""), str) or len(k.get("why", "")) > 140:
                raise ValueError("a link's why is a short string (140 characters at most)")
    if len(json.dumps(body)) > MAX_BODY_BYTES:
        raise ValueError("report too large")
    return body


class Reports:
    def __init__(self, db: DB):
        self.db = db

    def add(self, title: str, body: dict, kind: str = "analysis", tickers: Optional[list[str]] = None,
            source: str = "terminal") -> int:
        validate_body(body)
        tickers = [t.upper() for t in (tickers or body.get("tickers") or [])]
        with self.db.tx() as c:
            cur = c.execute("INSERT INTO reports(title, kind, tickers, source, body) VALUES(?,?,?,?,?)",
                            (title[:200], kind, ",".join(tickers), source, json.dumps(body)))
            return int(cur.lastrowid)

    def list(self, limit: int = 50, ticker: Optional[str] = None) -> list[dict]:
        sql = "SELECT id, created_at, title, kind, tickers, source, body FROM reports"
        args: tuple = ()
        if ticker:
            sql += " WHERE ',' || tickers || ',' LIKE ?"
            args = (f"%,{ticker.upper()},%",)
        rows = self.db.all(sql + " ORDER BY id DESC LIMIT ?", args + (int(limit),))
        for r in rows:
            body = json.loads(r.pop("body"))
            r["summary"] = body.get("summary", "")
            r["tickers"] = [t for t in (r["tickers"] or "").split(",") if t]
        return rows

    def get(self, rid: int) -> Optional[dict]:
        r = self.db.one("SELECT * FROM reports WHERE id=?", (rid,))
        if r:
            r["body"] = json.loads(r["body"])
            r["tickers"] = [t for t in (r["tickers"] or "").split(",") if t]
        return r

    def set_body(self, rid: int, body: dict) -> None:
        with self.db.tx() as c:
            c.execute("UPDATE reports SET body=? WHERE id=?", (json.dumps(body), rid))

    def verify_pending(self, ids: Optional[list[int]], evidence) -> None:
        """Runs the fact check on reports saved in an app chat (facts "pending"): against that chat's tool output, or
        with no evidence (only URL + date points keep their figures) when the chat's memory is gone."""
        from .tools.fresh import fact_check
        q = "SELECT id, body FROM reports" + (f" WHERE id IN ({','.join('?' * len(ids))})" if ids else " WHERE body LIKE '%pending%'")
        for r in self.db.all(q, tuple(ids or ())):
            body = json.loads(r["body"])
            chk = body.get("checked") if isinstance(body.get("checked"), dict) else None
            if chk and (chk.get("facts") or {}).get("status") == "pending":
                chk["facts"] = fact_check(body, evidence)
                self.set_body(r["id"], body)

    def delete(self, rid: int) -> None:
        with self.db.tx() as c:
            c.execute("DELETE FROM reports WHERE id=?", (rid,))
