"""start.py: one start command on every system, which writes only that system's own start file. Offline."""
from __future__ import annotations

import contextlib
import http.server
import importlib.util
import os
import socket
import sys
import threading
import types
from pathlib import Path

import pytest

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


def test_staleness(tmp_path):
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


def _fake_env(tmp_path, monkeypatch, pip=True, here=True):
    """start.py on a made-up project folder: what it would run, without running it."""
    ran = []

    def run(cmd, cwd=None, check=True):
        ran.append(cmd[1:])
        if cmd[1:3] == ["-m", "venv"]:
            py.parent.mkdir(parents=True, exist_ok=True)
            py.write_text("new", encoding="utf-8")
        return 0
    monkeypatch.delenv("INVEST_NO_VENV", raising=False)
    monkeypatch.delenv("PYTHON", raising=False)
    monkeypatch.setattr(start, "ROOT", tmp_path)
    monkeypatch.setattr(start, "VENV", tmp_path / ".venv")
    py = start.venv_python(tmp_path / ".venv")
    monkeypatch.setattr(start, "venv_python", lambda: py)
    monkeypatch.setattr(start, "run", run)
    monkeypatch.setattr(start, "has_pip", lambda p: pip)
    monkeypatch.setattr(start, "installed_here", lambda p: here)
    return py, ran


def _venvs(ran):
    return [c for c in ran if c[:2] == ["-m", "venv"]]


def test_a_venv_left_without_pip_is_made_again(tmp_path, monkeypatch):
    # Ubuntu without python3-venv: the first run fails but leaves .venv/bin/python behind
    py, ran = _fake_env(tmp_path, monkeypatch, pip=False)
    py.parent.mkdir(parents=True)
    py.write_text("no pip", encoding="utf-8")
    start.python_env()
    assert [("--clear" in c) for c in _venvs(ran)] == [True] and (tmp_path / ".venv" / ".installed").exists()
    ran.clear()
    start.python_env()                                       # installed: nothing to do, and pip is not asked again
    assert ran == []


def test_a_new_venv_gets_its_packages_whatever_an_old_stamp_says(tmp_path, monkeypatch):
    py, ran = _fake_env(tmp_path, monkeypatch)
    (tmp_path / ".venv").mkdir()
    (tmp_path / ".venv" / ".installed").touch()              # the Python it was made with is gone
    start.python_env()
    assert _venvs(ran) == [["-m", "venv", str(tmp_path / ".venv")]] and any("install" in c for c in ran)


def test_a_failed_venv_says_what_to_install(tmp_path, monkeypatch, capsys):
    _fake_env(tmp_path, monkeypatch)
    monkeypatch.setattr(start, "run", lambda cmd, cwd=None, check=True: 1)
    with pytest.raises(SystemExit):
        start.python_env()
    assert "python3-venv" in capsys.readouterr().err


def test_a_copied_or_renamed_folder_is_installed_again(tmp_path, monkeypatch):
    py, ran = _fake_env(tmp_path, monkeypatch, here=False)
    py.parent.mkdir(parents=True)
    py.write_text("x", encoding="utf-8")
    (tmp_path / ".venv" / ".installed").touch()
    start.python_env()
    assert not _venvs(ran) and any("install" in c for c in ran)


def test_installed_here_looks_at_the_code_that_would_run(tmp_path, monkeypatch):
    for root in ("one", "two"):
        d = tmp_path / root / "backend" / "invest"
        d.mkdir(parents=True)
        (d / "__init__.py").write_text("", encoding="utf-8")
    monkeypatch.setenv("PYTHONPATH", str(tmp_path / "one" / "backend"))
    monkeypatch.setattr(start, "ROOT", tmp_path / "one")
    assert start.installed_here(Path(sys.executable))
    monkeypatch.setattr(start, "ROOT", tmp_path / "two")     # the copy: its Python still finds the first folder
    assert not start.installed_here(Path(sys.executable))
    assert not start.installed_here(tmp_path / "no-python")


def test_an_updated_package_or_build_setting_builds_the_page_again(tmp_path, monkeypatch):
    ran = []
    monkeypatch.setattr(start, "ROOT", tmp_path)
    monkeypatch.setattr(start, "run", lambda cmd, cwd=None, check=True: ran.append(cmd[1]) or 0)
    w, built = tmp_path / "web", 1_700_000_000
    names = ["package.json", "package-lock.json", "vite.config.ts", "tsconfig.json"]
    for f in ["src/a.ts", "index.html", *names, "dist/index.html", "node_modules/x.js"]:
        (w / f).parent.mkdir(parents=True, exist_ok=True)
        (w / f).write_text("x", encoding="utf-8")
        os.utime(w / f, (built, built))
    os.utime(w / "node_modules", (built + 9, built + 9))
    start.web("npm")
    assert ran == []
    for f in names:
        os.utime(w / f, (built + 5, built + 5))
        start.web("npm")
        assert ran == ["run"], f
        ran.clear()
        os.utime(w / f, (built, built))


@contextlib.contextmanager
def _answers(status: int, body: str):
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body.encode())

        def log_message(self, *a):
            pass
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
    try:
        yield srv.server_address[1]
    finally:
        srv.shutdown()
        srv.server_close()


def test_who_has_the_port():
    with _answers(200, '{"ok":true,"provider":"yfinance"}') as port:
        assert start.port_state(port) == "ours"
    with _answers(401, '{"detail":"Missing or wrong access token"}') as port:
        assert start.port_state(port) == "ours"
    for status, body in ((200, "<html>hello</html>"), (404, "nothing"), (200, '{"ok":true}'), (200, "[1]")):
        with _answers(status, body) as port:
            assert start.port_state(port) == "other"
    with socket.socket() as s:                               # a port of our own that nobody listens on
        s.bind(("127.0.0.1", 0))
        assert start.port_state(s.getsockname()[1]) == "free"


def test_a_second_start_opens_the_running_app_and_a_taken_port_is_said(monkeypatch, capsys):
    opened = []
    monkeypatch.setattr(start.webbrowser, "open", opened.append)
    monkeypatch.setattr(start.os, "chdir", lambda d: None)
    monkeypatch.setattr(start, "python_env", lambda: pytest.fail("nothing is installed or started"))
    monkeypatch.setattr(start, "port_state", lambda port: "ours")
    assert start.main(["--port", "8765"]) == 0 and opened == ["http://127.0.0.1:8765"]
    assert "already running" in capsys.readouterr().out
    monkeypatch.setattr(start, "port_state", lambda port: "other")
    with pytest.raises(SystemExit):
        start.main(["--port", "8765"])
    assert "used by another program" in capsys.readouterr().err and len(opened) == 1


def test_the_browser_opens_when_the_app_answers_never_when_it_stopped(monkeypatch):
    opened, answers = [], [None, (200, "ok")]
    monkeypatch.setattr(start.webbrowser, "open", opened.append)
    monkeypatch.setattr(start.time, "sleep", lambda s: None)
    monkeypatch.setattr(start, "ask_health", lambda port: answers.pop(0))
    start.open_when_ready("http://x", 1, types.SimpleNamespace(poll=lambda: None))
    assert opened == ["http://x"] and answers == []
    start.open_when_ready("http://x", 1, types.SimpleNamespace(poll=lambda: 3))
    assert len(opened) == 1
