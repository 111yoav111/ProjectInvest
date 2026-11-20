"""Regenerate tests/fixture.json: one small synthetic market + the expected result.
Both implementations are tested against it (Python: test_fixture.py, phone: web/src/local/timing.test.ts).
    python tests/make_fixture.py
"""
import json
from pathlib import Path

import numpy as np

from intraday_timing import analyze, overnight
from test_core import STARTS, daily, market

o, h, l, c, dates = market(days=44, seed=21, dip_slot=7, dip_share=0.55)
grid = lambda a: np.round(a, 4).tolist()
inp = {"open": grid(o), "high": grid(h), "low": grid(l), "close": grid(c), "dates": dates, "slot_starts": STARTS, "close_min": 960,
       "today": {"date": "2026-12-01", "open": grid(o[3, :6]), "high": grid(h[3, :6]), "low": grid(l[3, :6]), "close": grid(c[3, :6])},
       "n_sims": 1500, "seed": 7}
res = analyze(np.array(inp["open"]), np.array(inp["high"]), np.array(inp["low"]), np.array(inp["close"]), dates=dates,
              slot_starts=STARTS, close_min=960, today=inp["today"], n_sims=1500, seed=7)
do, dc, dd = daily(n=420, night_drift=0.0012, seed=4)
night_in = {"open": np.round(do, 4).tolist(), "close": np.round(dc, 4).tolist(), "dates": dd}
night = overnight(night_in["open"], night_in["close"], dd)
Path(__file__).with_name("fixture.json").write_text(json.dumps(
    {"input": inp, "expected": res, "overnight_input": night_in, "overnight_expected": night}, separators=(",", ":")), encoding="utf-8")
print(night["level"], night["night_pct"], night["p"])
print(res["verdict"], res["headline"])
