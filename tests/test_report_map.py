"""The report map's optional fields (point signal/weight, section weight, cross links) and its derived ids."""
from __future__ import annotations

import pytest

from invest.reports import point_ids, section_ids, validate_body
from invest.tools import fresh


def body(**extra):
    b = {"summary": "x", "sections": [
        {"id": "company", "title": "2 · Company", "signal": "bullish", "weight": 3,
         "points": [{"text": "Data-center demand strong", "signal": "bull", "weight": 2}, "Margins steady"],
         "sources": [{"url": "https://www.sec.gov/x"}]},
        {"title": "8 · Competitors", "signal": "bearish",
         "points": ["Rival pricing pressure", {"text": "Backlog of $500B (made up)"}, "Share holding up"],
         "sources": [{"url": "https://example.org/y"}]}]}
    b.update(extra)
    return b


def test_old_reports_still_validate():
    validate_body({"summary": "x", "sections": [{"title": "1 · Patterns", "signal": "neutral", "points": ["a"]}]})
    validate_body(body())


@pytest.mark.parametrize("bad", [
    {"sections": [{"title": "t", "points": [{"text": "a", "signal": "bullish"}]}]},
    {"sections": [{"title": "t", "points": [{"text": "a", "weight": 4}]}]},
    {"sections": [{"title": "t", "points": [{"text": "a", "weight": True}]}]},
    {"sections": [{"title": "t", "weight": 0}]},
    {"sections": [{"title": "t", "points": [{"text": "a", "label": "x" * 33}]}]},
    {"sections": [{"title": "t", "points": [7]}]},
    {"links": "company->sec2"},
    {"links": [{"from": "company"}]},
    {"links": [{"from": "a", "to": "b", "why": "x" * 141}]},
    {"links": [{"from": "a", "to": "b"}] * 41},
])
def test_bad_map_fields_are_refused(bad):
    with pytest.raises(ValueError):
        validate_body({"summary": "x", **bad})


def test_ids_are_derived_not_written():
    b = body()
    assert section_ids(b["sections"]) == ["company", "sec2"]
    assert point_ids(b) == ["company", "company.1", "company.2", "sec2", "sec2.1", "sec2.2", "sec2.3"]
    # duplicate or odd ids fall back to the section's place
    assert section_ids([{"id": "a"}, {"id": "a"}, {"id": "bad id!"}]) == ["a", "sec2", "sec3"]


def test_links_must_name_known_ids():
    ok = body(links=[{"from": "company.1", "to": "sec2.1", "why": "demand offsets pricing"}, {"from": "company", "to": "sec2"}])
    fresh.check_report(ok, "market")
    with pytest.raises(ValueError, match="unknown ids sec2.9"):
        fresh.check_report(body(links=[{"from": "company.1", "to": "sec2.9"}]), "market")


def test_removed_points_keep_their_number():
    b = body()
    res = fresh.fact_check(b, fresh.Evidence())
    assert res["total"] == 1 and res["verified"] == 0
    assert b["fact_ids"]["removed"] == [{"id": "sec2.2", "section": "sec2", "text": "Backlog of $500B (made up)"}]
    assert b["sections"][1]["points"] == ["Rival pricing pressure", "Share holding up"]     # points untouched
    assert point_ids(b)[-2:] == ["sec2.1", "sec2.3"]                                          # later ids do not shift
    fresh.fact_check(b, fresh.Evidence())                                                    # a re-run keeps them
    assert point_ids(b)[-2:] == ["sec2.1", "sec2.3"] and len(b["fact_ids"]["removed"]) == 1


def test_a_label_is_fact_checked_with_its_point():
    b = {"summary": "x", "sections": [{"id": "fin", "title": "Fin", "signal": "bullish",
                                       "points": [{"text": "Cash flow was strong", "label": "FCF $99B"}]}]}
    fresh.fact_check(b, fresh.Evidence())
    assert b["sections"][0]["points"] == [] and b["fact_ids"]["removed"][0]["id"] == "fin.1"


def test_a_single_text_becomes_a_list_and_other_shapes_are_refused_in_words():
    b = validate_body({"summary": "x", "sections": [{"title": "A", "points": "one fact"}], "data_gaps": "Credit rating not found",
                       "ai_opinion": {"text": "t", "risks": "Rates may rise"}})
    assert b["sections"][0]["points"] == ["one fact"] and b["data_gaps"] == ["Credit rating not found"] and b["ai_opinion"]["risks"] == ["Rates may rise"]
    for bad, why in (({"data_gaps": [{"text": "x"}]}, "data_gaps is a list"), ({"ai_opinion": "Hold"}, "ai_opinion is an object"),
                     ({"ai_opinion": {"risks": [1]}}, "ai_opinion.risks is a list"), ({"sections": {"title": "A"}}, "sections is a list"),
                     ({"sections": [{"title": "A", "points": {"a": 1}}]}, "points are a list"),
                     ({"sections": [{"title": "A", "sources": ["https://a.example"]}]}, "sources are a list"),
                     ({"sections": [{"title": "A", "sources": "https://a.example"}]}, "sources are a list")):
        with pytest.raises(ValueError, match=why):
            validate_body({"summary": "x", **bad})
