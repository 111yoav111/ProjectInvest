"""Connecting the advisor's AI in one step, with nothing to read.

In the terminal (start.py runs `python -m invest ai setup` before the app starts): when the chosen AI is not ready,
it lists the choices and signs the picked one in right there (the sign-in opens in the browser, or asks for a key).
In the app (Advisor page, Settings): a Connect button does the steps that need no typing (a ChatGPT sign-in opens the
browser by itself) and shows the one command to run otherwise.

The app never installs or downloads anything: a program that is missing gets the command the person can run
themselves, and Ollama is used as it is (already running, here or at the address in Settings, with a model it has).
"""
from __future__ import annotations

import getpass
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
            out(f"   {p['name']} is not installed. Install it yourself if you want it (Node.js 20+ needed), then run start.py again:")
            out(f"     {install_cmd(pid)}")
            return 0
        if not agents.provider_status(pid, s)["ready"] or agents._signed_in(pid) is not True:
            hint = {"claude": "sign in, then type /exit", "gemini": "choose 'Sign in with Google', then type /quit",
                    "codex": "your browser opens: sign in with your ChatGPT account"}[pid]
            out(f"   {p['name']}: {hint}")
            _shell(p["login"])
    elif pid == "ollama":
        st_o = agents.provider_status(pid, s)
        if not st_o["running"]:
            out(f"   {st_o.get('reason', 'Ollama does not answer')}. Start Ollama (or set its address in Settings > Advisor), then run start.py again.")
            return 0
        models = st_o["models"]
        if not models:
            out("   Ollama has no models yet. Add one with Ollama yourself (ollama pull <model>), then run start.py again.")
            return 0
        if not st_o["ready"]:
            for n, m in enumerate(models, 1):
                out(f"   {n}. {m}")
            a = ask("   Which model: ").strip()
            if not a.isdigit() or not 1 <= int(a) <= len(models):
                return 0
            update_settings(db, {"agent": {"models": {pid: models[int(a) - 1]}}})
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
    if pid == "ollama":         # used as it is: the person picks one of its models (nothing is downloaded)
        if not st["running"]:
            return {"state": "offline", "reason": st.get("reason")}
        if len(st["models"]) == 1:                      # only one: that is the one
            update_settings(db, {"agent": {"models": {pid: st["models"][0]}}})
            return {"state": "ready"}
        return {"state": "pick"}
    if p["kind"] == "loop":
        return {"state": "key", "link": p["signup"]}
    steps: list[str] = []
    if not agents.cli_bin(pid):     # not installed: the command to run yourself (the app never installs anything)
        return {"state": "manual", "link": "https://nodejs.org/", "command": f"{install_cmd(pid)} && {p['login']}"}
    if pid != "codex":              # Claude Code and Gemini CLI sign in inside their own screen: the terminal
        return {"state": "terminal", "command": p["login"], "then": agents.LOGIN_HINT.get(pid)}
    steps.append("codex login")     # opens the browser by itself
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
