"""Rates and the economic calendar (invest/macro.py): offline, with trimmed real samples from each source.

tests/macro_fixture.json holds the samples and the answer; the phone's port (web/src/local/macro.ts) is tested against
a copy of the same file (web/src/local/macro.fixture.json on the Phone branch). Every test passes its own "today".
"""
from __future__ import annotations

import datetime as dt
import io
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from invest import macro

FX = json.loads((Path(__file__).parent / "macro_fixture.json").read_text(encoding="utf-8"))
TODAY = dt.date.fromisoformat(FX["today"])


def _parsed():
    return (macro.parse_yields(FX["treasury_xml"]), macro.parse_effr(FX["effr"]), macro.parse_fomc(FX["fomc_html"]),
            {k: macro.parse_bls(v) for k, v in FX["bls"].items()})


def test_the_samples_give_the_pinned_answer():
    y, e, m, b = _parsed()
    assert macro.summary(y, e, m, b, TODAY) == FX["expected"]


def test_yields_skip_a_day_with_a_missing_two_year_and_name_the_curve():
    rows = macro.parse_yields(FX["treasury_xml"])
    assert rows[-1]["y2"] is None and rows[-1]["y10"] is not None        # the feed's empty field is None, not 0
    s = macro.yields_summary(rows)
    assert s["date"] == rows[-2]["date"] and s["curve"] == "normal" and s["spread"] == round(s["y10"] - s["y2"], 2)
    inv = macro.yields_summary([{"date": "2023-07-03", "m3": 5.4, "y2": 4.94, "y10": 3.86, "y30": 3.89}])
    assert (inv["curve"], inv["spread"]) == ("inverted", -1.08)
    assert macro.yields_summary([{"date": "2023-07-03", "m3": 5.4, "y2": None, "y10": 3.86, "y30": None}]) is None


def test_fomc_page_dates_two_month_meetings_and_skips_notation_votes():
    m = macro.parse_fomc(FX["fomc_html"])
    ends = [x["end"] for x in m]
    assert {"start": "2024-04-30", "end": "2024-05-01"} in m              # "Apr/May 30-1"
    assert "2025-08-22" not in ends                                        # "22 (notation vote)" is not a meeting
    assert ends == sorted(ends) and len(ends) == len(set(ends))
    assert macro.parse_fomc("<html>no calendar</html>") == []


def test_a_past_meeting_shows_only_what_the_target_range_confirms():
    meetings = [{"start": "2025-10-28", "end": "2025-10-29"}, {"start": "2026-03-17", "end": "2026-03-18"}]
    effr = [{"date": "2025-10-29", "effr": 4.11, "low": 4.0, "high": 4.25},
            {"date": "2025-10-30", "effr": 3.87, "low": 3.75, "high": 4.0}]
    ev = macro.fed_events(meetings, effr, dt.date(2026, 4, 1))
    assert ev[0] == {"date": "2025-10-29", "kind": "fed", "label": "Fed −0.25", "detail": "Fed cut 0.25 → 3.75–4.00%",
                     "past": True, "bp": -25}
    assert ev[1]["label"] == "Fed decision" and ev[1]["bp"] is None and ev[1]["detail"] == "Result not confirmed"
    assert len(ev) == 2                                                    # the change is the meeting's, not a second event


def test_a_change_between_meetings_is_shown_on_the_day_it_took_effect():
    effr = [{"date": "2020-03-13", "effr": 1.1, "low": 1.0, "high": 1.25},
            {"date": "2020-03-16", "effr": 0.25, "low": 0.0, "high": 0.25}]
    ev = macro.fed_events([], effr, dt.date(2020, 4, 1))
    assert ev == [{"date": "2020-03-16", "kind": "fed_change", "label": "Fed −1.00",
                   "detail": "Target range 0.00–0.25% from this day", "past": True, "bp": -100}]


def test_an_upcoming_meeting_is_due_and_is_next():
    y, e, m, b = _parsed()
    s = macro.summary(y, e, m, b, TODAY)
    assert s["next"]["past"] is False and s["next"]["date"] >= TODAY.isoformat() and s["next"]["label"] == "Fed decision"
    assert all(not x["past"] for x in s["events"] if x["date"] > TODAY.isoformat())


def test_bls_numbers_skip_months_bls_marks_unavailable():
    b = {k: macro.parse_bls(v) for k, v in FX["bls"].items()}
    assert all(r["value"] is not None for rows in b.values() for r in rows)
    cpi = macro.cpi_yoy(b["cpi"])
    by = {r["period"]: r["value"] for r in b["cpi"]}
    year_before = f"{int(cpi['period'][:4]) - 1}{cpi['period'][4:]}"
    assert cpi["yoy"] == round((by[cpi["period"]] / by[year_before] - 1) * 100, 1)
    newest = b["cpi"][-1]["period"]
    if cpi["period"] != newest:                    # the newest month's year-earlier month is missing: an older month is shown
        assert f"{int(newest[:4]) - 1}{newest[4:]}" not in by
    with pytest.raises(ValueError, match="daily threshold"):
        macro.parse_bls({"status": "REQUEST_NOT_PROCESSED", "message": ["Request could not be serviced, as the daily threshold for total number of requests allocated to the user has been reached."]})


class _Resp:
    def __init__(self, body):
        self.text = body if isinstance(body, str) else json.dumps(body)

    def json(self):
        return json.loads(self.text)


def bls_all() -> dict:
    """The three one-series samples as BLS's answer to one request for all of them."""
    return {"status": "REQUEST_SUCCEEDED", "message": [],
            "Results": {"series": [FX["bls"][k]["Results"]["series"][0] for k in macro.SERIES]}}


def test_one_bls_request_reads_the_same_as_one_per_series():
    assert macro.parse_bls_all(bls_all(), macro.SERIES) == {k: macro.parse_bls(v) for k, v in FX["bls"].items()}
    shuffled = bls_all()
    shuffled["Results"]["series"].reverse()                               # matched by series id, not by order
    assert macro.parse_bls_all(shuffled, macro.SERIES) == macro.parse_bls_all(bls_all(), macro.SERIES)


def test_one_bls_request_fails_whole_when_a_series_is_missing_or_refused():
    part = bls_all()
    part["Results"]["series"].pop()
    with pytest.raises(ValueError, match="no unemployment"):
        macro.parse_bls_all(part, macro.SERIES)
    with pytest.raises(ValueError, match="daily threshold"):
        macro.parse_bls_all({"status": "REQUEST_NOT_PROCESSED", "message": ["daily threshold reached"]}, macro.SERIES)


@pytest.fixture
def fake_net(monkeypatch):
    """Serves the samples by URL and counts the requests; `down` makes a source fail."""
    calls: list[str] = []
    down: set[str] = set()

    def get(url, params=None):
        calls.append(url)
        for name, prefix in (("treasury", macro.TREASURY), ("nyfed", macro.NYFED), ("fomc", macro.FOMC), ("bls", macro.BLS)):
            if url.startswith(prefix) and name in down:
                raise ConnectionError(f"{name} unreachable")
        if url.startswith(macro.TREASURY):
            return _Resp(FX["treasury_xml"])
        if url.startswith(macro.NYFED):
            return _Resp(FX["effr"])
        if url.startswith(macro.FOMC):
            return _Resp(FX["fomc_html"])
        raise AssertionError(f"unexpected GET {url}")

    def post(url, body):
        calls.append(url)
        assert url == macro.BLS and body == {"seriesid": list(macro.SERIES.values())}
        if "bls" in down:
            raise ConnectionError("bls unreachable")
        return _Resp(json.dumps(bls_all()))

    macro.reset()
    monkeypatch.setattr(macro, "_get", get)
    monkeypatch.setattr(macro, "_post", post)
    yield calls, down
    macro.reset()


def test_live_read_matches_the_samples_and_is_kept_in_memory(fake_net):
    calls, _ = fake_net
    r = macro.macro(TODAY)
    assert {k: r[k] for k in FX["expected"]} == FX["expected"]
    assert all(s["ok"] and s["error"] is None for s in r["sources"].values())
    n = len(calls)
    assert n == 4                                                          # treasury, nyfed, fomc, one BLS request
    macro.macro(TODAY)
    assert len(calls) == n                                                 # within the cache time: no new request


def test_a_failed_source_is_left_out_not_guessed(fake_net):
    calls, down = fake_net
    down.update({"treasury", "bls"})
    r = macro.macro(TODAY)
    assert r["yields"] is None and r["data"] == {"cpi": None, "jobs": None, "unemployment": None}
    assert r["sources"]["treasury"]["ok"] is False and "unreachable" in r["sources"]["treasury"]["error"]
    assert r["fed"] == FX["expected"]["fed"] and r["events"] == FX["expected"]["events"]
    n = len(calls)
    macro.macro(TODAY)                                                     # a failure is not retried at once (BLS: 25 a day)
    assert len(calls) == n


def test_the_last_good_value_stays_when_a_later_read_fails(fake_net, monkeypatch):
    _, down = fake_net
    first = macro.macro(TODAY)
    clock = [first["as_of"] + macro.TTL["treasury"] + 1]
    monkeypatch.setattr(macro.time, "time", lambda: clock[0])
    down.add("treasury")
    r = macro.macro(TODAY)
    assert r["yields"] == first["yields"]
    assert r["sources"]["treasury"]["read_at"] == first["sources"]["treasury"]["read_at"] and r["sources"]["treasury"]["error"]


def test_the_api_and_the_advisor_tool(fake_net, db, provider, monkeypatch, tmp_path):
    from invest.app import create_app
    monkeypatch.setattr(macro, "_today", lambda: TODAY)
    c = TestClient(create_app(db, provider, serve_web=False, background=False))
    j = c.get("/api/macro").json()
    assert j["fed"] == FX["expected"]["fed"] and j["next"] == FX["expected"]["next"]

    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    from invest.tools import __main__ as m
    buf = io.StringIO()
    monkeypatch.setattr(m, "_REAL_STDOUT", buf)
    assert m.main(["macro"]) == 0
    t = json.loads(buf.getvalue())
    assert t["fed_range"]["pct"] == "3.75-4.00" and t["treasury"]["curve"] == "normal" and t.get("failed") is None
    assert t["fed_next"][0] == FX["expected"]["next"]["date"] and len(buf.getvalue()) < 1500

