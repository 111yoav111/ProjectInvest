#!/usr/bin/env python3
"""ProjectInvest: one command to install, build and start the PC app, on Linux, macOS and Windows.

    python3 start.py          Linux / macOS      (Windows: py start.py, or python start.py)
    python3 start.py --dev    also run the web dev server with hot reload on :5173

The first run creates .venv, installs the Python and web packages, builds the web app, serves it on
http://127.0.0.1:8765 and opens your browser. It also writes a start file for YOUR system only, so next time:

    ./start.sh                Linux / macOS
    start.bat                 Windows (double-click it)

Later runs only reinstall or rebuild what changed. Options: --port N, --no-browser.
Environment: INVEST_PORT (port), PYTHON (the Python that creates .venv), INVEST_NO_VENV=1 (use the Python that
runs this file and its installed packages, for CI and developers who manage their own environment).
"""
from __future__ import annotations

import argparse
import http.client
import json
import os
import shutil
import socket
import stat
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VENV = ROOT / ".venv"
WINDOWS = os.name == "nt"
MANIFESTS = ("pyproject.toml", "packages/pattern_engine/pyproject.toml", "packages/intraday_timing/pyproject.toml", "constraints.txt")


def say(msg: str) -> None:
    print(f"-> {msg}", flush=True)


def fail(msg: str) -> None:
    print(f"! {msg}", file=sys.stderr, flush=True)
    sys.exit(1)


def venv_python(venv: Path = VENV, windows: bool = WINDOWS) -> Path:
    return venv / ("Scripts/python.exe" if windows else "bin/python")


def newer(path: Path, than: Path) -> bool:
    """Is `path` (a file, or any file under a folder) newer than `than`? True when `than` does not exist."""
    if not than.exists():
        return True
    t = than.stat().st_mtime
    if path.is_dir():
        return any(p.stat().st_mtime > t for p in path.rglob("*") if p.is_file())
    return path.exists() and path.stat().st_mtime > t


def launcher(windows: bool) -> tuple[str, str]:
    """(file name, contents) of the start file for one system: it runs this script with the project's Python."""
    if windows:
        return "start.bat", ("@echo off\r\n"
                             "rem ProjectInvest: double-click to start (made by start.py for this PC; add --dev for the dev server)\r\n"
                             "cd /d \"%~dp0\"\r\n"
                             "\".venv\\Scripts\\python.exe\" start.py %*\r\n"
                             "if errorlevel 1 pause\r\n")
    return "start.sh", ("#!/bin/sh\n"
                        "# ProjectInvest: ./start.sh (made by start.py for this computer; --dev for the dev server)\n"
                        "cd \"$(dirname \"$0\")\" || exit 1\n"
                        "exec .venv/bin/python start.py \"$@\"\n")


def write_launcher(root: Path = ROOT, windows: bool = WINDOWS) -> Path | None:
    """Writes this system's start file once (it is git-ignored, so each computer gets only its own)."""
    name, text = launcher(windows)
    path = root / name
    if path.exists():
        return None
    path.write_text(text, encoding="utf-8", newline="")
    if not windows:
        path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return path


def run(cmd: list[str], cwd: Path = ROOT, check: bool = True) -> int:
    code = subprocess.call(cmd, cwd=str(cwd))
    if check and code != 0:
        fail(f"{' '.join(cmd[:4])} failed (see above)")
    return code


def quiet(cmd: list[str]) -> bool:
    """Runs a small check without showing its output: did it succeed?"""
    try:
        return subprocess.run(cmd, cwd=str(ROOT), stdin=subprocess.DEVNULL, capture_output=True).returncode == 0
    except OSError:
        return False


def has_pip(py: Path) -> bool:
    return quiet([str(py), "-m", "pip", "--version"])


def installed_here(py: Path) -> bool:
    """Does this Python run THIS folder's app? After the folder was copied or renamed it still points at the old place."""
    return quiet([str(py), "-c", "import os, sys, invest; sys.exit(not os.path.samefile(os.path.dirname(invest.__file__), sys.argv[1]))",
                  str(ROOT / "backend" / "invest")])


def make_venv(py: Path) -> None:
    say("creating .venv")
    base = os.environ.get("PYTHON") or sys.executable
    # --clear: what an earlier try left there does not work (no pip), or its Python is gone (a link to nowhere)
    if run([base, "-m", "venv", *(["--clear"] if os.path.lexists(py) else []), str(VENV)], check=False) != 0:
        fail("Python could not create .venv (see above). On Ubuntu and Debian install its venv package first "
             "(sudo apt install python3-venv), then run this again.")
    (VENV / ".installed").unlink(missing_ok=True)


def python_env() -> str:
    """The Python that runs the app: .venv's (created and filled when needed), or this one with INVEST_NO_VENV=1."""
    if os.environ.get("INVEST_NO_VENV") == "1":
        return sys.executable
    py = venv_python()
    stamp = VENV / ".installed"
    if not py.exists() or (not stamp.exists() and not has_pip(py)):
        make_venv(py)
    if any(newer(ROOT / m, stamp) for m in MANIFESTS) or not installed_here(py):
        say("installing Python packages (the first time takes a few minutes)")
        run([str(py), "-m", "pip", "install", "-q", "--upgrade", "pip"])
        # The tested versions (constraints.txt, the ones CI passes with): a new release upstream cannot break the app.
        # Some need a newer Python; then the newest versions that fit this one (pyproject.toml's limits still apply).
        pin = ["-c", "constraints.txt"] if (ROOT / "constraints.txt").exists() else []
        app = ["-e", ".[dev]", "-e", "packages/intraday_timing"]
        if pin and run([str(py), "-m", "pip", "install", "-q", *pin, *app], check=False) != 0:
            say("the tested package versions need a newer Python: installing the newest ones that fit this Python")
            pin = []
        if not pin:
            run([str(py), "-m", "pip", "install", "-q", *app])
        # The pattern engine (advisor scan #1) uses numba; without a wheel for this Python it runs in pure-numpy mode.
        if run([str(py), "-m", "pip", "install", "-q", *pin, "-e", "packages/pattern_engine[api]"], check=False) != 0:
            say("numba is not available for this Python: installing the pattern engine without it (slower)")
            run([str(py), "-m", "pip", "install", "-q", "numpy", "scipy", "pandas"])
            run([str(py), "-m", "pip", "install", "-q", "--no-deps", "-e", "packages/pattern_engine"])
        stamp.touch()
    return str(py)


def web(npm: str) -> None:
    w = ROOT / "web"
    if not (w / "node_modules").exists() or newer(w / "package-lock.json", w / "node_modules"):
        say("installing web packages")
        run([npm, "ci", "--silent"], cwd=w)
    dist = w / "dist" / "index.html"
    # the packages and the build's own settings count too: an updated library must reach the built page
    if any(newer(w / f, dist) for f in ("src", "index.html", "public", "package.json", "package-lock.json", "vite.config.ts", "tsconfig.json")):
        say("building the web app")
        run([npm, "run", "build", "--silent"], cwd=w)


def ask_health(port: int) -> tuple[int, str] | None:
    """(status, text) of what answers on this computer's port as a web server; None when nothing does."""
    direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))         # never through a proxy
    try:
        with direct.open(f"http://127.0.0.1:{port}/api/health", timeout=3) as r:
            return r.status, r.read(2000).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        with e:
            return e.code, e.read(2000).decode("utf-8", "replace")
    except (OSError, http.client.HTTPException):
        return None


def port_state(port: int) -> str:
    """"free", "ours" (ProjectInvest already runs there) or "other" (another program has it)."""
    try:
        socket.create_connection(("127.0.0.1", port), timeout=2).close()
    except OSError:
        return "free"
    code, text = ask_health(port) or (0, "")
    try:
        body = json.loads(text)
    except ValueError:
        body = None
    if isinstance(body, dict) and ((code == 200 and body.get("ok") is True and "provider" in body)
                                   or (code == 401 and "access token" in str(body.get("detail")))):    # INVEST_API_TOKEN is set
        return "ours"
    return "other"


def open_when_ready(url: str, port: int, server: subprocess.Popen) -> None:
    """The browser, once the app answers (never when it stopped before that)."""
    while server.poll() is None:
        if ask_health(port):
            webbrowser.open(url)
            return
        time.sleep(0.3)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="start.py", description="Install, build and start ProjectInvest (PC app).")
    ap.add_argument("--dev", action="store_true", help="also run the web dev server with hot reload on :5173")
    ap.add_argument("--port", type=int, default=int(os.environ.get("INVEST_PORT", "8765")))
    ap.add_argument("--no-browser", action="store_true", help="do not open the browser")
    ap.add_argument("--no-ai-setup", action="store_true", help="do not offer to connect the advisor's AI")
    a = ap.parse_args(argv)
    os.chdir(ROOT)
    if sys.version_info < (3, 10):
        fail(f"Python 3.10+ is needed (this is {sys.version.split()[0]}). Get it from https://www.python.org/downloads/")
    url = f"http://127.0.0.1:{a.port}"
    state = port_state(a.port)                     # before installing anything: a running copy uses these files
    if state == "ours":
        say(f"ProjectInvest is already running on {url} (to restart it, for example after an update, stop it with Ctrl+C in its window first)")
        if not a.no_browser:
            webbrowser.open(url)
        return 0
    if state == "other":
        fail(f"Port {a.port} is used by another program. Start ProjectInvest on another one: --port {8800 if a.port != 8800 else 8801}")
    os.environ["PYTHONUTF8"] = "1"                 # the app and its tools read and write text as UTF-8 everywhere
    py = python_env()
    npm = shutil.which("npm")
    if not npm:
        fail("npm not found. Install Node.js 20+ (https://nodejs.org/, or your system's package manager), then open a new terminal.")
    web(npm)
    # the advisor's AI: when none is ready, pick one and sign in right here (once; it can be told not to ask again)
    if sys.stdin.isatty() and not a.no_ai_setup:
        run([py, "-m", "invest", "ai", "setup"], check=False)
    made = write_launcher()
    if made:
        say(f"made {made.name}: next time start ProjectInvest with {'start.bat' if WINDOWS else './start.sh'}")
    dev = subprocess.Popen([npm, "run", "dev"], cwd=str(ROOT / "web")) if a.dev else None
    say(f"ProjectInvest on {url}  (Ctrl+C to stop)")
    server = subprocess.Popen([py, "-m", "invest", "serve", "--port", str(a.port)], cwd=str(ROOT))
    if not a.no_browser:
        threading.Thread(target=open_when_ready, args=(url, a.port, server), daemon=True).start()
    try:
        return server.wait()
    except KeyboardInterrupt:
        server.terminate()
        return 0
    finally:
        if dev and dev.poll() is None:
            dev.terminate()


if __name__ == "__main__":
    sys.exit(main())
