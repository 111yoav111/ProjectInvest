"""NYSE/Nasdaq holidays and 13:00 early closes, computed from the exchange's own rule (NYSE Rule 7.2). No list to maintain.
Not covered (nobody can compute them): one-off closures announced days ahead (a national day of mourning, a hurricane)."""
from __future__ import annotations

import datetime as dt
from functools import lru_cache

DAY = dt.timedelta(days=1)


def _nth(year: int, month: int, weekday: int, n: int) -> dt.date:
    """The n-th weekday (Monday = 0) of a month; n = -1: the last one."""
    if n > 0:
        first = dt.date(year, month, 1)
        return first + dt.timedelta(days=(weekday - first.weekday()) % 7 + 7 * (n - 1))
    last = dt.date(year + month // 12, month % 12 + 1, 1) - DAY
    return last - dt.timedelta(days=(last.weekday() - weekday) % 7)


def easter(y: int) -> dt.date:
    """Western Easter Sunday (the anonymous Gregorian algorithm)."""
    a, b, c = y % 19, y // 100, y % 100
    d, e = b // 4, b % 4
    g = (8 * b + 13) // 25
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    m = (32 + 2 * e + 2 * i - h - k) % 7
    n = (a + 11 * h + 22 * m) // 451
    p = h + m - 7 * n + 114
    return dt.date(y, p // 31, p % 31 + 1)


def _observed(d: dt.date) -> dt.date:
    """Saturday -> the Friday before, Sunday -> the Monday after."""
    return d - DAY if d.weekday() == 5 else d + DAY if d.weekday() == 6 else d


@lru_cache(maxsize=64)
def holidays(year: int) -> frozenset[dt.date]:
    out = {_nth(year, 1, 0, 3), _nth(year, 2, 0, 3), easter(year) - 2 * DAY, _nth(year, 5, 0, -1),
           _observed(dt.date(year, 7, 4)), _nth(year, 9, 0, 1), _nth(year, 11, 3, 4), _observed(dt.date(year, 12, 25))}
    new_year = dt.date(year, 1, 1)
    if new_year.weekday() != 5:              # a Saturday New Year's Day is not moved to 31 December (2022, 2028)
        out.add(_observed(new_year))
    if year >= 2022:                         # Juneteenth
        out.add(_observed(dt.date(year, 6, 19)))
    return frozenset(out)


def trading_day(d: dt.date) -> bool:
    return d.weekday() < 5 and d not in holidays(d.year)


def early_close(d: dt.date) -> bool:
    """13:00 New York: the day after Thanksgiving, and 3 July and 24 December when they are trading days."""
    return trading_day(d) and ((d.month, d.day) in ((7, 3), (12, 24)) or d == _nth(d.year, 11, 3, 4) + DAY)


def session_at(t) -> str:
    """The US session at New York time `t`. On an early close the regular session ends at 13:00 and late trading at 17:00.
    A night session (21:00-04:00) belongs to the trading day it runs into: none before a holiday or a weekend."""
    m, d = t.hour * 60 + t.minute, t.date()
    if m >= 1260:
        return "night" if trading_day(d + DAY) else "closed"
    if not trading_day(d):
        return "closed"
    close, late = (780, 1020) if early_close(d) else (960, 1200)
    return "night" if m < 240 else "pre" if m < 570 else "open" if m < close else "post" if m < late else "closed"
