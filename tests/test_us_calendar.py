"""US exchange holidays and early closes; the same dates and times are pinned on the phone in usCalendar.test.ts."""
import datetime as dt

import pytest

from invest.us_calendar import early_close, holidays, session_at, trading_day

# as the exchanges publish them
KNOWN = {2025: "01-01 01-20 02-17 04-18 05-26 06-19 07-04 09-01 11-27 12-25", 2026: "01-01 01-19 02-16 04-03 05-25 06-19 07-03 09-07 11-26 12-25",
         2027: "01-01 01-18 02-15 03-26 05-31 06-18 07-05 09-06 11-25 12-24", 2028: "01-17 02-21 04-14 05-29 06-19 07-04 09-04 11-23 12-25"}


@pytest.mark.parametrize("y", KNOWN)
def test_the_exchange_calendar(y):
    assert [d.isoformat() for d in sorted(holidays(y))] == [f"{y}-{x}" for x in KNOWN[y].split()]


def test_early_closes():
    days = (dt.date(2025, 1, 1) + dt.timedelta(days=i) for i in range(4 * 365 + 1))
    assert [d.isoformat() for d in days if early_close(d)] == [
        "2025-07-03", "2025-11-28", "2025-12-24", "2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]


@pytest.mark.parametrize("when, want", [
    ("2026-12-25 11:00", "closed"), ("2026-12-24 12:59", "open"), ("2026-12-24 13:00", "post"), ("2026-12-24 17:00", "closed"),
    ("2026-12-24 22:00", "closed"), ("2026-12-25 02:00", "closed"), ("2026-12-23 22:00", "night"), ("2027-01-03 21:00", "night"),
    ("2027-01-17 21:30", "closed"), ("2027-01-18 21:30", "night"), ("2021-12-31 11:00", "open"), ("2026-12-22 15:59", "open")])
def test_sessions(when, want):
    assert session_at(dt.datetime.fromisoformat(when)) == want


def test_the_advisor_is_told_about_a_holiday(monkeypatch):
    from invest.tools import fresh
    at = lambda s: monkeypatch.setattr(fresh, "_ny", lambda ts=None: dt.datetime.fromisoformat(s))      # noqa: E731
    at("2026-12-25 11:00")
    assert "holiday" in fresh.now()["holiday"] and not trading_day(dt.date(2026, 12, 25))
    at("2026-12-24 11:00")
    assert "13:00" in fresh.now()["holiday"]
    at("2026-12-22 11:00")
    assert "holiday" not in fresh.now()
