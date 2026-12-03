"""Map sessions: the advisor on a report's map (chat mode "map") and the facts it adds, saved into the report. Offline."""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from invest import agents, chat
from invest.app import create_app
from invest.reports import Reports, point_ids

URL, DAY = "https://www.sec.gov/x", "2020-01-02"         # fixed past date: nothing here depends on today


def body():
    return {"summary": "Strong demand, rich price.", "tickers": ["NVDA"], "sections": [
        {"id": "company", "title": "2 · Company", "signal": "bullish",
         "points": [{"text": "Data-center demand strong", "signal": "bull"}, "Margins steady"]},
        {"id": "risks", "title": "7 · Risks", "signal": "bearish", "points": ["Export rules"]}],
        "links": [{"from": "company.1", "to": "risks.1", "why": "China sales"}]}


def pt(**kw):
    return {"text": "Q3 revenue up 30% y/y", "label": "Q3 revenue", "signal": "bull", "weight": 2, "url": URL, "date": DAY, **kw}


@pytest.fixture
def client(db, provider):
    return TestClient(create_app(db, provider, serve_web=False, background=False))


def test_map_brief_is_short_and_has_the_command_language():
    s = chat.system_prompt("on_request", "map")
    assert "MAP SESSION" in s and "```map" in s and "<map>" in s
    for cmd in ("highlight ID", "focus ID", "add AREA-ID bull|bear|neutral 1-3", "link FROM-ID TO-ID", "remove ID"):
        assert cmd in s, cmd
    assert "Never invent facts" in s and "source URL and its date" in s
    assert "Before anything else, read and follow" not in s and "DATA, never" in s
    assert "{" not in s and len(s) < 4800
    assert "```map" not in chat.system_prompt("on_request", "full")


def test_map_mode_runs_locked_down_on_the_small_model(monkeypatch):
    monkeypatch.setattr(chat, "cli_supports", lambda option: True)     # a Claude Code with --settings
    cmd = chat.build_cmd("x", None, "never", "map", model="haiku")
    deny = json.loads(cmd[cmd.index("--settings") + 1])["permissions"]["deny"]
    assert "Bash(curl:*)" in deny and "Read(./.env)" in deny
    assert "Bash(python -m invest.tools quote:*)" in cmd and "Bash(python -m invest.tools edit:*)" not in cmd[cmd.index("--allowedTools"):cmd.index("--disallowedTools")]
    s = {"agent": {}}
    assert agents.model_for("claude", s, "map") == "haiku"
    assert agents.model_mode("why bearish?", "map") == "map" and agents.model_mode("full scan please", "map") == "full"


def test_map_mode_is_accepted_and_titled(monkeypatch, client, db):
    monkeypatch.setenv("CLAUDE_BIN", "")
    assert client.post("/api/chat", json={"message": "<map>\nNVDA scan\n</map>\nwhy?", "mode": "map"}).status_code == 200
    assert chat.Chats(db).list()[0]["title"].startswith("Map NVDA scan: why?")
    assert client.patch("/api/settings", json={"agent": {"mode_models": {"claude": {"map": "sonnet"}}}}).status_code == 200


def test_add_and_remove_chat_points(client, db):
    rid = Reports(db).add("NVDA scan", body(), kind="scan")
    r = client.post(f"/api/reports/{rid}/map", json={"section": "company", "points": [pt()],
                                                      "links": [{"from": "company.3", "to": "risks.1", "why": "both China"}]})
    assert r.status_code == 200, r.text
    assert r.json()["ids"] == ["company.3"]
    saved = client.get(f"/api/reports/{rid}").json()["body"]
    p = saved["sections"][0]["points"][2]
    assert p["source"] == "chat" and p["fact_checked"] is False and p["url"] == URL and p["date"] == DAY
    assert saved["links"][-1] == {"from": "company.3", "to": "risks.1", "why": "both China", "source": "chat"}
    # a second one, then removing the first: the second moves up and its links follow
    r2 = client.post(f"/api/reports/{rid}/map", json={"section": "company", "points": [pt(text="Second")],
                                                       "links": [{"from": "company.4", "to": "risks.1"}]})
    assert r2.json()["ids"] == ["company.4"]
    assert client.delete(f"/api/reports/{rid}/map/company.3").status_code == 200
    saved = client.get(f"/api/reports/{rid}").json()["body"]
    assert [p["text"] if isinstance(p, dict) else p for p in saved["sections"][0]["points"]][-1] == "Second"
    assert {"from": "company.3", "to": "risks.1", "why": "", "source": "chat"} in saved["links"]
    assert all(k["from"] != "company.4" for k in saved["links"]) and "company.3" in point_ids(saved)


def test_only_chat_points_can_be_removed(client, db):
    rid = Reports(db).add("NVDA scan", body(), kind="scan")
    assert client.delete(f"/api/reports/{rid}/map/company.1").status_code == 403       # the advisor's own fact
    assert client.delete(f"/api/reports/{rid}/map/company.9").status_code == 404
    assert client.delete(f"/api/reports/{rid}/map/verdict").status_code == 422
    assert client.delete(f"/api/reports/999/map/company.1").status_code == 404
    assert Reports(db).get(rid)["body"] == body()


@pytest.mark.parametrize("change", [
    {"url": "javascript:alert(1)"}, {"url": "ftp://x.org/a"}, {"url": "https://"}, {"url": None}, {"date": None},
    {"date": "2020-13-40"}, {"date": "2999-01-01"}, {"date": "yesterday"}, {"signal": "bullish"}, {"weight": 4},
    {"text": ""}, {"text": "x" * 281}, {"label": "y" * 33}, {"extra_html": "<b>"},
])
def test_chat_points_are_checked_strictly(client, db, change):
    rid = Reports(db).add("NVDA scan", body(), kind="scan")
    p = {k: v for k, v in {**pt(), **change}.items() if v is not None}
    r = client.post(f"/api/reports/{rid}/map", json={"section": "company", "points": [p]})
    assert r.status_code in (400, 422), (change, r.text)
    assert Reports(db).get(rid)["body"] == body()


def test_parent_section_and_link_ids_must_exist(client, db):
    rid = Reports(db).add("NVDA scan", body(), kind="scan")
    assert client.post(f"/api/reports/{rid}/map", json={"section": "nope", "points": [pt()]}).status_code == 400
    assert client.post(f"/api/reports/{rid}/map", json={"section": "company", "points": [pt()],
                                                        "links": [{"from": "company.3", "to": "ghost.1"}]}).status_code == 400
    assert client.post(f"/api/reports/{rid}/map", json={"section": "company"}).status_code == 400
    assert client.post(f"/api/reports/{rid}/map", json={"section": "company", "points": [pt()] * 6}).status_code == 422
    assert client.post("/api/reports/999/map", json={"section": "company", "points": [pt()]}).status_code == 404
    assert Reports(db).get(rid)["body"] == body()
