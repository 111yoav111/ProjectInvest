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
A map session (chat mode "map") can add facts the user asked for: points with "source": "chat" and "fact_checked": false,
always with a URL and a date, appended to an existing section (add_chat_points); only those can be removed again.
"""
from __future__ import annotations

import datetime as dt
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


def _text_list(d: dict, key: str, where: str = "") -> None:
    """d[key] as a list of texts: one text becomes a list of one, anything else is refused (the app shows it line by line)."""
    v = d.get(key)
    if isinstance(v, str):
        v = d[key] = [v] if v.strip() else []
    if v is not None and not (isinstance(v, list) and all(isinstance(x, str) for x in v)):
        raise ValueError(f'{where}{key} is a list of short texts, e.g. ["..."]')


def validate_body(body: dict) -> dict:
    if not isinstance(body, dict):
        raise ValueError("report body must be an object")
    if not isinstance(body.get("summary", ""), str):
        raise ValueError("summary must be a string")
    if not isinstance(body.get("sections") or [], list):
        raise ValueError("sections is a list of objects")
    _text_list(body, "data_gaps")
    op = body.get("ai_opinion")
    if op is not None:
        if not isinstance(op, dict):
            raise ValueError('ai_opinion is an object: {"stance": "...", "confidence": "...", "text": "...", "risks": ["..."]}')
        _text_list(op, "risks", "ai_opinion.")
    for s in body.get("sections", []) or []:
        if not isinstance(s, dict) or "title" not in s:
            raise ValueError("each section needs a title")
        sig = s.get("signal", "n/a")
        if sig not in SIGNALS:
            raise ValueError(f"signal must be one of {sorted(SIGNALS)}, got {sig!r}")
        if not _weight_ok(s.get("weight")):
            raise ValueError(f"section weight must be 1, 2 or 3, got {s.get('weight')!r}")
        if isinstance(s.get("points"), str):
            s["points"] = [s["points"]]
        if not isinstance(s.get("points") or [], list):
            raise ValueError("a section's points are a list")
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
        if not isinstance(s.get("sources") or [], list) or not all(x is None or isinstance(x, dict) for x in s.get("sources") or []):
            raise ValueError('a section\'s sources are a list of {"title": "...", "url": "https://..."}')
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


MAX_CHAT_POINTS = 40
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _http_url(u) -> bool:
    from urllib.parse import urlparse
    if not isinstance(u, str) or len(u) > 500 or any(c.isspace() for c in u):
        return False
    p = urlparse(u)
    return p.scheme in ("http", "https") and bool(p.netloc)


def chat_point(p: dict) -> dict:
    """A fact a map chat adds, checked strictly: text, a short label, signal, weight 1-3, an http(s) URL and the
    source's date (YYYY-MM-DD, not in the future). Kept apart as "added in chat, not fact-checked"."""
    if not isinstance(p, dict):
        raise ValueError("a point is an object")
    text = p.get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > 280:
        raise ValueError("a chat point needs its text (280 characters at most)")
    label = p.get("label") or ""
    if not isinstance(label, str) or len(label) > 32:
        raise ValueError("a point's label is a short string for the map (32 characters at most)")
    if p.get("signal") not in POINT_SIGNALS:
        raise ValueError(f"point signal must be one of {sorted(POINT_SIGNALS)}")
    w = p.get("weight", 1)
    if not _weight_ok(w) or w is None:
        raise ValueError("point weight must be 1, 2 or 3")
    if not _http_url(p.get("url")):
        raise ValueError("a chat point needs its source: an http(s) url")
    d = p.get("date")
    try:
        day = dt.date.fromisoformat(d) if isinstance(d, str) and _DATE.match(d) else None
    except ValueError:
        day = None
    if day is None or day.year < 1900 or day > dt.date.today() + dt.timedelta(days=1):
        raise ValueError("a chat point needs its source's date (YYYY-MM-DD, not in the future)")
    out = {"text": " ".join(text.split()), "signal": p["signal"], "weight": w, "url": p["url"], "date": d,
           "source": "chat", "fact_checked": False}
    if label.strip():
        out["label"] = " ".join(label.split())
    return out


def _chat_link(k: dict, ids: set) -> dict:
    if not isinstance(k, dict) or k.get("from") not in ids or k.get("to") not in ids or k.get("from") == k.get("to"):
        raise ValueError("a link joins two different ids that are on the map")
    why = k.get("why", "")
    if not isinstance(why, str) or len(why) > 140:
        raise ValueError("a link's why is a short string (140 characters at most)")
    return {"from": k["from"], "to": k["to"], "why": " ".join(why.split()), "source": "chat"}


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
        # the summary only: a body (up to 512 KB) is not parsed for a list
        sql = "SELECT id, created_at, title, kind, tickers, source, json_extract(body, '$.summary') AS summary FROM reports"
        args: tuple = ()
        if ticker:
            sql += " WHERE ',' || tickers || ',' LIKE ?"
            args = (f"%,{ticker.upper()},%",)
        rows = self.db.all(sql + " ORDER BY id DESC LIMIT ?", args + (int(limit),))
        for r in rows:
            r["summary"] = r["summary"] if isinstance(r["summary"], str) else ""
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

    def add_chat_points(self, rid: int, section: str, points: list, links: Optional[list] = None) -> dict:
        with self.db.atomic():                       # read, change, write back: one at a time
            return self._add_chat_points(rid, section, points, links)

    def _add_chat_points(self, rid: int, section: str, points: list, links: Optional[list] = None) -> dict:
        """Adds facts from a map chat to one section (it must exist), then any links between ids on the map.
        All or nothing. Returns {"ids": the new point ids, "body": the updated body}."""
        r = self.get(rid)
        if not r:
            raise LookupError("report not found")
        body = r["body"]
        secs = body.get("sections") or []
        sids = section_ids(secs)
        if section not in sids:
            raise ValueError(f"no section {section!r} in this report")
        new = [chat_point(p) for p in points or []]
        if not new and not links:
            raise ValueError("nothing to add")
        had = sum(1 for s in secs for p in (s.get("points") or []) if isinstance(p, dict) and p.get("source") == "chat")
        if had + len(new) > MAX_CHAT_POINTS:
            raise ValueError(f"at most {MAX_CHAT_POINTS} facts can be added in chat to one report")
        before = point_ids(body)
        sec = secs[sids.index(section)]
        sec["points"] = [*(sec.get("points") or []), *new]
        after = point_ids(body)
        ids = [i for i in after if i not in set(before)]
        if links:
            have = set(after)
            body["links"] = [*(body.get("links") or []), *[_chat_link(k, have) for k in links]]
        validate_body(body)
        self.set_body(rid, body)
        return {"ids": ids, "body": body}

    def remove_chat_point(self, rid: int, node_id: str) -> dict:
        with self.db.atomic():                       # read, change, write back: one at a time
            return self._remove_chat_point(rid, node_id)

    def _remove_chat_point(self, rid: int, node_id: str) -> dict:
        """Removes a fact a map chat added (never one the advisor's report had), and the links to it. Later chat facts
        of that section move up one number; links follow them."""
        r = self.get(rid)
        if not r:
            raise LookupError("report not found")
        body = r["body"]
        secs = body.get("sections") or []
        before = point_ids(body)
        if node_id not in before or "." not in node_id:
            raise LookupError("no such fact in this report")
        sid = node_id.rsplit(".", 1)[0]
        sids = section_ids(secs)
        if sid not in sids:
            raise LookupError("no such fact in this report")
        sec = secs[sids.index(sid)]
        k = [i for i in before if i.startswith(sid + ".")].index(node_id)      # its place among the kept points
        pts = sec.get("points") or []
        p = pts[k] if k < len(pts) else None
        if not (isinstance(p, dict) and p.get("source") == "chat"):
            raise PermissionError("only facts added in chat can be removed")
        del pts[k]
        rest = [i for i in before if i != node_id]
        moved = dict(zip(rest, point_ids(body)))
        links = []
        for l in body.get("links") or []:
            if not isinstance(l, dict) or node_id in (l.get("from"), l.get("to")):
                continue
            links.append({**l, "from": moved.get(l["from"], l["from"]), "to": moved.get(l["to"], l["to"])})
        if "links" in body:
            body["links"] = links
        self.set_body(rid, body)
        return {"body": body}

    def _chat_point_at(self, body: dict, node_id: str) -> dict:
        """The chat-added point with this id (LookupError when there is none; PermissionError for the report's own)."""
        secs = body.get("sections") or []
        ids = point_ids(body)
        if node_id not in ids or "." not in node_id:
            raise LookupError("no such fact in this report")
        sid = node_id.rsplit(".", 1)[0]
        sids = section_ids(secs)
        if sid not in sids:
            raise LookupError("no such fact in this report")
        k = [i for i in ids if i.startswith(sid + ".")].index(node_id)
        pts = secs[sids.index(sid)].get("points") or []
        p = pts[k] if k < len(pts) else None
        if not (isinstance(p, dict) and p.get("source") == "chat"):
            raise PermissionError("only facts added in chat can be kept for the next scan")
        return p

    def keep_chat_point(self, rid: int, node_id: str, keep: bool) -> dict:
        with self.db.atomic():                       # read, change, write back: one at a time
            return self._keep_chat_point(rid, node_id, keep)

    def _keep_chat_point(self, rid: int, node_id: str, keep: bool) -> dict:
        """Marks a fact a map chat added as kept (or not): the next scan of that stock checks it against its source and,
        when the source confirms it, writes it as a normal point (`kept_facts`, `brief`'s "keep")."""
        r = self.get(rid)
        if not r:
            raise LookupError("report not found")
        body = r["body"]
        p = self._chat_point_at(body, node_id)
        if keep:
            p["keep"] = True
        else:
            p.pop("keep", None)
        self.set_body(rid, body)
        return {"body": body}

    def kept_facts(self, ticker: str, limit: int = 10) -> list[dict]:
        """Facts the user kept from map chats about this stock, for its next scan to check: from its newest single-stock
        scan or analysis (a later scan has already checked the earlier ones) and from the newest portfolio map (the
        stock's own area). Each: {"a": area id or "", "t": text, "u": url, "d": date}."""
        t = ticker.upper()
        scans = [r for r in self.list(50, t) if r["kind"] in ("scan", "analysis") and [x.upper() for x in r["tickers"]] == [t]]
        newest = scans[0] if scans else None
        maps = [r for r in self.list(5, "PORTFOLIO") if r["kind"] == "portfolio-map" and (not newest or r["id"] > newest["id"])]
        area = re.sub(r"[^\w-]", "_", t)[:40]
        out: list[dict] = []
        for r, want in ([(newest, None)] if newest else []) + [(m, {area, f"t{area}"[:41]}) for m in maps[:1]]:
            body = (self.get(r["id"]) or {}).get("body") or {}
            for sid, s in zip(section_ids(body.get("sections") or []), body.get("sections") or []):
                if want is not None and sid not in want:
                    continue
                for p in s.get("points") or []:
                    if isinstance(p, dict) and p.get("source") == "chat" and p.get("keep"):
                        out.append({"a": sid if want is None else "", "t": p["text"], "u": p.get("url"), "d": p.get("date")})
        return out[:limit]

    def verify_pending(self, ids: Optional[list[int]], evidence) -> None:
        """Runs the fact check on reports saved in an app chat (facts "pending"): against that chat's tool output, or
        with no evidence (only URL + date points keep their figures) when the chat's memory is gone."""
        from .tools.fresh import fact_check
        q = "SELECT id, body FROM reports" + (f" WHERE id IN ({','.join('?' * len(ids))})" if ids else " WHERE body LIKE '%pending%'")
        for r in self.db.all(q, tuple(ids or ())):
            body = json.loads(r["body"])
            chk = body.get("checked") if isinstance(body.get("checked"), dict) else None
            if chk and (chk.get("facts") or {}).get("status") == "pending":
                with self.db.atomic():          # read, check, write back in one go (local work, no network): a chat point
                    row = self.db.one("SELECT body FROM reports WHERE id=?", (r["id"],))   # added meanwhile is kept
                    now = json.loads(row["body"]) if row else None
                    c = now.get("checked") if now and isinstance(now.get("checked"), dict) else None
                    if c and (c.get("facts") or {}).get("status") == "pending":
                        c["facts"] = fact_check(now, evidence)
                        self.set_body(r["id"], now)

    def delete(self, rid: int) -> None:
        with self.db.tx() as c:
            c.execute("DELETE FROM reports WHERE id=?", (rid,))
