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
"""
from __future__ import annotations

import json
from typing import Optional

from .db import DB

SIGNALS = {"bullish", "bearish", "neutral", "mixed", "n/a"}
MAX_BODY_BYTES = 512_000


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
        for src in s.get("sources", []) or []:
            url = (src or {}).get("url", "")
            if url and not str(url).startswith(("http://", "https://")):
                raise ValueError(f"source url must be http(s): {url!r}")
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
