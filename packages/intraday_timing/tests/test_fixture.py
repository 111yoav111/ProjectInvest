"""The pinned example shared with the phone port (web/src/local/timing.test.ts)."""
import json
from pathlib import Path

import numpy as np

from intraday_timing import analyze, overnight


def test_matches_the_shared_fixture():
    fx = json.loads(Path(__file__).with_name("fixture.json").read_text(encoding="utf-8"))
    i = fx["input"]
    res = analyze(np.array(i["open"]), np.array(i["high"]), np.array(i["low"]), np.array(i["close"]), dates=i["dates"],
                  slot_starts=i["slot_starts"], close_min=i["close_min"], today=i["today"], n_sims=i["n_sims"], seed=i["seed"])
    assert json.loads(json.dumps(res)) == fx["expected"]
    n = fx["overnight_input"]
    assert json.loads(json.dumps(overnight(n["open"], n["close"], n["dates"]))) == fx["overnight_expected"]
