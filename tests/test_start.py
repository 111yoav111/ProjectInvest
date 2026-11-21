"""start.py: one start command on every system, which writes only that system's own start file. Offline."""
from __future__ import annotations

import importlib.util
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("start_script", ROOT / "start.py")
start = importlib.util.module_from_spec(spec)
spec.loader.exec_module(start)


def test_each_system_gets_its_own_start_file(tmp_path):
    name, text = start.launcher(windows=True)
    assert name == "start.bat" and "\r\n" in text and '".venv\\Scripts\\python.exe" start.py %*' in text
    name, text = start.launcher(windows=False)
    assert name == "start.sh" and text.startswith("#!/bin/sh\n") and "\r" not in text and 'exec .venv/bin/python start.py "$@"' in text
    made = start.write_launcher(tmp_path, windows=False)
    assert made == tmp_path / "start.sh" and made.read_text(encoding="utf-8") == text
    if os.name != "nt":
        assert os.access(made, os.X_OK)                     # ./start.sh runs as is
    assert not (tmp_path / "start.bat").exists()             # never the other system's file
    made.write_text("# my edits\n", encoding="utf-8")
    assert start.write_launcher(tmp_path, windows=False) is None and made.read_text(encoding="utf-8") == "# my edits\n"


def test_the_repo_ships_no_system_specific_start_files():
    ignored = (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
    assert "/start.sh" in ignored and "/start.bat" in ignored
    assert not (ROOT / "start.ps1").exists()


def test_venv_python_and_staleness(tmp_path):
    assert start.venv_python(Path("v"), windows=True) == Path("v/Scripts/python.exe")
    assert start.venv_python(Path("v"), windows=False) == Path("v/bin/python")
    src, out = tmp_path / "src", tmp_path / "out.html"
    src.mkdir()
    (src / "a.ts").write_text("x", encoding="utf-8")
    assert start.newer(src, out)                            # never built
    out.write_text("built", encoding="utf-8")
    built = 1_700_000_000                                     # fixed file times: nothing here reads the clock
    os.utime(out, (built, built))
    os.utime(src / "a.ts", (built - 100, built - 100))
    assert not start.newer(src, out)
    (src / "b.ts").write_text("y", encoding="utf-8")         # a new source file
    os.utime(src / "b.ts", (built + 5, built + 5))
    assert start.newer(src, out)
