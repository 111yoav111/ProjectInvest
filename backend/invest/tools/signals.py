"""The research signals' labelling rules (council decision, with its amendments). Pure functions, no network: the
tools (health, redflags, street, tape, insiders) feed them numbers they read, and tests feed them samples.

Every signal is `{"l": "bull"|"bear"|"none", "k": "<= 12 words", "asof": "YYYY-MM-DD"}`. A label says the published
evidence tilts the odds one way; it never predicts. Thresholds are fixed here and nowhere else:

  dilution     split-adjusted 3-year CAGR of diluted shares: bull <= -2%/yr, bear >= +3%/yr; an M&A year: none
               (Pontiff & Woodgate 2008)
  quality      Piotroski F, at least 7 of 9 tests computable: bull >= 7, bear <= 3; financials: none (Piotroski 2000)
  solvency     bear if interest coverage < 1.5, Altman Z < 1.8 (manufacturers, SIC 2000-3999) or Z'' < 1.1 (others),
               or debt due within 2 years > cash + 2 years of FCF; SIC 6xxx: none (Campbell, Hilscher & Szilagyi 2008)
  red flags    severe bear within 24 months: 8-K 4.02, 3.01, 1.03, 2.04, an NT 10-K/10-Q, a going-concern opinion;
               bear within 12 months: 4.01 (auditor resigned/declined, or a disagreement/reportable event), a CEO/CFO
               exit with no successor (Whisenant 2003; Kausar et al. 2009)
  offerings    bear: ATM (424B5), S-1 resale or convertible within 12 months while FCF < 0; a bare S-3: none
               (Asquith & Mullins 1986)
  lock-up      bear when an IPO under 2 years old has its lock-up end within 30 days (Field & Hanka 2001)
  revisions    bull: FY+1 consensus >= +3% over 90 days AND over 30 days up >= 2x down with at least 1 up; bear: the
               mirror; fewer than 3 analysts: none (Chan, Jegadeesh & Lakonishok 1996)
  dispersion   bear when (high - low) / mean > 0.8 with at least 5 analysts (Diether, Malloy & Scherbina 2002)
  trend        majority of: 12-1 month return vs the sector (+-10pp), price / 52-week high (>= 0.95 / <= 0.70),
               residual volatility in the S&P 500's top decile (bear) (Jegadeesh & Titman 1993; George & Hwang 2004;
               Ang et al. 2006)
  earnings     3-day return net of the sector as a z-score vs the stock's own history: bull >= +1.5, bear <= -1.5;
               none after 60 trading days; caps over $200B marked weak (Bernard & Thomas 1989; Brandt et al. 2008)
  short int.   bear: days to cover >= 7 and rising for 2 reports; bull: <= 1.5 and falling (Hong et al. NBER w21166)
  insiders     routine = traded in the same month in each of the prior 3 years; 10b5-1 trades excluded. Bull: >= 2
               opportunistic buyers within 90 days, together >= $250k; bear: >= 3 opportunistic sellers and no buys
               (Cohen, Malloy & Pomorski 2012: opportunistic sales also predict negative returns)
"""
from __future__ import annotations

import datetime as dt
import math
from typing import Any, Iterable, Optional

BULL, BEAR, NONE = "bull", "bear", "none"
MAX_WORDS = 12


def sig(l: str, k: str, asof: Any = None, **extra: Any) -> dict:
    """One signal. `k` is cut to 12 words (the rules build shorter ones; this is the guard)."""
    words = str(k).split()
    out: dict[str, Any] = {"l": l, "k": " ".join(words[:MAX_WORDS])}
    if asof:
        out["asof"] = str(asof)[:10]
    out.update({a: b for a, b in extra.items() if b is not None})
    return out


def compact(s: Optional[dict]) -> Optional[dict]:
    """For `brief`: a "none" prints only its key (k)."""
    if not isinstance(s, dict) or "l" not in s:
        return s
    return {"k": s.get("k")} if s["l"] == NONE else s


def majority(labels: Iterable[Optional[str]]) -> str:
    """An area's label: the majority of its bull/bear labels ("mixed" on a tie, "none" when nothing fired)."""
    ls = [x for x in labels if x in (BULL, BEAR)]
    b, s = ls.count(BULL), ls.count(BEAR)
    return NONE if not ls else BULL if b > s else BEAR if s > b else "mixed"


def _pct(x: float) -> str:
    return f"{x * 100:+.1f}%"


def _f(x: Any) -> Optional[float]:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


# --------------------------------------------------------------------------- health (SEC companyfacts)
def split_adjust(points: list[tuple[str, float]]) -> tuple[list[tuple[str, float]], list[str]]:
    """Diluted share counts oldest first; a year-over-year jump within 3% of a whole ratio (2:1, 3:1, 1:2 ...) is a
    stock split: older counts are put on the newer basis. Returns the counts and the split years found."""
    pts = [(e, v) for e, v in points if v and v > 0]
    splits: list[str] = []
    for i in range(len(pts) - 1, 0, -1):
        ratio = pts[i][1] / pts[i - 1][1]
        for forward, r in ((True, ratio), (False, 1 / ratio)):
            k = round(r)
            if k >= 2 and abs(r - k) / k <= 0.03:
                f = k if forward else 1 / k
                pts[:i] = [(e, v * f) for e, v in pts[:i]]
                splits.append(pts[i][0][:4])
                break
    return pts, splits


def dilution(shares: list[tuple[str, float]], mna_years: Iterable[str] = (), asof: Any = None) -> dict:
    """shares: [(fiscal year end, diluted weighted shares)] oldest first (yearly). mna_years: fiscal years (YYYY)
    with an acquisition big enough to move the count."""
    pts, splits = split_adjust(shares)
    if len(pts) < 4:
        return sig(NONE, "fewer than 4 years of diluted shares", asof)
    (e0, v0), (e1, v1) = pts[-4], pts[-1]
    years = (dt.date.fromisoformat(e1[:10]) - dt.date.fromisoformat(e0[:10])).days / 365.25
    if not 2.5 <= years <= 3.5:
        return sig(NONE, "share counts not 3 years apart", asof)
    window = {e[:4] for e, _ in pts[-3:]}
    if window & {str(y)[:4] for y in mna_years}:
        return sig(NONE, "M&A year in window: dilution not judged", asof)
    cagr = (v1 / v0) ** (1 / years) - 1
    k = f"diluted shares {_pct(cagr)}/yr over 3y" + (" (split-adjusted)" if splits else "")
    return sig(BULL if cagr <= -0.02 else BEAR if cagr >= 0.03 else NONE, k, asof or e1)


PIOTROSKI_KEYS = ("ni", "assets", "cfo", "ltd", "ca", "cl", "shares", "rev", "gp")


def piotroski(cur: dict, prev: dict, financial: bool = False, asof: Any = None) -> dict:
    """Piotroski F from two fiscal years of filed figures (ratios on year-end assets). A test whose inputs are not
    filed is not testable; fewer than 7 testable: none."""
    if financial:
        return sig(NONE, "financial company: Piotroski F not applied", asof)
    g = lambda d, k: _f(d.get(k))          # noqa: E731
    tests: list[Optional[bool]] = []

    def ratio(d, a, b):
        x, y = g(d, a), g(d, b)
        return x / y if x is not None and y else None
    roa, roa0 = ratio(cur, "ni", "assets"), ratio(prev, "ni", "assets")
    tests.append(None if roa is None else roa > 0)
    tests.append(None if g(cur, "cfo") is None else g(cur, "cfo") > 0)
    tests.append(None if roa is None or roa0 is None else roa > roa0)
    tests.append(None if g(cur, "cfo") is None or g(cur, "ni") is None else g(cur, "cfo") > g(cur, "ni"))
    lev, lev0 = ratio(cur, "ltd", "assets"), ratio(prev, "ltd", "assets")
    tests.append(None if lev is None or lev0 is None else lev < lev0)
    cr, cr0 = ratio(cur, "ca", "cl"), ratio(prev, "ca", "cl")
    tests.append(None if cr is None or cr0 is None else cr > cr0)
    tests.append(None if g(cur, "shares") is None or g(prev, "shares") is None else g(cur, "shares") <= g(prev, "shares"))
    gm, gm0 = ratio(cur, "gp", "rev"), ratio(prev, "gp", "rev")
    tests.append(None if gm is None or gm0 is None else gm > gm0)
    at, at0 = ratio(cur, "rev", "assets"), ratio(prev, "rev", "assets")
    tests.append(None if at is None or at0 is None else at > at0)
    n = sum(t is not None for t in tests)
    score = sum(t is True for t in tests)
    if n < 7:
        return sig(NONE, f"Piotroski F not judged: {n}/9 testable", asof, n=n)
    return sig(BULL if score >= 7 else BEAR if score <= 3 else NONE, f"Piotroski F {score}/9 ({n}/9 testable)", asof,
               f=score, n=n)


def altman(x: dict, manufacturer: bool) -> Optional[float]:
    """Altman Z (1968, manufacturers; needs market value of equity) or Z'' (Altman 1995: four ratios, no sales)."""
    ta, tl = _f(x.get("assets")), _f(x.get("tl"))
    wc = None if _f(x.get("ca")) is None or _f(x.get("cl")) is None else _f(x["ca"]) - _f(x["cl"])
    re_, ebit = _f(x.get("re")), _f(x.get("ebit"))
    if not ta or not tl or wc is None or re_ is None or ebit is None:
        return None
    if manufacturer:
        mve, sales = _f(x.get("mve")), _f(x.get("rev"))
        if mve is None or sales is None:
            return None
        return 1.2 * wc / ta + 1.4 * re_ / ta + 3.3 * ebit / ta + 0.6 * mve / tl + 1.0 * sales / ta
    eq = _f(x.get("eq"))
    if eq is None:
        return None
    return 6.56 * wc / ta + 3.26 * re_ / ta + 6.72 * ebit / ta + 1.05 * eq / tl


def solvency(x: dict, sic: Optional[int], asof: Any = None) -> dict:
    """x: one fiscal year's ebit, interest, ca, cl, re, assets, tl, eq, rev, mve, due2 (debt due within 2 years),
    cash, fcf. Bear when any distress test fails; none otherwise."""
    if sic is not None and 6000 <= sic <= 6999:
        return sig(NONE, "financial company: solvency tests not applied", asof)
    fails, ok = [], []
    ebit, intr = _f(x.get("ebit")), _f(x.get("interest"))
    if ebit is not None and intr and intr > 0:
        cov = ebit / intr
        (fails if cov < 1.5 else ok).append(f"coverage {cov:.1f}x")
    manu = sic is not None and 2000 <= sic <= 3999
    z = altman(x, manu)
    if z is not None:
        name, cut = ("Altman Z", 1.8) if manu else ("Z''", 1.1)
        (fails if z < cut else ok).append(f"{name} {z:.1f}")
    due, cash, fcf = _f(x.get("due2")), _f(x.get("cash")), _f(x.get("fcf"))
    if due is not None and cash is not None and fcf is not None:
        if due > cash + 2 * fcf:
            fails.append("2y debt due exceeds cash + 2y FCF")
        else:
            ok.append("2y maturities covered")
    if fails:
        return sig(BEAR, "; ".join(fails), asof)
    if not ok:
        return sig(NONE, "solvency not testable from filings", asof)
    return sig(NONE, ", ".join(ok[:2]) + ": no distress test fails", asof)


# --------------------------------------------------------------------------- redflags (SEC submissions)
SEVERE_ITEMS = {"4.02": "non-reliance on past financials", "3.01": "delisting or listing-rule notice",
                "1.03": "bankruptcy or receivership", "2.04": "debt acceleration triggered"}
LATE_FORMS = ("NT 10-K", "NT 10-Q", "NT 10-K/A", "NT 10-Q/A")
OFFER_FORMS = {"424B5": "ATM or shelf takedown (424B5)", "S-1": "S-1 resale or follow-on", "S-1/A": "S-1 resale or follow-on"}


def _months_ago(day: str, today: dt.date) -> float:
    return (today - dt.date.fromisoformat(day[:10])).days / 30.44


def red_flags(rows: list[dict], today: dt.date, auditor_bad: Optional[dict] = None, exits: Iterable[dict] = (),
              going_concern: Optional[dict] = None) -> dict:
    """rows: the company's filings ({form, filed, items}). auditor_bad: the 8-K 4.01 that the text check found to be
    a resignation/declination or a disagreement/reportable event. exits: CEO/CFO departures with no successor named
    ({filed, who}). going_concern: {filed} when the latest 10-K's text has a going-concern opinion."""
    severe: list[tuple[str, str]] = []
    for r in rows:
        m = _months_ago(r["filed"], today)
        if m > 24:
            continue
        if r["form"] in ("8-K", "8-K/A"):
            for it in str(r.get("items") or "").split(","):
                if it.strip() in SEVERE_ITEMS:
                    severe.append((r["filed"], f"8-K {it.strip()} {SEVERE_ITEMS[it.strip()]}"))
        if r["form"] in LATE_FORMS:
            severe.append((r["filed"], f"late filing notice {r['form']}"))
    if going_concern and _months_ago(going_concern["filed"], today) <= 24:
        severe.append((going_concern["filed"], "going-concern doubt in 10-K"))
    if severe:
        day, what = max(severe)
        more = f" (+{len(severe) - 1} more)" if len(severe) > 1 else ""
        return sig(BEAR, f"{what} {day}{more}", day, sev=1)
    bear: list[tuple[str, str]] = []
    if auditor_bad and _months_ago(auditor_bad["filed"], today) <= 12:
        bear.append((auditor_bad["filed"], f"auditor change: {auditor_bad.get('why', 'resigned or disagreement')}"))
    for e in exits:
        if _months_ago(e["filed"], today) <= 12:
            bear.append((e["filed"], f"{e.get('who', 'CEO/CFO')} exit, no successor named"))
    if bear:
        day, what = max(bear)
        return sig(BEAR, f"{what} {day}", day)
    return sig(NONE, "no red-flag filings in 24 months", today)


def offerings(rows: list[dict], today: dt.date, fcf: Optional[float], public_since: Optional[str] = None) -> dict:
    """ATM/shelf takedowns (424B5), S-1s filed after the company was already public (resales, follow-ons) and
    unregistered equity sales (8-K 3.02, e.g. convertibles) within 12 months: bear only while FCF < 0."""
    hits: list[tuple[str, str]] = []
    shelf = False
    for r in rows:
        if _months_ago(r["filed"], today) > 12:
            continue
        f = r["form"]
        if f == "424B5":
            hits.append((r["filed"], OFFER_FORMS[f]))
        elif f in ("S-1", "S-1/A") and public_since and r["filed"] > public_since:
            hits.append((r["filed"], OFFER_FORMS[f]))
        elif f in ("8-K", "8-K/A") and "3.02" in str(r.get("items") or "").split(","):
            hits.append((r["filed"], "unregistered equity or convertible sale (8-K 3.02)"))
        elif f in ("S-3", "S-3ASR", "S-3/A"):
            shelf = True
    if not hits:
        return sig(NONE, "S-3 shelf on file: capacity only" if shelf else "no offerings in 12 months", today)
    day, what = max(hits)
    if fcf is None:
        return sig(NONE, f"{what} {day}; FCF unknown", day)
    if fcf < 0:
        return sig(BEAR, f"{what} {day} while FCF negative", day)
    return sig(NONE, f"{what} {day}; FCF positive", day)


def lockup(ipo_filed: Optional[str], days: Optional[int], today: dt.date) -> dict:
    """ipo_filed: the 424B4 (final IPO prospectus) date; days: the lock-up term written in it."""
    if not ipo_filed or _months_ago(ipo_filed, today) > 24:
        return sig(NONE, "no IPO in 2 years", today)
    if not days:
        return sig(NONE, "lock-up term not found in 424B4", ipo_filed)
    end = dt.date.fromisoformat(ipo_filed[:10]) + dt.timedelta(days=days)
    left = (end - today).days
    if 0 <= left <= 30:
        return sig(BEAR, f"IPO lock-up ({days}d) ends {end.isoformat()}", end)
    return sig(NONE, f"IPO lock-up ({days}d) ends {end.isoformat()}", end)


# --------------------------------------------------------------------------- street (Yahoo consensus)
def revisions(now: Optional[float], ago90: Optional[float], up30: Optional[int], down30: Optional[int],
              n: Optional[int], asof: Any = None) -> dict:
    """FY+1 EPS consensus now vs 90 days ago (eps_trend) and the last 30 days' revisions (eps_revisions)."""
    if n is None:
        return sig(NONE, "analyst estimates not available", asof)
    if n < 3:
        return sig(NONE, "fewer than 3 analysts", asof)
    now, ago90 = _f(now), _f(ago90)
    if now is None or not ago90:
        return sig(NONE, "FY+1 consensus history not available", asof)
    chg = (now - ago90) / abs(ago90)
    up, dn = int(up30 or 0), int(down30 or 0)
    k = f"FY+1 EPS est {_pct(chg)} in 90d; 30d up {up}/down {dn}"
    if chg >= 0.03 and up >= 1 and up >= 2 * dn:
        return sig(BULL, k, asof)
    if chg <= -0.03 and dn >= 1 and dn >= 2 * up:
        return sig(BEAR, k, asof)
    return sig(NONE, k, asof)


def dispersion(high: Optional[float], low: Optional[float], mean: Optional[float], n: Optional[int], asof: Any = None) -> dict:
    high, low, mean = _f(high), _f(low), _f(mean)
    if n is None or high is None or low is None or not mean:
        return sig(NONE, "price targets not available", asof)
    if n < 5:
        return sig(NONE, "fewer than 5 analysts' targets", asof)
    d = (high - low) / mean
    k = f"target spread {d:.2f}x mean (${low:,.0f}-${high:,.0f}, {n} analysts)"
    return sig(BEAR if d > 0.8 else NONE, k, asof)


# --------------------------------------------------------------------------- tape (bars, FINRA)
def trend(mom_vs_sector_pp: Optional[float], to_high: Optional[float], resid_top_decile: Optional[bool],
          asof: Any = None, vs: str = "sector") -> dict:
    """Three sub-labels; the trend is the label at least two of them share."""
    subs, parts = [], []
    if mom_vs_sector_pp is not None:
        subs.append(BULL if mom_vs_sector_pp >= 10 else BEAR if mom_vs_sector_pp <= -10 else NONE)
        parts.append(f"12-1m {mom_vs_sector_pp:+.0f}pp vs {vs}")
    if to_high is not None:
        subs.append(BULL if to_high >= 0.95 else BEAR if to_high <= 0.70 else NONE)
        parts.append(f"{to_high:.2f} of 52w high")
    if resid_top_decile is not None:
        subs.append(BEAR if resid_top_decile else NONE)
        if resid_top_decile:
            parts.append("top-decile residual vol")
    if not parts:
        return sig(NONE, "not enough price history", asof)
    l = BULL if subs.count(BULL) >= 2 else BEAR if subs.count(BEAR) >= 2 else NONE
    return sig(l, ", ".join(parts), asof)


def earnings_reaction(z: Optional[float], days_since: Optional[int], mcap: Optional[float], day0: Any = None) -> dict:
    if z is None or days_since is None:
        return sig(NONE, "no dated earnings release to measure", day0)
    if days_since > 60:
        return sig(NONE, f"last results {days_since} trading days ago", day0)
    weak = mcap is not None and mcap > 200e9
    k = f"3-day reaction z {z:+.1f} vs sector" + (" (weak: cap over $200B)" if weak else "")
    return sig(BULL if z >= 1.5 else BEAR if z <= -1.5 else NONE, k, day0, weak=1 if weak else None)


def short_interest(series: list[tuple[str, float]]) -> dict:
    """FINRA days to cover per settlement date, oldest first (the last 3 reports)."""
    if len(series) < 3:
        return sig(NONE, "fewer than 3 FINRA reports", series[-1][0] if series else None)
    (_, a), (_, b), (d, c) = series[-3:]
    k = f"days to cover {c:.1f} (prior {b:.1f}, {a:.1f})"
    if c >= 7 and a < b < c:
        return sig(BEAR, k + ", rising", d)
    if c <= 1.5 and a > b > c:
        return sig(BULL, k + ", falling", d)
    return sig(NONE, k, d)


# --------------------------------------------------------------------------- insiders (SEC Form 4)
def insiders(trades: list[dict], routine: Iterable[str], today: dt.date) -> dict:
    """trades: open-market trades {owner, code P|S, value, date, planned_10b5_1}; routine: owners who traded in the same
    month in each of the prior 3 years."""
    routine = set(routine)
    recent = [t for t in trades if t.get("code") in ("P", "S") and t.get("date")
              and 0 <= (today - dt.date.fromisoformat(t["date"][:10])).days <= 90]
    any_buy = any(t["code"] == "P" for t in recent)
    opp = [t for t in recent if not t.get("planned_10b5_1") and t.get("owner") not in routine]
    buyers = {t["owner"] for t in opp if t["code"] == "P"}
    sellers = {t["owner"] for t in opp if t["code"] == "S"}
    bought = sum(_f(t.get("value")) or 0 for t in opp if t["code"] == "P")
    newest = max((t["date"][:10] for t in recent), default=None)
    if len(buyers) >= 2 and bought >= 250_000:
        return sig(BULL, f"{len(buyers)} opportunistic buyers, ${bought / 1e6:.2f}M in 90d", newest)
    if len(sellers) >= 3 and not any_buy:
        return sig(BEAR, f"{len(sellers)} opportunistic sellers, no buys in 90d", newest)
    return sig(NONE, f"{len(buyers)} opportunistic buyers, {len(sellers)} sellers in 90d", newest or today)


def is_routine(months_by_year: dict[int, set[int]], month: int, year: int) -> bool:
    """Traded (open market) in `month` of each of the 3 years before `year`."""
    return all(month in months_by_year.get(year - i, set()) for i in (1, 2, 3))
