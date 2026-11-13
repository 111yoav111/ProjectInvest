"""The algorithm. Pure numpy, no I/O, deterministic for a given seed.

Question: "at what time of day is this stock usually at its lowest price?"

What makes the answer trustworthy:

1. **Chance baseline that keeps the volatility clock.** Prices swing most right
   after the open, so both the day's low AND the day's high land there far more
   often than in a quiet midday hour. A naive count would call the open "the
   cheap hour" for every stock. The baseline here replays each real day with the
   same bar sizes at the same times but a random direction for every bar (sign
   flips). It reproduces "lows cluster where volatility is" exactly, so only a
   real *directional* habit (the price tends to dip at that time) beats it.
2. **Multiple-testing correction.** Looking at every window finds a "best" one
   by luck. The p-value compares the best window with the best window of each
   simulated no-pattern history (max-statistic), so it is corrected for the search.
3. **Out-of-sample check.** The window is chosen on the older 60% of days and
   tested on the newest 40%, which it has never seen.

A window is called a tendency only if it passes 2 AND 3.

Port: web/src/local/timing.ts is a line-by-line TypeScript port (phone app).
Keep them in sync; tests/fixture.json pins both to the same numbers.
"""
from __future__ import annotations

from typing import Any, Optional, Sequence

import numpy as np

VERSION = "1.1.0"
MIN_DAYS = 20
WINDOW_MINUTES = (60, 90, 120, 180)      # candidate window lengths
TRAIN_SHARE = 0.6
P_STRONG, P_WEAK, P_HOLDOUT = 0.05, 0.10, 0.10
MIN_EXCESS = 0.05        # a window must beat chance by 5 points of days to matter in practice
COMMON_MINUTES = 120     # "the low is usually between 12:00 and 14:00": a two-hour answer


def _label(m: int) -> str:
    return f"{int(m) // 60:02d}:{int(m) % 60:02d}"


def _tie(x: np.ndarray) -> np.ndarray:
    """Equal prices must compare equal: the same low hit twice (common with cent ticks) goes to the
    FIRST bar in both implementations, instead of to whichever float sum came out a hair lower."""
    return np.round(x, 10)


def _windows(slot_starts: np.ndarray, close_min: int) -> list[tuple[int, int]]:
    """All contiguous slot ranges [a, b) whose length matches a candidate duration
    (and is shorter than the whole session)."""
    S = len(slot_starts)
    ends = np.append(slot_starts[1:], close_min)
    out = []
    for a in range(S):
        for b in range(a + 1, S + 1):
            if b - a == S:
                continue
            if int(ends[b - 1] - slot_starts[a]) in WINDOW_MINUTES:
                out.append((a, b))
    if not out:                                  # unusual bar sizes: fall back to every 1..S/2-slot window
        out = [(a, a + w) for w in range(1, max(2, S // 2 + 1)) for a in range(S - w + 1)]
    return out


def _paths(o, h, l, c, signs=None):
    """Log levels relative to the day's open. Returns (bar_open, bar_low, bar_high, bar_close),
    each (..., D, S). `signs` (..., D, S) of +-1 mirrors bars (the no-pattern baseline)."""
    lo, hi, r = np.log(l / o), np.log(h / o), np.log(c / o)
    gap = np.zeros_like(r)
    gap[..., 1:] = np.log(o[..., 1:] / c[..., :-1])
    if signs is None:
        step, lo_s, hi_s = r + 0.0, lo, hi
        g = gap
    else:
        step = signs * r
        g = signs * gap
        lo_s = np.where(signs > 0, lo, -hi)
        hi_s = np.where(signs > 0, hi, -lo)
    start = np.cumsum(g, axis=-1) + np.cumsum(step, axis=-1) - step      # level when the bar opens
    return start, start + lo_s, start + hi_s, start + step


def _win_counts(slot_idx: np.ndarray, wins: list[tuple[int, int]], S: int) -> np.ndarray:
    """slot_idx (..., D) -> counts (..., W): days whose extreme fell inside each window."""
    onehot = (slot_idx[..., None] == np.arange(S)).sum(axis=-2)          # (..., S)
    cs = np.concatenate([np.zeros(onehot.shape[:-1] + (1,), dtype=onehot.dtype), np.cumsum(onehot, axis=-1)], axis=-1)
    a = np.array([w[0] for w in wins]); b = np.array([w[1] for w in wins])
    return cs[..., b] - cs[..., a]


def _z(obs: np.ndarray, sim: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    mu = sim.mean(axis=0)
    sd = np.maximum(sim.std(axis=0), 1e-9)
    return (obs - mu) / sd, (sim - mu) / sd, mu, sd


def _r(x: Any, nd: int = 4) -> Any:
    if x is None:
        return None
    x = float(x)
    return None if not np.isfinite(x) else round(x, nd)


def analyze(open_: Sequence, high: Sequence, low: Sequence, close: Sequence, *, dates: Sequence[str],
            slot_starts: Sequence[int], close_min: int, today: Optional[dict] = None,
            n_sims: int = 2000, seed: int = 7, recent_days: int = 40) -> dict:
    """Arrays are (days, slots): one row per FULL trading day, oldest first; one column per bar.
    slot_starts: minutes after local midnight when each bar starts (570 = 09:30). close_min: session end.
    today: optional {"date", "open": [...], "low": [...], "high": [...], "close": [...]} for the unfinished day."""
    o, h, l, c = (np.asarray(x, dtype=float) for x in (open_, high, low, close))
    if o.ndim != 2 or not (o.shape == h.shape == l.shape == c.shape):
        raise ValueError("open/high/low/close must be 2-D arrays of the same shape (days, slots)")
    D, S = o.shape
    starts = np.asarray(slot_starts, dtype=int)
    if len(starts) != S or len(dates) != D:
        raise ValueError("slot_starts must have one entry per slot and dates one per day")
    if not (np.isfinite([o, h, l, c]).all() and (l > 0).all()):
        raise ValueError("prices must be finite and positive")
    h = np.maximum.reduce([h, o, c]); l = np.minimum.reduce([l, o, c])       # repair inconsistent bars
    ends = np.append(starts[1:], close_min)
    labels = [_label(m) for m in starts]
    base = {"version": VERSION, "days": D, "n_slots": S, "slot_minutes": int(starts[1] - starts[0]) if S > 1 else None,
            "from": str(dates[0]) if D else None, "to": str(dates[-1]) if D else None,
            "labels": labels, "close_label": _label(close_min if close_min < 1440 else 0)}
    if D < MIN_DAYS or S < 3:
        return {**base, "verdict": {"level": "insufficient", "reason": f"need at least {MIN_DAYS} full trading days, got {D}"}}

    rng = np.random.default_rng(seed)
    wins = _windows(starts, int(close_min))
    W = len(wins)

    # ---------------------------------------------------------------- what happened
    bo, bl, bh, bc = _paths(o, h, l, c)
    low_slot = _tie(bl).argmin(axis=1)
    high_slot = _tie(bh).argmax(axis=1)
    day_avg = bc.mean(axis=1, keepdims=True)
    rel = bo - day_avg                                   # entry price at each slot vs the day's average (log)
    obs_low = _win_counts(low_slot, wins, S)
    obs_high = _win_counts(high_slot, wins, S)
    rel_mean = rel.mean(axis=0)
    rel_se = np.maximum(rel.std(axis=0, ddof=1) / np.sqrt(D), 1e-12)
    obs_t = rel_mean / rel_se

    # ---------------------------------------------------------------- no-pattern baseline (sign flips)
    sim_low = np.empty((n_sims, D), dtype=np.int16)
    sim_high = np.empty((n_sims, D), dtype=np.int16)
    sim_tmin = np.empty(n_sims)
    # Per-bar pieces once; each chunk of replays only flips their signs. Chunks run on threads
    # (numpy releases the GIL). The random signs are drawn in order on this thread, in chunks
    # that are a multiple of 4 replays, so the stream (and every number) is the same as one big draw.
    LO, HI, R = np.log(l / o), np.log(h / o), np.log(c / o)
    GAP = np.zeros_like(R)
    GAP[:, 1:] = np.log(o[:, 1:] / c[:, :-1])
    NHI, NLO = -HI, -LO
    chunk = max(4, min(n_sims, 250_000 // max(1, D * S)) // 4 * 4)

    def _sim(i: int, signs: np.ndarray) -> None:
        k = signs.shape[0]
        pos = signs > 0
        step = signs * R
        start = np.cumsum(signs * GAP, axis=-1)
        start += np.cumsum(step, axis=-1)
        start -= step
        sim_low[i:i + k] = _tie(start + np.where(pos, LO, NHI)).argmin(axis=2)
        sim_high[i:i + k] = _tie(start + np.where(pos, HI, NLO)).argmax(axis=2)
        srel = start - (start + step).mean(axis=2, keepdims=True)
        sim_tmin[i:i + k] = (srel.mean(axis=1) / np.maximum(srel.std(axis=1, ddof=1) / np.sqrt(D), 1e-12)).min(axis=1)

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(4) as ex:
        futs = [ex.submit(_sim, i, rng.integers(0, 2, size=(min(chunk, n_sims - i), D, S), dtype=np.int8) * 2 - 1)
                for i in range(0, n_sims, chunk)]
        for f in futs:
            f.result()

    def window_test(day_idx: np.ndarray, which: str):
        """z of every window on a subset of days, with the search-corrected p of the best one."""
        obs = _win_counts((low_slot if which == "low" else high_slot)[day_idx], wins, S).astype(float)
        sim = _win_counts((sim_low if which == "low" else sim_high)[:, day_idx], wins, S).astype(float)
        z, zs, mu, _ = _z(obs, sim)
        best = int(np.argmax(z))
        p_corr = float((1 + (zs.max(axis=1) >= z[best] - 1e-12).sum()) / (n_sims + 1))
        return obs, sim, z, mu, best, p_corr

    all_days = np.arange(D)
    obs_l, sim_l, z_l, mu_l, best_l, p_low = window_test(all_days, "low")
    _, _, z_h, mu_h, best_h, p_high = window_test(all_days, "high")
    # The plain answer to "when is the low usually?": the busiest window of ~two hours.
    mins = np.array([int(ends[b - 1] - starts[a]) for a, b in wins])
    pick = mins[np.argmin(np.abs(mins - COMMON_MINUTES))]
    common = int(np.argmax(np.where(mins == pick, obs_l, -1)))

    def win_dict(w: int, obs_cnt: np.ndarray, mu: np.ndarray, n: int, p: Optional[float] = None, z: Optional[np.ndarray] = None) -> dict:
        a, b = wins[w]
        d = {"start": labels[a], "end": _label(ends[b - 1] if ends[b - 1] < 1440 else 0), "slot_from": int(a), "slot_to": int(b),
             "minutes": int(ends[b - 1] - starts[a]),
             "share": _r(obs_cnt[w] / n), "count": int(obs_cnt[w]), "days": int(n), "chance": _r(mu[w] / n),
             "excess": _r((obs_cnt[w] - mu[w]) / n)}
        if z is not None:
            d["z"] = _r(z[w], 2)
        if p is not None:
            d["p"] = _r(p)
        return d

    headline = win_dict(best_l, obs_l, mu_l, D, p_low, z_l)
    headline["high_share"] = _r(obs_high[best_l] / D)                # how often the HIGH was in the same window
    headline["high_chance"] = _r(mu_h[best_l] / D)
    most_common = win_dict(common, obs_l, mu_l, D, None, z_l)
    most_common["high_share"] = _r(obs_high[common] / D)
    # uncorrected p for the most common window (a single, pre-named question: "is it above chance?")
    most_common["p_single"] = _r((1 + (sim_l[:, common] >= obs_l[common]).sum()) / (n_sims + 1))

    # ---------------------------------------------------------------- out-of-sample: choose on old days, test on new
    n_tr = int(round(D * TRAIN_SHARE))
    tr, te = all_days[:n_tr], all_days[n_tr:]
    hold: dict[str, Any] = {"train_days": int(len(tr)), "test_days": int(len(te))}
    if len(te) >= 8:
        _, _, z_tr, _, best_tr, _ = window_test(tr, "low")
        obs_te = _win_counts(low_slot[te], wins, S).astype(float)
        sim_te = _win_counts(sim_low[:, te], wins, S).astype(float)
        p_te = float((1 + (sim_te[:, best_tr] >= obs_te[best_tr]).sum()) / (n_sims + 1))
        mu_te = sim_te.mean(axis=0)
        hold.update(window=win_dict(best_tr, obs_te, mu_te, len(te), p_te),
                    same_as_headline=bool(max(wins[best_tr][0], wins[best_l][0]) < min(wins[best_tr][1], wins[best_l][1])),
                    headline_in_test=win_dict(best_l, obs_te, mu_te, len(te)))
        # entry-price rule: cheapest slot on the old days, measured on the new days
        s_tr = int(np.argmin(rel[tr].mean(axis=0)))
        x = rel[te][:, s_tr]
        hold["entry"] = {"slot": labels[s_tr], "vs_day_avg_pct": _r(np.expm1(x.mean()) * 100, 3),
                         "cheaper_share": _r((x < 0).mean()),
                         "t": _r(x.mean() / max(x.std(ddof=1) / np.sqrt(len(x)), 1e-12), 2)}
    half = D // 2
    halves = [{"from": str(dates[i0]), "to": str(dates[i1 - 1]), "share": _r(np.isin(low_slot[i0:i1], np.arange(*wins[best_l])).mean())}
              for i0, i1 in ((0, half), (half, D))]

    # ---------------------------------------------------------------- entry price by time of day
    s_min = int(np.argmin(obs_t))
    p_entry = float((1 + (sim_tmin <= obs_t[s_min] + 1e-12).sum()) / (n_sims + 1))
    q25, q75 = np.quantile(rel, [0.25, 0.75], axis=0)
    from_open = bo - bo[:, :1]
    band = np.quantile(from_open, [0.10, 0.25, 0.5, 0.75, 0.90], axis=0)
    slots = []
    for s in range(S):
        slots.append({
            "label": labels[s], "end": _label(ends[s]),
            "low_share": _r((low_slot == s).mean()), "low_chance": _r((sim_low == s).mean()),
            "high_share": _r((high_slot == s).mean()), "high_chance": _r((sim_high == s).mean()),
            "vs_day_avg_pct": _r(np.expm1(rel_mean[s]) * 100, 3), "se_pct": _r(rel_se[s] * 100, 3), "t": _r(obs_t[s], 2),
            "cheaper_share": _r((rel[:, s] < 0).mean()),
            "p25_pct": _r(np.expm1(q25[s]) * 100, 3), "p75_pct": _r(np.expm1(q75[s]) * 100, 3),
            "from_open_pct": [_r(np.expm1(band[k, s]) * 100, 3) for k in range(5)],     # p10, p25, median, p75, p90
        })
    entry = {"slot": labels[s_min], "slot_index": s_min, "vs_day_avg_pct": slots[s_min]["vs_day_avg_pct"],
             "cheaper_share": slots[s_min]["cheaper_share"], "t": slots[s_min]["t"], "p": _r(p_entry)}

    # ---------------------------------------------------------------- verdict
    hp = (hold.get("window") or {}).get("p")
    confirmed = hp is not None and hp < P_HOLDOUT and bool(hold.get("same_as_headline"))
    big_enough = (obs_l[best_l] - mu_l[best_l]) / D >= MIN_EXCESS
    if p_low < P_STRONG and confirmed and big_enough:
        level = "tendency"
    elif big_enough and (p_low < P_WEAK or (confirmed and p_low < 0.25)):
        level = "weak"
    else:
        level = "none"
    verdict = {"level": level, "p_search_corrected": _r(p_low), "holdout_p": _r(hp) if hp is not None else None,
               "holdout_confirms": bool(confirmed), "entry_level": "tendency" if p_entry < P_STRONG else "weak" if p_entry < P_WEAK else "none"}
    eh = hold.get("entry")
    if verdict["entry_level"] == "tendency" and not (eh and eh["slot"] == labels[s_min] and eh["t"] is not None and eh["t"] < -1.3):
        verdict["entry_level"] = "weak"            # the cheapest time must also be cheapest on the unseen days

    # ---------------------------------------------------------------- recent days (for the day-by-day chart)
    k0 = max(0, D - recent_days)
    recent = [{"date": str(dates[d]), "low_slot": int(low_slot[d]), "high_slot": int(high_slot[d]),
               "rel_pct": [_r(np.expm1(v) * 100, 2) for v in rel[d]],
               "day_range_pct": _r(np.expm1(bh[d].max() - bl[d].min()) * 100, 2)} for d in range(k0, D)]
    out = {**base, "n_sims": int(n_sims), "headline": headline, "most_common": most_common,
           "high_window": win_dict(best_h, obs_high.astype(float), mu_h, D, p_high, z_h),
           "holdout": hold, "halves": halves, "entry": entry, "slots": slots, "verdict": verdict, "recent": recent}
    if today is not None and len(today.get("open", ())) > 0:
        to, tl, th, tc = (np.asarray(today[k], dtype=float)[None, :S] for k in ("open", "low", "high", "close"))
        n = to.shape[1]
        tbo, tbl, tbh, _ = _paths(to, np.maximum.reduce([th, to, tc]), np.minimum.reduce([tl, to, tc]), tc)
        out["today"] = {"date": str(today.get("date")), "bars": int(n),
                        "from_open_pct": [_r(np.expm1(v) * 100, 3) for v in tbo[0]],
                        "last_pct": _r(np.expm1(np.log(tc[0, -1] / to[0, 0])) * 100, 3),
                        "low_so_far": labels[int(_tie(tbl[0]).argmin())], "high_so_far": labels[int(_tie(tbh[0]).argmax())]}
    return out


# --------------------------------------------------------------------------- overnight vs daytime
MIN_NIGHTS = 120
OVERNIGHT_MIN_PCT = 0.03          # per night; below this the gap is smaller than a typical spread


def _mean_t(x: np.ndarray) -> tuple[float, float]:
    m = float(x.mean())
    return m, m / max(float(x.std(ddof=1)) / np.sqrt(len(x)), 1e-12)


def overnight(open_: Sequence, close: Sequence, dates: Sequence[str]) -> dict:
    """Daily bars, oldest first. Compares the move from each close to the next open ("night")
    with the move from open to close ("day"). Many stocks earn most of their return overnight,
    which answers a practical question: is it usually cheaper to buy near the close than to
    wait for the next morning's open?

    One question, asked once (no search), so the plain t-test p-value is the honest one. It is
    called a tendency only if it is strong (p < 0.01), big enough to matter, and the newest 40%
    of nights show it too."""
    import math
    o, c = np.asarray(open_, dtype=float), np.asarray(close, dtype=float)
    ok = np.isfinite(o) & np.isfinite(c) & (o > 0) & (c > 0)
    o, c, dates = o[ok], c[ok], [d for d, k in zip(dates, ok) if k]
    n = len(o) - 1
    if n < MIN_NIGHTS:
        return {"level": "insufficient", "nights": int(max(n, 0)), "reason": f"need at least {MIN_NIGHTS} nights of daily prices"}
    night, day = np.log(o[1:] / c[:-1]), np.log(c[1:] / o[1:])
    mn, tn = _mean_t(night)
    md, td = _mean_t(day)
    p = math.erfc(abs(tn) / math.sqrt(2))
    k = int(round(n * TRAIN_SHARE))
    m_old, t_old = _mean_t(night[:k])
    m_new, t_new = _mean_t(night[k:])
    pct = lambda x: _r(np.expm1(x) * 100, 3)
    big = abs(np.expm1(mn) * 100) >= OVERNIGHT_MIN_PCT
    confirmed = bool(np.sign(m_new) == np.sign(mn) and abs(t_new) > 1.64)
    level = "tendency" if p < 0.01 and big and confirmed else "weak" if p < 0.05 and big else "none"
    years = []
    yr = np.array([str(d)[:4] for d in dates[1:]])
    for y in sorted(set(yr)):
        sel = yr == y
        if sel.sum() >= 20:
            years.append({"year": y, "nights": int(sel.sum()), "night_pct": pct(night[sel].mean()), "day_pct": pct(day[sel].mean()),
                          "night_total_pct": _r(np.expm1(night[sel].sum()) * 100, 1), "day_total_pct": _r(np.expm1(day[sel].sum()) * 100, 1)})
    return {"level": level, "direction": "up" if mn > 0 else "down", "nights": int(n), "from": str(dates[0]), "to": str(dates[-1]),
            "night_pct": pct(mn), "night_t": _r(tn, 2), "p": _r(p), "night_up_share": _r((night > 0).mean()),
            "day_pct": pct(md), "day_t": _r(td, 2), "day_up_share": _r((day > 0).mean()),
            "night_total_pct": _r(np.expm1(night.sum()) * 100, 1), "day_total_pct": _r(np.expm1(day.sum()) * 100, 1),
            "older": {"nights": int(k), "night_pct": pct(m_old), "t": _r(t_old, 2)},
            "newer": {"nights": int(n - k), "night_pct": pct(m_new), "t": _r(t_new, 2)},
            "confirmed": confirmed, "years": years}


def describe(res: dict, ticker: str = "The stock") -> list[str]:
    """Plain-English lines (for the advisor / CLI). The apps build their own text from the numbers."""
    v = res.get("verdict", {})
    if v.get("level") == "insufficient":
        return [f"Not enough intraday history for {ticker}: {v.get('reason')}."]
    h, mc, e = res["headline"], res["most_common"], res["entry"]
    pc = lambda x: f"{x * 100:.0f}%"
    lines = [f"{ticker}, {res['days']} trading days ({res['from']} to {res['to']}), {res['slot_minutes']}-minute bars.",
             f"Most often the day's low was between {mc['start']} and {mc['end']}: {pc(mc['share'])} of days "
             f"(a no-pattern market with the same volatility: {pc(mc['chance'])}; the day's HIGH was there {pc(mc['high_share'])})."]
    if v["level"] == "tendency":
        lines.append(f"Real tendency: lows between {h['start']} and {h['end']} on {pc(h['share'])} of days vs {pc(h['chance'])} by chance "
                     f"(p={h['p']:.3f} after correcting for the search), and it held on the newest days it was not fitted on.")
    elif v["level"] == "weak":
        lines.append(f"Weak hint only: {h['start']}-{h['end']} holds the low {pc(h['share'])} vs {pc(h['chance'])} by chance (p={h['p']:.2f}); "
                     f"{'the newest days agree' if v['holdout_confirms'] else 'the newest days do not confirm it'}. Not something to rely on.")
    else:
        lines.append(f"No reliable time-of-day pattern: the best window ({h['start']}-{h['end']}) is what chance gives (p={h['p']:.2f}).")
    lines.append(f"Cheapest entry on average: {e['slot']} ({e['vs_day_avg_pct']:+.2f}% vs the day's average price, cheaper on {pc(e['cheaper_share'])} of days, "
                 f"p={e['p']:.2f}{'' if e['p'] < P_STRONG else ': not distinguishable from chance'}).")
    ov = res.get("overnight")
    if ov and ov.get("level") not in (None, "insufficient"):
        word = {"tendency": "Real tendency", "weak": "Weak hint", "none": "No reliable difference"}[ov["level"]]
        lines.append(f"Close vs next open ({ov['nights']} nights, {ov['from']} to {ov['to']}): {word}. The next open was above the close on "
                     f"{pc(ov['night_up_share'])} of nights, {ov['night_pct']:+.3f}% on average (p={ov['p']:.3f}); open-to-close averaged {ov['day_pct']:+.3f}%.")
    return lines
