"""Connecting the advisor's AI in one step, with nothing to read.

In the terminal (start.py runs `python -m invest ai setup` before the app starts): when the chosen AI is not ready,
it lists the choices, and the one picked is installed and signed in right there (the sign-in opens in the browser, or
asks for a key). In the app (Advisor page, Settings): a Connect button runs the same steps that need no typing (a
ChatGPT sign-in opens the browser by itself, an Ollama model downloads), and shows the one command to run otherwise.
"""
from __future__ import annotations

import getpass
import shutil
import subprocess
import sys
import threading
import time
from typing import Any, Optional

from . import agents
from .db import DB
from .settings import get_settings, update_settings


def _plat() -> str:
    return "win32" if agents._windows() else "darwin" if sys.platform == "darwin" else "linux"


def install_cmd(pid: str) -> Optional[str]:
    i = agents.PROVIDERS[pid].get("install")
    return i.get(_plat()) if isinstance(i, dict) else i


def _shell(cmd: str) -> int:
    """Run one command in this terminal, interactively (sign-ins need the person)."""
    print(f"\n  $ {cmd}\n", flush=True)
    return subprocess.call(cmd, shell=True)       # noqa: S602 - fixed commands from agents.PROVIDERS, not user input


# ------------------------------------------------------------------ the terminal
def setup(db: DB, ask=input, secret=getpass.getpass, out=print) -> int:
    s = get_settings(db)
    pid = agents.active(s)
    if agents.provider_status(pid, s)["ready"] or s["agent"].get("setup_skipped"):
        return 0
    out("\n== The advisor needs an AI. Pick one (it is set up here, now):")
    st = {p: agents.provider_status(p, s) for p in agents.ORDER}
    for n, p in enumerate(agents.ORDER, 1):
        ready = " (ready)" if st[p]["ready"] else ""
        out(f"   {n}. {agents.PROVIDERS[p]['name']:<14} {agents.PROVIDERS[p]['via']}{ready}")
    out("   Enter: not now    0: don't ask again (connect later on the Advisor page)")
    a = ask("   Your choice: ").strip()
    if a == "0":
        update_settings(db, {"agent": {"setup_skipped": True}})
        return 0
    if not a.isdigit() or not 1 <= int(a) <= len(agents.ORDER):
        return 0
    pid = agents.ORDER[int(a) - 1]
    p = agents.PROVIDERS[pid]
    if p["kind"] == "cli":
        if not agents.cli_bin(pid):
            if not shutil.which("npm"):
                out("   npm is needed: install Node.js 20+ (https://nodejs.org/), then run start.py again.")
                return 1
            if _shell(install_cmd(pid) or "") != 0:
                return 1
        if not agents.provider_status(pid, s)["ready"] or agents._signed_in(pid) is not True:
            hint = {"claude": "sign in, then type /exit", "gemini": "choose 'Sign in with Google', then type /quit",
                    "codex": "your browser opens: sign in with your ChatGPT account"}[pid]
            out(f"   {p['name']}: {hint}")
            _shell(p["login"])
    elif pid == "ollama":
        if not shutil.which("ollama"):
            if _shell(install_cmd(pid) or "") != 0:
                out(f"   Install Ollama from {p['signup']}, then run start.py again.")
                return 1
        _shell(p["login"].format(model=agents.model_of(pid, s)))
    else:
        out(f"   Get a key at {p['signup']} (opens in your browser)")
        _open(p["signup"])
        key = secret(f"   Paste your {p['name']} key (hidden): ").strip()
        if not key:
            return 0
        update_settings(db, {"agent": {"keys": {pid: key}}})
    update_settings(db, {"agent": {"provider": pid}})
    ok = agents.provider_status(pid, get_settings(db))["ready"]
    out(f"   {p['name']} {'is connected' if ok else 'is chosen; finish signing in, then it works'}: the Advisor tab uses it.\n")
    return 0


def _open(url: str) -> None:
    try:
        import webbrowser
        webbrowser.open(url)
    except Exception:
        pass


# ------------------------------------------------------------------ the app's Connect button
_jobs: dict[str, dict[str, Any]] = {}


def connect(db: DB, pid: str) -> dict:
    """Start what connects `pid` without typing; or say the one command (or link) when it needs the person."""
    if pid not in agents.PROVIDERS:
        raise ValueError(f"unknown provider {pid}")
    s = get_settings(db)
    p = agents.PROVIDERS[pid]
    update_settings(db, {"agent": {"provider": pid}})
    st = agents.provider_status(pid, s)
    if st["ready"] and st.get("signed_in") is not False:
        return {"state": "ready"}
    if p["kind"] == "loop" and pid != "ollama":
        return {"state": "key", "link": p["signup"]}
    steps: list[str] = []
    if p["kind"] == "cli":
        if not agents.cli_bin(pid):
            if not shutil.which("npm"):
                return {"state": "manual", "link": "https://nodejs.org/", "command": install_cmd(pid)}
            steps.append(install_cmd(pid) or "")
        if pid != "codex":          # Claude Code and Gemini CLI sign in inside their own screen: the terminal
            return {"state": "terminal", "command": " && ".join(steps + [p["login"]]), "then": agents.LOGIN_HINT.get(pid)}
        steps.append("codex login")             # opens the browser by itself
    else:
        if not shutil.which("ollama") and st.get("running") is not True:
            return {"state": "manual", "link": p["signup"], "command": install_cmd(pid)}
        steps.append(p["login"].format(model=agents.model_of(pid, s)))
    job = {"state": "running", "log": "", "steps": steps, "started": time.time()}
    _jobs[pid] = job
    threading.Thread(target=_run_job, args=(job,), daemon=True).start()
    return {"state": "running", "steps": steps}


def _run_job(job: dict) -> None:
    for cmd in job["steps"]:
        job["log"] += f"$ {cmd}\n"
        try:
            pr = subprocess.Popen(cmd, shell=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,   # noqa: S602
                                  stdin=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace")
            assert pr.stdout is not None
            for line in pr.stdout:
                job["log"] = (job["log"] + line)[-4000:]
            if pr.wait() != 0:
                job["state"] = "failed"
                return
        except Exception as e:
            job["log"] += f"{e}\n"
            job["state"] = "failed"
            return
    job["state"] = "done"


def job_state(pid: str) -> dict:
    j = _jobs.get(pid)
    return {"state": "none"} if not j else {"state": j["state"], "log": j["log"][-1500:]}
