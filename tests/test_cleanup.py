"""cleanup.py: caches of public data never grow without end; the user's own data is never touched."""
import datetime as dt
import os
import sqlite3
import time

from invest import config, cleanup


def _file(p, size=10, age_days=0.0, now=None):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(b"x" * size)
    t = (now or time.time()) - age_days * 86400
    os.utime(p, (t, t))
    return p


def test_old_cache_answers_go_and_new_ones_stay(tmp_path):
    now = time.time()
    d = tmp_path / "cache"
    old, new = _file(d / "a.json", age_days=30, now=now), _file(d / "b.json", age_days=1, now=now)
    today = dt.date.fromtimestamp(now)
    f_old = _file(d / f"finra_si_{today - dt.timedelta(days=400):%Y%m%d}.json", now=now)    # written today, dated long ago
    f_new = _file(d / f"finra_si_{today - dt.timedelta(days=30):%Y%m%d}.json", age_days=30, now=now)
    removed, freed = cleanup.trim_cache(d, now)
    assert (removed, freed) == (2, 20)
    assert not old.exists() and not f_old.exists() and new.exists() and f_new.exists()


def test_the_cache_folder_stays_under_its_size_cap_oldest_out_first(tmp_path):
    now = time.time()
    d = tmp_path / "cache"
    fs = [_file(d / f"{i}.json", size=100, age_days=5 - i, now=now) for i in range(5)]      # 0 is the oldest
    cleanup.trim_cache(d, now, max_bytes=250)
    assert [f.exists() for f in fs] == [False, False, False, True, True]


def test_the_database_is_compacted_only_when_much_of_it_is_free(tmp_path):
    db = tmp_path / "invest.db"
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE t (x TEXT)")
    con.executemany("INSERT INTO t VALUES (?)", [("y" * 4000,)] * 500)
    con.commit()
    assert cleanup.compact_db(db, min_free=1) == 0               # nothing free yet
    con.execute("DELETE FROM t")
    con.commit()
    con.close()
    big = db.stat().st_size
    assert cleanup.compact_db(db, min_free=1) > 0 and db.stat().st_size < big / 4
    assert cleanup.compact_db(tmp_path / "none.db") == 0


def test_cleanup_runs_at_most_twice_a_day_and_never_touches_the_users_data(tmp_path, monkeypatch):
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    now = time.time()
    stale = _file(tmp_path / "cache" / "a.json", age_days=30, now=now)
    mine = _file(tmp_path / "reports" / "old.json", age_days=400, now=now)
    assert cleanup.run(now=now)["files"] == 1 and not stale.exists() and mine.exists()
    again = _file(tmp_path / "cache" / "b.json", age_days=30, now=now)
    assert cleanup.run(now=now) == {"skipped": True} and again.exists()
    assert cleanup.run(now=now + cleanup.RUN_EVERY + 1)["files"] == 1
    assert config.data_dir() == tmp_path


def test_pattern_stores_keep_the_newest_few(tmp_path, monkeypatch):
    from invest.tools import patterns
    monkeypatch.setattr(patterns, "_stores", lambda: tmp_path)
    fs = [_file(tmp_path / f"adhoc_T{i}.npz", age_days=i * 0.01) for i in range(6)]
    gone = _file(tmp_path / "adhoc_OLD.npz", age_days=5)
    core = _file(tmp_path / "core.npz", age_days=5)
    patterns._prune_adhoc(keep=4)
    assert [f.exists() for f in fs] == [True, True, True, True, False, False]
    assert not gone.exists() and core.exists()
