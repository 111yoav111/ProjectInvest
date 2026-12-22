"""The compact `brief`: one call holds everything a scan needs, in short keys, rounded, without the fields no report
uses and without the reading notes (the skill says how to read them once). Tables are rows under a `cols` line.
Signals print {l, k, asof}; a "none" prints only its k.

Keys: q quote · chk must-check lines · co company · fin financials · street analysts + signals · tape price + signals
· ins insiders + signal · gov government · health/flags SEC signals · news · peers · votes · web what is left for the
web · src sources per section (ids as in the report).
"""
from __future__ import annotations

from typing import Any, Optional

from .signals import compact

FIN_COLS = "period,rev,rev_g%,gm%,om%,ni,eps,fcf"
PEER_COLS = "t,mcap,3m%,1y%,off_hi%,rev_g%,om%,fpe,upside%"


def _err(b: Any) -> Optional[dict]:
    if not isinstance(b, dict):
        return {"err": "no data"}
    return {"err": str(b["error"])[:120]} if b.get("error") else None


def _src(b: Any) -> list[str]:
    s = b.get("sources") or b.get("src") or [] if isinstance(b, dict) else []
    return [s] if isinstance(s, str) else [x for x in s if x]


def quote(q: Any) -> dict:
    if _err(q):
        return _err(q)
    out = {"p": q.get("price"), "cur": q.get("currency"), "chg%": q.get("change_pct"), "at": q.get("last_trade"),
           "mkt": q.get("market")}
    if q.get("read_as"):
        out["last_close"] = 1
    e = q.get("extended")
    if e:
        out["ext"] = {"s": e.get("session"), "p": e.get("price"), "chg%": e.get("change_vs_close_pct"), "at": e.get("time")}
    return out


def company(c: Any) -> dict:
    if _err(c):
        return _err(c)
    v, p, g, b = (c.get(k) or {} for k in ("valuation", "profitability_pct", "growth_yoy_pct", "balance"))
    return {"name": c.get("name"), "type": c.get("type") if c.get("type") != "EQUITY" else None, "sec": c.get("sector"),
            "ind": c.get("industry"), "ctry": c.get("country"), "cur": c.get("currency"),
            "fin_cur": c.get("fin_currency") if c.get("fin_currency") != c.get("currency") else None, "fund": c.get("fund"), "mcap": c.get("market_cap"),
            "pe": v.get("pe_ttm"), "fpe": v.get("pe_fwd"), "peg": v.get("peg"), "ps": v.get("ps"), "ev_ebitda": v.get("ev_ebitda"),
            "gm%": p.get("gross_margin"), "om%": p.get("op_margin"), "nm%": p.get("net_margin"), "roe%": p.get("roe"),
            "rev_g%": g.get("revenue"), "eps_g%": g.get("earnings"), "cash": b.get("cash"), "debt": b.get("debt"),
            "de": b.get("debt_to_equity"), "div%": c.get("dividend_yield_pct"), "beta": c.get("beta"),
            "about": (c.get("about") or "")[:220] or None}


def _fin_rows(rows: Any, n: int) -> Any:
    if not isinstance(rows, list):
        return None
    return [[r.get("period"), r.get("revenue"), r.get("revenue_growth_pct"), r.get("gross_margin_pct"), r.get("op_margin_pct"),
             r.get("net_income"), r.get("eps"), r.get("free_cash_flow")] for r in rows[:n]]


def financials(f: Any) -> dict:
    if _err(f):
        return _err(f)
    out: dict[str, Any] = {"cols": FIN_COLS, "q": _fin_rows(f.get("quarterly"), 4), "y": _fin_rows(f.get("annual"), 3)}
    q0 = (f.get("quarterly") or [{}])[0] if isinstance(f.get("quarterly"), list) else {}
    if q0:
        out["cash_debt"] = [q0.get("cash"), q0.get("debt")]
    if f.get("eps_surprises"):
        out["surprise"] = [[x.get("quarter"), x.get("actual"), x.get("estimate"), x.get("surprise_pct")] for x in f["eps_surprises"]]
    ne = f.get("next_earnings") or {}
    if ne.get("date"):
        out["next"] = {"d": ne["date"], "eps": ne.get("eps_est"), "rev": ne.get("revenue_est")}
    if f.get("eps_growth_est_pct"):
        out["eps_g_est%"] = f["eps_growth_est_pct"]
    return out


def street(r: Any, s: Any) -> dict:
    out: dict[str, Any] = _err(r) or {}
    if not out:
        n = r.get("analysts_now") or {}
        out = {"buy%": r.get("share_buy_pct"), "mix": "/".join(str(n.get(k, 0)) for k in ("strongBuy", "buy", "hold", "sell", "strongSell")) if n else None,
               "buys_3m_ago": r.get("buy_count_3m_ago")}
        t = r.get("price_target") or {}
        if t:
            out["tgt"] = {"mean": t.get("mean"), "lo": t.get("low"), "hi": t.get("high"), "up%": t.get("upside_to_mean_pct"), "n": t.get("n_analysts")}
        a = r.get("recent_actions") or {}
        if a:
            out["acts_120d"] = {k: a.get(k) for k in ("upgrades", "downgrades", "initiations", "targets_raised", "targets_lowered")}
            out["last"] = [[x.get("date"), x.get("firm"), x.get("grade"), x.get("action"), x.get("target")] for x in (a.get("latest") or [])[:4]]
    if isinstance(s, dict) and not s.get("error"):
        out.update({"rev": compact(s.get("rev")), "disp": compact(s.get("disp"))})
    else:
        out["sig_err"] = (s or {}).get("error", "no data")[:120] if isinstance(s, dict) else "no data"
    return out


def tape(t: Any) -> dict:
    if _err(t):
        return _err(t)
    px = t.get("px") or {}
    rp = px.get("ret_pct") or {}
    out: dict[str, Any] = {}
    if px and not px.get("error"):
        out["px"] = {"1w%": rp.get("1w"), "1m%": rp.get("1m"), "3m%": rp.get("3m"), "1y%": rp.get("1y"),
                     "off_hi%": px.get("off_52w_high_pct"), "vs200d%": px.get("vs_200d_avg_pct"), "rsi": px.get("rsi14"),
                     "vol%": px.get("volatility_ann_pct"), "dd1y%": px.get("max_drawdown_1y_pct"), "vs_mkt1y": px.get("vs_market_1y_pct")}
    out.update({"trend": compact(t.get("trend")), "earn": compact(t.get("earn")), "si": compact(t.get("si")), "vs": t.get("sector")})
    return out


def insiders(i: Any) -> dict:
    if _err(i):
        return {**_err(i), "sig": compact((i or {}).get("sig"))} if isinstance(i, dict) else _err(i)
    t = i.get("insider_trades_6m") or {}
    out: dict[str, Any] = {}
    if t:
        b, s = t.get("open_market_buys") or {}, t.get("open_market_sales") or {}
        out["buys_6m"] = [b.get("count"), b.get("people"), b.get("value")]
        out["sells_6m"] = [s.get("count"), s.get("people"), s.get("value")]
        out["cols"] = "count,people,value"
        if t.get("buyers"):
            out["buyers"] = t["buyers"][:3]
        if t.get("largest_sales"):
            out["top_sales"] = t["largest_sales"][:3]
    o = i.get("ownership_pct") or {}
    if o:
        out["own%"] = {"ins": o.get("insiders"), "inst": o.get("institutions")}
    if i.get("top_funds_13f"):
        out["funds"] = [[f.get("holder"), f.get("pct_held"), f.get("change_pct"), f.get("reported")] for f in i["top_funds_13f"][:5]]
        out["funds_cols"] = "holder,pct,chg%,reported"
        out["funds_add_cut"] = [i.get("top_funds_adding"), i.get("top_funds_cutting")]
    out["sig"] = compact(i.get("sig"))
    return out


def government(g: Any, lens: dict) -> dict:
    out: dict[str, Any] = {"home": lens.get("home")}
    if _err(g):
        out.update(_err(g))
    elif g.get("skipped"):
        out["us_contracts"] = g["skipped"]
    else:
        out["us_fy"] = [[y.get("fiscal_year"), y.get("obligated"), 1 if y.get("partial_year") else None] for y in g.get("by_fiscal_year") or []]
        out["chg%"] = g.get("last_full_year_change_pct")
        out["matched"] = (g.get("matched_recipients") or [])[:3]
        out["awards"] = [[a.get("date"), a.get("agency"), a.get("amount"), a.get("what")] for a in (g.get("largest_awards_active_last_2y") or [])[:3]]
    return out


def news(n: Any) -> Any:
    if _err(n):
        return _err(n)
    return [[h.get("date"), h.get("publisher"), h.get("title"), h.get("url")] for h in (n.get("headlines") or [])[:5]]


def peers(p: Any) -> dict:
    if _err(p):
        return _err(p)
    rows = [[x.get("ticker"), f"{x['mcap_b']}B" if x.get("mcap_b") else None, x.get("ret_3m_pct"), x.get("ret_1y_pct"), x.get("off_high_pct"), x.get("rev_growth_pct"),
             x.get("op_margin_pct"), x.get("pe_fwd"), x.get("analyst_upside_pct")] for x in p.get("table") or []]
    return {"cols": PEER_COLS, "rows": rows, "lead": p.get("leaders"), "ind": p.get("industry"), "none": p.get("no_peers"),
            "yours": {k: v for k, v in (("added", p.get("user_added")), ("removed", p.get("user_removed"))) if v} or None}


def sec_block(h: Any, keys: tuple[str, ...]) -> dict:
    if not isinstance(h, dict):
        return {"err": "no data"}
    if h.get("error"):
        return {"err": str(h["error"])[:120]}
    out = {k: compact(h.get(k)) for k in keys}
    for k in ("fy", "fcf", "unread"):
        if h.get(k):
            out[k] = h[k]
    return out


def brief(full: dict, web: list[str]) -> dict:
    """The full brief (each tool's own output) -> the compact one the advisor reads."""
    st = full.get("as_of") or {}
    q = full.get("quote")
    out: dict[str, Any] = {
        "asof": f"{st.get('today')} {st.get('time_new_york')} ET, {st.get('us_market_text')}",
        "t": full.get("ticker"), "q": quote(q), "chk": (full.get("freshness") or {}).get("must_check") or None,
        "co": company(full.get("company")),
    }
    if "financials" in full:
        out["fin"] = financials(full["financials"])
    if "ratings" in full or "street" in full:
        out["street"] = street(full.get("ratings"), full.get("street"))
    if "tape" in full:
        out["tape"] = tape(full["tape"])
    if "insiders" in full:
        out["ins"] = insiders(full["insiders"])
    if "gov_contracts" in full:
        out["gov"] = government(full["gov_contracts"], full.get("gov_lens") or {})
    if "health" in full:
        out["health"] = sec_block(full["health"], ("dil", "qual", "solv"))
    if "redflags" in full:
        out["flags"] = sec_block(full["redflags"], ("red", "offer", "lockup"))
    if "news" in full:
        out["news"] = news(full["news"])
    if "peers" in full:
        out["peers"] = peers(full["peers"])
    out["votes"] = full.get("votes")
    out["web"] = web
    src = {"company": _src(full.get("company"))[:1] + _src(full.get("financials"))[:1],
           "street": _src(full.get("ratings"))[:1], "price": _src(full.get("tape"))[:3],
           "insiders": _src(full.get("insiders"))[-1:] + ([((full.get("insiders") or {}).get("sig") or {}).get("src")]
                                                          if isinstance((full.get("insiders") or {}).get("sig"), dict) else []),
           "government": _src(full.get("gov_contracts"))[:1],
           "health": _src(full.get("health"))[:2] + _src(full.get("redflags"))[:3],
           "competitors": _src(full.get("peers"))[:1]}
    out["src"] = {k: [x for x in dict.fromkeys(v) if x] for k, v in src.items() if any(v)}
    return out
