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
import os
import shutil
import stat
import subprocess
import sys
import threading
import time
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


def python_env() -> str:
    """The Python that runs the app: .venv's (created and filled when needed), or this one with INVEST_NO_VENV=1."""
    if os.environ.get("INVEST_NO_VENV") == "1":
        return sys.executable
    py = venv_python()
    if not py.exists():
        say("creating .venv")
        base = os.environ.get("PYTHON") or sys.executable
        run([base, "-m", "venv", str(VENV)])
    stamp = VENV / ".installed"
    if any(newer(ROOT / m, stamp) for m in MANIFESTS):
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
    if newer(w / "src", dist) or newer(w / "index.html", dist) or newer(w / "public", dist):
        say("building the web app")
        run([npm, "run", "build", "--silent"], cwd=w)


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
    url = f"http://127.0.0.1:{a.port}"
    say(f"ProjectInvest on {url}  (Ctrl+C to stop)")
    if not a.no_browser:
        threading.Thread(target=lambda: (time.sleep(1.5), webbrowser.open(url)), daemon=True).start()
    server = subprocess.Popen([py, "-m", "invest", "serve", "--port", str(a.port)], cwd=str(ROOT))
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
