"""Pictures: one question, one drawing, for the advisor's answers (PC).

The full scan has its map ("the sun"). Other questions get the picture that fits them:

  race     A B [C D]   which of these is the better company       one lane per question, the best one finishes first
                       (or fund)?
  hill     T           is this a good price? should I add?        the year's low to high as a hill, with you on it
  push     T [--date]  why did it move?                           market + sector + the company itself = the move
  money    T           how does it earn? how were the results?    where each $100 of sales goes
  deals    [style]     what should I buy? what dipped?            how far below its high x how good the business is
  tug                  what moved my portfolio today?             who pulled up, who pulled down
  hundred              am I too concentrated?                     your money as 100 coins
  market               how is the market today?                   the 11 parts of the market pulling
  insiders T           do the people inside buy or sell?          a scale: bought against sold
  clock    T           what time of day should I buy?             the trading day, against pure chance

Every number AND every sentence in a picture comes from this code, from live data. The AI chooses the picture and
explains it; it can never write a number into one. `python -m invest.tools picture KIND ...` prints the picture as JSON
(so its figures count as evidence for the fact check) with its id; the answer shows it with `[[picture ID]]`, and a
report takes `"pictures": [ID]`. Drawn by web/src/pictures (scene.ts lists the same kinds and fields).

The build functions below are pure (data in, picture out: tests/test_pictures.py); `draw` reads the data.
"""
from __future__ import annotations

import datetime as dt
import json
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Optional

from .db import DB

KINDS = ("race", "hill", "push", "money", "deals", "tug", "hundred", "market", "insiders", "clock")
KEEP = 500                     # the newest pictures are kept (a saved report has its own copy)
MARK = re.compile(r"\[\[picture (\d{1,9})\]\]")


# ------------------------------------------------------------------------------------------------ words and numbers
def num(x: Any) -> Optional[float]:
    """12.5 / "57.01B" / "-554.00M" -> a number; anything else None."""
    if isinstance(x, bool) or x is None:
        return None
    if isinstance(x, (int, float)):
        return float(x) if x == x and abs(x) != float("inf") else None
    m = re.fullmatch(r"(-?\d+(?:\.\d+)?)([KMBT]?)", str(x).strip())
    return float(m[1]) * {"": 1, "K": 1e3, "M": 1e6, "B": 1e9, "T": 1e12}[m[2]] if m else None


def _n(v: float, nd: int = 1) -> str:
    s = f"{abs(v):,.{nd}f}"
    return s.rstrip("0").rstrip(".") if "." in s else s


def usd(v: float) -> str:
    """$25 / $62.50 (never $62.5)"""
    s = f"{abs(v):,.2f}"
    return "$" + (s[:-3] if s.endswith(".00") else s)


def sgn(v: float, nd: int = 1) -> str:
    """+3.2% / -3.2% / 0%"""
    s = _n(v, nd)
    return f"{'' if s == '0' else '+' if v > 0 else '-'}{s}%"


def plural(n: int, one: str, many: Optional[str] = None) -> str:
    return f"{n} {one if n == 1 else many or one + 's'}"


def _and(xs: list[str]) -> str:
    return xs[0] if len(xs) == 1 else ", ".join(xs[:-1]) + " and " + xs[-1] if xs else ""


def _scene(kind: str, title: str, answer: str, data: dict, *, tickers: Optional[list[str]] = None, notes: Optional[list] = None,
           sources: Optional[list[str]] = None, as_of: Optional[str] = None) -> dict:
    return {"v": 1, "kind": kind, "title": title, "answer": answer, "tickers": tickers or [], **data,
            "notes": [n for n in notes or [] if n], "sources": sources or [], "as_of": as_of or dt.date.today().isoformat()}


# ------------------------------------------------------------------------------------------------ race
# key, question, what wins, near-tie distance, and how a value is said
ROUNDS: list[tuple[str, str, str, float, Callable[[float], str], str]] = [
    ("growth", "Who is growing faster?", "high", 1.0, lambda v: f"sales {sgn(v)} in a year", "Sales in the newest quarter against the same quarter a year before."),
    ("profit", "Who keeps more of what it sells?", "high", 1.0, lambda v: f"{'keeps' if v >= 0 else 'loses'} {usd(v)} of every $100 sold",
     "Profit left from each $100 of sales, after every cost, in the newest quarter."),
    ("price", "Who is cheaper for its profit?", "low", 0.5, lambda v: f"{usd(v)} for each $1 of next year's profit",
     "The share price against the profit analysts expect per share (forward P/E)."),
    ("cash", "Who has more cash against its debt?", "high", 0.05, lambda v: f"{usd(v)} of cash for each $1 it owes", "Cash and short-term investments against all debt, newest quarter."),
    ("year", "Whose share did better this year?", "high", 1.0, lambda v: f"{sgn(v)} in 12 months", "The share price now against a year ago (dividends counted)."),
    ("cost", "Who charges less a year?", "low", 0.02, lambda v: f"{usd(v)} a year for each $100 you hold", "The fund's yearly fee. It is taken out of the price little by little."),
    ("calm", "Whose price is calmer?", "low", 0.15, lambda v: f"a normal day moves it {_n(v)}%", "The usual size of one day's move over the last 3 months."),
    ("hope", "Who do analysts expect more from?", "high", 1.0, lambda v: f"average target {sgn(v)} from here", "Analysts' average price target against the price now. Targets are opinions."),
]


COMPANY = ("growth", "profit", "price", "cash", "hope")          # rounds only a company can run (a fund or a coin has no sales)


def race(rows: list[dict], notes: Optional[list[str]] = None, sources: Optional[list[str]] = None) -> dict:
    """rows: one per stock {"t", "name", "size", "v": {round key: value or None}, "kind": "fund", "crypto" or a company}."""
    def runs(r: dict, key: str) -> bool:
        kind = r.get("kind") or "stock"
        return kind == "stock" if key in COMPANY else kind == "fund" if key == "cost" else True
    ts = [r["t"] for r in rows]
    wins = {t: 0 for t in ts}
    rounds, skipped = [], []
    for key, q, want, tie, say, how in ROUNDS:
        if sum(runs(r, key) for r in rows) < 2:
            continue
        vals = [num(r["v"].get(key)) if runs(r, key) else None for r in rows]
        have = [(v, i) for i, v in enumerate(vals) if v is not None]
        if len(have) < 2:
            skipped.append(q)
            continue
        have.sort(key=lambda x: x[0], reverse=want == "high")
        best, second = have[0][0], have[1][0]
        near = tie * max(abs(best), abs(second)) if key == "calm" else tie          # calm: 15% of the bigger one
        win = None if abs(best - second) < near else have[0][1]
        if win is not None:
            wins[ts[win]] += 1
        # the lane starts at 0 (or at the worst loss): places on it are true to the numbers, never stretched
        lo, hi = min(0.0, *[v for v, _ in have]), max(0.0, *[v for v, _ in have])
        span = hi - lo or 1.0
        pos = [None if v is None else round((v - lo) / span if want == "high" else 1 - (v - lo) / span, 3) for v in vals]
        said = [None if v is None else say(v) for v in vals]
        line = (f"{ts[win]} wins: {said[win]}, against " + _and([f"{ts[i]} ({said[i]})" for _, i in have[1:]])) if win is not None else \
            "Too close to call: " + _and([f"{ts[i]} {said[i]}" for _, i in have])
        rounds.append({"key": key, "q": q, "win": win, "pos": pos, "vals": said, "say": line + ".", "how": how, "better": want})
    if not rounds:
        raise ValueError(f"no figure is known for at least two of {', '.join(ts)}: nothing to race")
    top = max(wins.values())
    lead = [t for t in ts if wins[t] == top]
    if len(lead) == 1:
        answer = f"{lead[0]} wins {top} of {plural(len(rounds), 'round')}."
        lost = [r for r in rounds if r["win"] is not None and ts[r["win"]] != lead[0]]
        if lost:
            answer += f" It loses on: {_and([_TOPIC[r['key']] for r in lost])}."
    elif not top:
        answer = f"No clear winner on {plural(len(rounds), 'check')}."
    else:
        answer = f"It's a tie: {_and(lead)} win {plural(top, 'round')} each."
    miss = [f"Not enough data for: {q}" for q in skipped]
    odd = [r["t"] for r in rows if (r.get("kind") or "stock") != "stock"]
    if odd:
        miss.append(f"{_and(odd)}: a fund or a coin has no sales, profit or debt of its own to compare.")
    return _scene("race", " vs ".join(ts), answer, {
        "stocks": [{"t": r["t"], "name": r.get("name") or r["t"], "wins": wins[r["t"]], "size": num(r.get("size"))} for r in rows],
        "rounds": rounds}, tickers=ts, sources=sources,
        notes=[*(notes or []), *miss, "Winning more rounds does not make a share a buy: decide which rounds matter to you."])


_TOPIC = {"growth": "growth", "profit": "profit kept", "price": "price", "cash": "cash against debt", "year": "the last year",
          "cost": "yearly cost", "calm": "calmness", "hope": "analysts' targets"}


# ------------------------------------------------------------------------------------------------ hill
def hill(t: str, cur: str, price: float, low: float, high: float, avg200: Optional[float] = None, targets: Optional[dict] = None,
         paid: Optional[float] = None, sources: Optional[list[str]] = None, last_trade: Optional[str] = None) -> dict:
    low, high = min(low, price), max(high, price)
    if not low > 0 or high <= low:
        raise ValueError(f"no price range known for {t}")
    at = (price - low) / (high - low)
    where = "near the top of" if at >= 0.8 else "near the bottom of" if at <= 0.2 else "in the upper half of" if at >= 0.5 else "in the lower half of"
    off = (price / high - 1) * 100
    marks = [{"k": "low", "label": "Year's low", "p": low, "say": f"The cheapest close in the last 12 months. The price is {sgn((price / low - 1) * 100)} from it."},
             {"k": "high", "label": "Year's high", "p": high, "say": "The price is at its highest close of the last 12 months." if off > -0.05 else
              f"The most expensive close in the last 12 months. The price is {sgn(off)} from it."}]
    if avg200:
        d = (price / avg200 - 1) * 100
        marks.append({"k": "avg", "label": "200-day average", "p": avg200,
                      "say": f"The usual price of the last 200 trading days. Today it is {_n(d)}% {'above' if d >= 0 else 'below'} that."})
    if paid:
        d = (price / paid - 1) * 100
        marks.append({"k": "paid", "label": "You paid", "p": paid, "say": f"Your average buy price. You are {sgn(d)} on it."})
    tg = targets or {}
    mean = num(tg.get("mean"))
    if mean:
        n = f"{int(tg['n'])} analysts" if tg.get("n") else "analysts"
        lo, hi = num(tg.get("low")), num(tg.get("high"))
        wide = f" Their guesses run from {lo:,.2f} to {hi:,.2f}." if lo and hi else ""
        marks.append({"k": "target", "label": "Analysts' target", "p": mean,
                      "say": f"The average guess of {n} for a year from now: {sgn((mean / price - 1) * 100)} from here.{wide}"})
    for m in marks:
        m["p"] = round(m["p"], 4 if m["p"] < 1 else 2)
    ans = f"{t} is {where} its year: {_n(off)}% below its high, {_n((price / low - 1) * 100)}% above its low." if off <= -0.05 else f"{t} is at its highest price of the year."
    return _scene("hill", f"{t}: where is the price?", ans, {
        "ticker": t, "currency": cur, "price": round(price, 4 if price < 1 else 2), "at": round(at, 3), "marks": marks, "last_trade": last_trade},
        tickers=[t], sources=sources, notes=["Low on the hill is not the same as cheap: a price can fall for a good reason."])


# ------------------------------------------------------------------------------------------------ push
def push(m: dict) -> dict:
    """m: `move`'s answer. The parts add up to the day's move exactly."""
    t, tot = m["ticker"], float(m["move_pct"])
    mk = (m.get("market") or {}).get("move_pct") if isinstance(m.get("market"), dict) else None
    sc = (m.get("sector") or {}).get("move_pct") if isinstance(m.get("sector"), dict) else None
    rest, parts = tot, []

    def add(k, label, v, say):
        nonlocal rest
        rest = round(rest - v, 2)
        parts.append({"k": k, "label": label, "v": round(v, 2), "say": say})
    if mk is not None:
        add("market", "The whole market", mk, f"{m.get('market_index') or 'The market'} moved {sgn(mk, 2)}: a push every share felt.")
    if sc is not None:
        add("sector", "Its kind of company", sc - (mk or 0), f"Its sector ({m.get('sector_fund')}) moved {sgn(sc, 2)}: {sgn(sc - (mk or 0), 2)} on top of the market.")
    own = round(rest, 2)
    parts.append({"k": "own", "label": f"{t} itself", "v": own, "say": f"What is left after the others: {sgn(own, 2)} is about {t} alone."})
    big = max(parts, key=lambda p: abs(p["v"]))
    # who did it: only the pushes in the move's own direction; "mostly" is at least 60% of them
    with_it = sorted([p for p in parts if p["v"] and (p["v"] > 0) == (tot > 0)], key=lambda p: -abs(p["v"]))
    name = {"market": "the whole market", "sector": "its sector", "own": f"{t} itself"}
    sure = bool(with_it) and abs(with_it[0]["v"]) >= 0.6 * sum(abs(p["v"]) for p in with_it)
    who = f"mostly {name[big['k']]}" if sure else "partly " + " and partly ".join(name[p["k"]] for p in with_it[:2])
    same = bool(with_it) and big is with_it[0]
    z = m.get("z")
    size = None if z is None else "an ordinary day" if abs(z) < 1 else "a bigger day than usual" if abs(z) < 2 else "a rare day"
    ans = f"{t} moved {sgn(tot, 2)}: {who}." if same and len(parts) > 1 else f"{t} moved {sgn(tot, 2)}."
    if size:
        ans += f" For this share, that is {size}."
    ev = []
    win = m.get("in_window") or {}
    for f in (win.get("sec_filings") or [])[:3]:
        ev.append({"time": str(f.get("accepted_utc") or "")[:16], "text": f"Company filing {f.get('form')}" + (f" ({f['items']})" if f.get("items") else ""), "url": f.get("url")})
    for h in (win.get("headlines") or [])[:4]:
        ev.append({"time": str(h.get("time_utc") or "")[:16], "text": str(h.get("title") or "")[:140], "url": h.get("url"), "by": h.get("publisher")})
    ev = sorted([e for e in ev if e["text"]], key=lambda e: e["time"])
    return _scene("push", f"What pushed {t}?", ans, {
        "ticker": t, "day": m.get("session"), "total": round(tot, 2), "parts": parts, "events": ev,
        "usual": m.get("daily_vol_pct"), "as_big": m.get("as_big_in_prior")}, tickers=[t], sources=m.get("sources"), as_of=m.get("session"),
        notes=["News from the same hours is a clue, not proof." if ev else "Nothing with a time stamp was found in those hours: the cause is not confirmed.",
               m.get("partial") and "The market is still open: this is not the final move.", *(m.get("data_gaps") or [])])


# ------------------------------------------------------------------------------------------------ money
def money(t: str, quarters: list[dict], surprises: Optional[list[dict]] = None, next_day: Optional[str] = None,
          sources: Optional[list[str]] = None) -> dict:
    """quarters: statement_table rows, newest first (the fifth is the same quarter a year earlier)."""
    q = quarters[0] if quarters else {}
    net, op, gross = num(q.get("net_margin_pct")), num(q.get("op_margin_pct")), num(q.get("gross_margin_pct"))
    if net is None:
        raise ValueError(f"no revenue and profit known for {t}'s newest quarter")
    parts, left = [], 100.0
    if gross is not None:
        parts.append({"k": "make", "label": "Making it", "v": round(100 - gross, 1), "say": f"{usd(100 - gross)} goes to making and delivering what it sells."})
        left = gross
    if op is not None:
        parts.append({"k": "run", "label": "Running it", "v": round(left - op, 1),
                      "say": f"{usd(left - op)} goes to " + ("staff, research, marketing and offices." if gross is not None else "all the costs of doing business.")})
        left = op
    other = round(left - net, 1)
    parts.append({"k": "tax", "label": "All its costs", "v": other, "say": f"{usd(other)} goes to all its costs, tax included."} if not parts and other >= 0 else
                 {"k": "tax", "label": "Tax and other", "v": other,
                  "say": f"{usd(other)} goes to tax, interest and other items." if other >= 0 else f"Other income (investments, one-time gains) added {usd(other)}."})
    ago = quarters[4] if len(quarters) > 4 else {}
    was = num(ago.get("net_margin_pct"))
    newest = str(((surprises or [{}])[-1] or {}).get("quarter") or "")[:10]
    late = bool(newest and q.get("period") and newest > str(q["period"])[:10] and
                (dt.date.fromisoformat(newest) - dt.date.fromisoformat(str(q["period"])[:10])).days > 40)
    growth = num(q.get("revenue_growth_pct"))
    ans = f"From every $100 {t} sells, it {'keeps' if net >= 0 else 'loses'} {usd(net)}."
    if was is not None and ago.get("period"):
        ans += f" A year before it {'kept' if was >= 0 else 'lost'} {usd(was)}."
    if growth is not None:
        ans += f" Sales are {sgn(growth)} in a year."
    marks = [{"q": str(s.get("quarter"))[:7], "actual": num(s.get("actual")), "est": num(s.get("estimate")), "pct": num(s.get("surprise_pct"))}
             for s in (surprises or [])[-4:] if num(s.get("actual")) is not None and num(s.get("estimate")) is not None]
    beat = sum(m["actual"] > m["est"] for m in marks)
    return _scene("money", f"{t}: where does each $100 of sales go?", ans, {
        "ticker": t, "period": q.get("period"), "sales": q.get("revenue"), "growth": growth, "net": round(net, 1), "parts": parts,
        "was": None if was is None else {"period": ago.get("period"), "net": round(was, 1)}, "marks": marks,
        "marks_say": f"It did better than analysts expected in {beat} of its last {plural(len(marks), 'report')}." if marks else None,
        "next": next_day}, tickers=[t], sources=sources, as_of=q.get("period"),
        notes=[f"Quarter to {q.get('period')}.", f"A newer quarter ({newest[:7]}) is out, but its full figures are not in the data yet: use `earnings {t}` for it." if late else None, None if gross is not None else "This kind of company does not report the cost of making its product."])


# ------------------------------------------------------------------------------------------------ deals
def deals(res: dict) -> dict:
    """res: `scan`'s answer."""
    dots = []
    for x in res.get("results") or []:
        off, q = num(x.get("off_high_pct")), num(x.get("fundamental_pts"))
        if off is None or q is None:
            continue
        good = [w for w in x.get("why") or [] if "52w high" not in w and "momentum" not in w]
        dots.append({"t": x["ticker"], "name": x.get("name") or x["ticker"], "off": round(max(0.0, -off), 1), "q": q, "size": num(x.get("mcap_b")),
                     "sector": x.get("sector"), "price": x.get("price"), "why": good[:6],
                     "say": f"{x['ticker']} is {_n(max(0.0, -off))}% below its year high. Checks: {', '.join(good[:5]) or 'none passed'}."})
    if not dots:
        raise ValueError("the scan found nothing to draw")
    top = [d["t"] for d in dots[:3]]
    word = {"dip": "good companies that dipped", "value": "lower-priced companies", "momentum": "companies already climbing"}.get(res.get("style"), "steady companies")
    return _scene("deals", "Treasure map", f"From {res.get('scanned')} companies, {_and(top)} came out on top as {word}.", {
        "style": res.get("style"), "scanned": res.get("scanned"), "dots": dots, "q_max": max(5.0, *[d["q"] for d in dots])},
        tickers=[d["t"] for d in dots], as_of=res.get("prices_through"),
        sources=[f"https://finance.yahoo.com/quote/{t}" for t in top],
        notes=["Up = passes more health checks (growth, profit, debt, cash). Right = further below its high.",
               "This is a list to look into, not a list to buy: a share can be down for a good reason."])


# ------------------------------------------------------------------------------------------------ tug (portfolio, market)
def tug(rows: list[dict], title: str, kind: str, unit: str, total: Optional[float], answer: str, notes: Optional[list] = None,
        sources: Optional[list[str]] = None, as_of: Optional[str] = None, tickers: Optional[list[str]] = None) -> dict:
    rows = sorted(rows, key=lambda r: -abs(r["v"]))
    return _scene(kind, title, answer, {"unit": unit, "total": total, "up": [r for r in rows if r["v"] > 0], "down": [r for r in rows if r["v"] < 0],
                                        "flat": [r["t"] for r in rows if r["v"] == 0]}, notes=notes, sources=sources, as_of=as_of, tickers=tickers)


def tug_portfolio(s: dict, as_of: Optional[str] = None) -> dict:
    """s: the portfolio snapshot. Pulls are in dollars per $100 of the portfolio: no amounts of the user's money."""
    base = s["day_change"] / s["day_change_pct"] if s.get("day_change_pct") else s["invested_value"] or 0
    rows = []
    for h in s["holdings"]:
        if h.get("day_change") is None or not base:
            continue
        v = round(h["day_change"] / base * 100, 2)
        rows.append({"t": h["ticker"], "name": h.get("name") or h["ticker"], "v": v,
                     "say": f"{h['ticker']} is {sgn((h.get('day_change_pct') or 0) * 100, 2)} for you today: it {'added' if v >= 0 else 'took'} {usd(v)} for every $100 you have invested."})
    if not rows:
        raise ValueError("no holding has a price move today")
    tot = (s.get("day_change_pct") or 0) * 100
    rest = round(tot - sum(r["v"] for r in rows), 2)
    if abs(rest) >= 0.05:              # the snapshot's day also counts what was sold today: the ropes must add up to it
        rows.append({"t": "Sold today", "name": "Shares sold today", "v": rest,
                     "say": f"What you sold today {'added' if rest >= 0 else 'took'} {usd(rest)} for every $100, up to the moment you sold."})
    big = max(rows, key=lambda r: abs(r["v"]))
    ans = f"Your portfolio is {sgn(tot, 2)} today."
    if big["v"]:
        ans += f" {big['t']} pulled the hardest, {'up' if big['v'] > 0 else 'down'}."
    return tug(rows, "Who pulled your money today?", "tug", "per100", round(tot, 2), ans, as_of=as_of, tickers=[r["t"] for r in rows if r["t"] != "Sold today"],
               notes=["Longer rope = a stronger pull: how much you own times how much it moved."])


def tug_market(moves: dict[str, dict], bench: Optional[float], as_of: Optional[str] = None) -> dict:
    """moves: sector -> {"t": its fund, "pct": today's move}."""
    rows = [{"t": n, "name": x["t"], "v": round(x["pct"], 2), "say": f"{n} companies ({x['t']}) are {sgn(x['pct'], 2)} today."} for n, x in moves.items()]
    if not rows:
        raise ValueError("no sector fund has a price now")
    up = sum(r["v"] > 0 for r in rows)
    ans = (f"The S&P 500 is {sgn(bench, 2)}: " if bench is not None else "") + f"{up} of {len(rows)} parts of the market are up."
    best, worst = max(rows, key=lambda r: r["v"]), min(rows, key=lambda r: r["v"])
    ans += f" Best: {best['t']} ({sgn(best['v'], 2)}). Worst: {worst['t']} ({sgn(worst['v'], 2)})."
    return tug(rows, "Which parts of the market are pulling?", "market", "pct", None if bench is None else round(bench, 2), ans, as_of=as_of,
               sources=["https://finance.yahoo.com/sectors/"], notes=["Each part is one US sector fund. Every rope counts the same here: big sectors move the S&P 500 more."])


# ------------------------------------------------------------------------------------------------ hundred
def hundred(s: dict, as_of: Optional[str] = None) -> dict:
    """The portfolio as 100 coins (largest remainder: they always add up to 100)."""
    tot = s["total_value"]
    if not tot:
        raise ValueError("the portfolio is empty")
    rows = [{"t": h["ticker"], "name": h.get("name") or h["ticker"], "sector": h.get("sector") or "Other", "w": h["value"] / tot * 100} for h in s["holdings"] if h["value"] > 0]
    if s.get("cash_value", 0) > 0:
        rows.append({"t": "Cash", "name": "Cash", "sector": "Cash", "w": s["cash_value"] / tot * 100})
    if not rows:
        raise ValueError("the portfolio is empty")
    rows.sort(key=lambda r: -r["w"])
    scale = 100 / sum(r["w"] for r in rows)          # (a short or negative cash balance: the shares still fill 100)
    exact = [r["w"] * scale for r in rows]
    coins = [int(e) for e in exact]
    for i in sorted(range(len(rows)), key=lambda i: coins[i] - exact[i])[:100 - sum(coins)]:
        coins[i] += 1
    for r, c in zip(rows, coins):
        r["coins"], r["w"] = c, round(r["w"], 1)
        r["say"] = f"{_n(r['w'])}% of your money is in {r['name']}: {plural(c, 'coin')} of 100." if c else f"{r['name']} is under half a coin: {_n(r['w'])}% of your money."
    top = rows[0]
    sec: dict[str, float] = {}
    for r in rows:
        sec[r["sector"]] = sec.get(r["sector"], 0) + r["w"]
    sectors = [{"name": k, "w": round(v, 1)} for k, v in sorted(sec.items(), key=lambda kv: -kv[1])]
    lead = next((x for x in sectors if x["name"] not in ("Cash", "Other")), None)
    ans = f"Of every $100 you have, {usd(top['w'])} is in {top['t']}."
    if lead and lead["name"] != top["sector"] or lead and lead["w"] - top["w"] > 1:
        ans += f" {usd(lead['w'])} is in {lead['name']}."
    return _scene("hundred", "Your money as 100 coins", ans, {"rows": rows, "sectors": sectors,
                  "drop": f"If {top['t']} fell by half, you would lose {usd(top['w'] / 2)} of every $100." if top["t"] != "Cash" else None},
                  tickers=[r["t"] for r in rows if r["t"] != "Cash"], as_of=as_of)


# ------------------------------------------------------------------------------------------------ insiders
def insiders(d: dict) -> dict:
    """d: `insiders`' answer (6 months of open-market trades by the company's own people)."""
    t = d["ticker"]
    x = d.get("insider_trades_6m") or {}
    b, s = x.get("open_market_buys"), x.get("open_market_sales")
    if not isinstance(b, dict) or not isinstance(s, dict):
        raise ValueError(f"no insider trades known for {t}")

    cur = "" if "." in t else "$"          # (US filings are in dollars; elsewhere the currency is not told)

    def side(z, verb):
        n, p, v = int(z.get("count") or 0), int(z.get("people") or 0), num(z.get("value")) or 0
        return {"n": n, "people": p, "value": v, "shown": f"{cur}{z.get('value')}" if n else "0",
                "say": f"{plural(p, 'person', 'people')} inside {t} {verb} {cur}{z.get('value')} in {plural(n, 'trade')} in 6 months." if n else f"Nobody inside {t} {verb} on the open market in 6 months."}
    B, S = side(b, "bought"), side(s, "sold")
    ans = (f"Nobody inside {t} bought or sold on the open market in 6 months." if not B["n"] and not S["n"] else
           f"The people running {t} only sold: {S['shown']} in 6 months." if not B["n"] else
           f"The people running {t} only bought: {B['shown']} in 6 months." if not S["n"] else
           f"The people running {t} bought {B['shown']} and sold {S['shown']} in 6 months.")
    up, down = d.get("top_funds_adding"), d.get("top_funds_cutting")
    return _scene("insiders", f"{t}: are its own people buying?", ans, {
        "ticker": t, "buy": B, "sell": S, "top": [str(z)[:80] for z in (x.get("largest_buys") or []) + (x.get("largest_sales") or [])][:4],
        "funds": {"up": up, "down": down, "say": f"Of its biggest funds, {up} added shares and {down} cut in their last report."} if up is not None and down is not None else None},
        tickers=[t], sources=d.get("sources"),
        notes=["Selling is weak news: people sell to pay tax, buy a house or on a plan set long ago. Buying with their own money says more."])


# ------------------------------------------------------------------------------------------------ clock
def clock(r: dict, t: str) -> dict:
    """r: timing.timing()'s answer. A share of days is never shown without what pure chance gives."""
    v = (r.get("verdict") or {}).get("level")
    if v == "insufficient" or not r.get("slots"):
        raise ValueError(f"not enough intraday history for {t}")
    slots = [{"time": s["start"] if "start" in s else s.get("label"), "low": round((s.get("low_share") or 0) * 100, 1),
              "chance": round((s.get("low_chance") or 0) * 100, 1)} for s in r["slots"]]
    for s in slots:
        s["say"] = f"From {s['time']}: the day's lowest price fell here on {_n(s['low'])}% of days. Pure chance gives {_n(s['chance'])}%."
    h = r["headline"]
    if v == "tendency":
        ans = f"There is a tendency: {t}'s lowest price of the day was between {h['start']} and {h['end']} on {_n(h['share'] * 100)}% of days (chance: {_n(h['chance'] * 100)}%)."
    else:
        ans = f"No. {t} has no reliable cheap time of day: what you see is what chance gives."
    return _scene("clock", f"{t}: is there a best time to buy?", ans, {
        "ticker": t, "level": v, "days": r.get("days"), "slots": slots, "tz": r.get("timezone"),
        "win": {"start": h["start"], "end": h["end"]} if v == "tendency" else None}, tickers=[t], as_of=r.get("to"),
        sources=[f"https://finance.yahoo.com/quote/{t}/chart"],
        notes=["The outline is what a price with no habits would do. Only a bar clearly past its outline means something."])


# ------------------------------------------------------------------------------------------------ reading the data
def _year(px, div: float = 1.0) -> dict:
    """From two years of daily closes: 12-month return, the usual day's move, the year's range and the 200-day average."""
    px = px.dropna()
    if len(px) < 30:
        return {}
    y = px.iloc[-252:]
    return {"year": float(px.iloc[-1] / px.iloc[-253] - 1) * 100 if len(px) > 252 else None,
            "calm": float(px.pct_change().iloc[-63:].std()) * 100, "low": float(y.min()) / div, "high": float(y.max()) / div,
            "avg200": float(px.iloc[-200:].mean()) / div if len(px) >= 200 else None}


def _race(tickers: list[str]) -> tuple[dict, dict]:
    from .prices import confirmed_upside, drop_bad_prints
    from .tools import compare as cmp
    from .tools.yahoo import _closes_2y
    if len(tickers) < 2:
        from .tools.peers import find_peers
        tickers = list(dict.fromkeys([*tickers, *find_peers(tickers[0])["peers"][:2]]))
    tickers = tickers[:4]
    with ThreadPoolExecutor(len(tickers) + 1) as ex:
        px_f = ex.submit(_closes_2y, tickers)
        data = dict(zip(tickers, ex.map(cmp._fetch, tickers)))
        px = px_f.result()
    rows, fin = [], []
    for t in tickers:
        i, q = data[t].get("info") or {}, ((data[t].get("q") or [{}])[0] or {})
        y = _year(drop_bad_prints(px[t].dropna())) if t in px else {}
        cash, debt = num(q.get("cash")), num(q.get("debt"))
        bank = i.get("sector") == "Financial Services"
        if bank:
            fin.append(t)
        pct = lambda k: None if num(i.get(k)) is None else num(i.get(k)) * 100  # noqa: E731
        pe, up = num(i.get("forwardPE")), confirmed_upside(i)
        kind = {"ETF": "fund", "MUTUALFUND": "fund", "CRYPTOCURRENCY": "crypto"}.get(str(i.get("quoteType")), "stock")
        rows.append({"t": t, "name": i.get("shortName") or t, "size": i.get("marketCap"), "kind": kind, "v": {
            "cost": num(i.get("netExpenseRatio")),
            "growth": num(q.get("revenue_growth_pct")) if q.get("revenue_growth_pct") is not None else pct("revenueGrowth"),
            "profit": num(q.get("net_margin_pct")) if q.get("net_margin_pct") is not None else pct("profitMargins"),
            "price": pe if pe and pe > 0 else None, "cash": cash / debt if cash is not None and debt and not bank else None,
            "year": y.get("year"), "calm": y.get("calm"), "hope": None if up is None else up * 100}})
    c = cmp.compare(tickers, fetch=lambda t: data[t])
    notes = [*(c.get("flags") or [])]
    if fin:
        notes.append(f"{_and(fin)}: a bank or financial firm, so its cash and debt are not compared.")
    for r in rows:
        if r["v"]["price"] is None and r["kind"] == "stock":
            notes.append(f"{r['t']}: no profit expected next year, or no estimate, so it sits out the price round.")
    return race(rows, notes, c["sources"]), {"table": c["table"], "currencies": c["currencies"]}


def _hill(t: str) -> dict:
    from .prices import drop_bad_prints, unit_fix
    from .tools import fresh
    from .tools.__main__ import _portfolio
    from .tools.yahoo import _closes_2y, _info, _minor_div
    q = fresh.quote([t])["quotes"].get(t)
    if not q or not q.get("price"):
        raise ValueError(f"no live price for {t}")
    try:
        i = _info(t)
    except Exception:
        i = {}
    div = _minor_div(i.get("currency"))
    df = _closes_2y([t])
    y = _year(drop_bad_prints(df[t].dropna()), div) if t in df else {}
    if not y:
        raise ValueError(f"no year of prices for {t}")
    price = float(q["price"])
    # (a target in the other unit, agorot for shekels or pence for pounds, is brought to the price's unit)
    tg = {k: unit_fix(v / div, price) for k, f in (("mean", "targetMeanPrice"), ("low", "targetLowPrice"), ("high", "targetHighPrice")) if (v := num(i.get(f)))}
    if tg:
        tg["n"] = num(i.get("numberOfAnalystOpinions"))
    try:
        p = _portfolio()
        paid = next((h["avg_cost"] for h in p.snapshot()["holdings"] if h["ticker"] == t), None)
    except Exception:
        paid = None
    return hill(t, q.get("currency") or "USD", price, y["low"], y["high"], y.get("avg200"), tg, paid, [f"https://finance.yahoo.com/quote/{t}"], q.get("last_trade"))


def _market() -> dict:
    from . import sector
    from .tools import fresh
    tb = sector.table()
    fund = {n: x["etf"] for n, x in tb["sectors"].items() if n != "Crypto" and x.get("etf") and x["etf"] != tb["benchmark"]}
    r = fresh.quote([tb["benchmark"], *dict.fromkeys(fund.values())])
    q = r["quotes"]
    seen: set[str] = set()
    moves = {}
    for n, e in fund.items():
        c = (q.get(e) or {}).get("change_pct")
        if c is not None and e not in seen:
            seen.add(e)
            moves[n] = {"t": e, "pct": c}
    return tug_market(moves, (q.get(tb["benchmark"]) or {}).get("change_pct"), r["as_of"])


def draw(kind: str, args: list[str], date: Optional[str] = None, universe: Optional[str] = None) -> tuple[dict, dict]:
    """Reads the live data for one picture. Returns (picture, extra figures for the advisor only)."""
    from .tools import __main__ as m, yahoo
    if kind not in KINDS:
        raise ValueError(f"picture kinds: {', '.join(KINDS)}")
    if kind in ("race", "hill", "push", "money", "insiders", "clock") and not args:
        raise ValueError(f"picture {kind} needs a ticker")
    t = args[0] if args else ""
    now = dt.datetime.now().strftime("%Y-%m-%d %H:%M")
    if kind == "race":
        return _race(args)
    if kind == "hill":
        return _hill(t), {}
    if kind == "push":
        from .tools import move
        return push(move.explain(t, date)), {}
    if kind == "money":
        f = yahoo.financials(t)
        q = f.get("quarterly") if isinstance(f.get("quarterly"), list) else []
        nx = f.get("next_earnings") or {}
        return money(t, q, f.get("eps_surprises"), nx.get("date"), f.get("sources")), {"quarters": q[:5], "next_earnings": nx}
    if kind == "deals":
        from .settings import get_settings
        from .tools import scan
        st = get_settings(m._db())
        return deals(scan.run(universe or st["scans"]["default_universe"], (args or ["dip"])[0].lower(), 12, st["profile"]["avoid_sectors"])), {}
    if kind == "tug":
        return tug_portfolio(m._portfolio().snapshot(), now), {}
    if kind == "hundred":
        return hundred(m._portfolio().snapshot(), now), {}
    if kind == "market":
        return _market(), {}
    if kind == "insiders":
        return insiders(yahoo.insiders(t)), {}
    from . import timing
    return clock(timing.timing(t, "1h"), t), {}


# ------------------------------------------------------------------------------------------------ saved pictures
class Pictures:
    def __init__(self, db: DB):
        self.db = db

    def add(self, scene: dict, run: Optional[str] = None) -> int:
        with self.db.tx() as c:
            pid = int(c.execute("INSERT INTO pictures(run, body) VALUES(?,?)", (run, json.dumps(scene))).lastrowid)
            c.execute("DELETE FROM pictures WHERE id <= ?", (pid - KEEP,))
        return pid

    def get(self, pid: int) -> Optional[dict]:
        r = self.db.one("SELECT body FROM pictures WHERE id=?", (pid,))
        return json.loads(r["body"]) if r else None

    def of_run(self, run: str) -> list[int]:
        return [r["id"] for r in self.db.all("SELECT id FROM pictures WHERE run=? ORDER BY id", (run,))]

    def embed(self, body: dict) -> dict:
        """A report names its pictures by id; the pictures themselves are copied in here. Whatever the AI wrote as a
        picture itself is dropped: a picture's numbers only ever come from this module."""
        body.pop("scenes", None)
        ids = body.pop("pictures", None)
        if ids is None:
            return body
        if not isinstance(ids, list) or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids) or len(ids) > 4:
            raise ValueError('"pictures" is a list of at most 4 picture ids (numbers `picture` printed)')
        got = []
        for i in dict.fromkeys(ids):
            s = self.get(i)
            if s is None:
                raise ValueError(f"there is no picture {i}: run `picture` and use the id it prints")
            got.append(s)
        if got:
            body["scenes"] = got
        return body
