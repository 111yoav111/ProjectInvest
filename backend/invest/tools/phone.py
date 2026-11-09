"""Getting advisor reports back to the phone app, with no server.

* pack:    report -> "PIR1:<base64url(deflate(json))>" code the user pastes into the app.
* publish: commit the report to `reports/<id>.json` on a dedicated branch
           (default `phone-reports`) of the user's PRIVATE repo; the app reads it
           with a read-only GitHub token. Uses git plumbing with a temporary
           index, so the working tree and current branch are never touched.

Reports never contain holdings or money amounts unless the user shared them.
"""
from __future__ import annotations

import base64
import datetime as dt
import json
import os
import re
import subprocess
import tempfile
import zlib
from pathlib import Path
from typing import Optional

from .. import config


def payload(body: dict, title: str, kind: str = "analysis", tickers: Optional[list[str]] = None) -> dict:
    from ..reports import validate_body
    validate_body(body)
    return {"v": 1, "title": title[:200], "kind": kind,
            "tickers": [t.upper() for t in (tickers or body.get("tickers") or [])],
            "created_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S"), "body": body}


def pack(p: dict) -> str:
    raw = json.dumps(p, separators=(",", ":"), ensure_ascii=False).encode()
    c = zlib.compressobj(9, zlib.DEFLATED, -15)            # raw deflate, like the app's "deflate-raw"
    data = c.compress(raw) + c.flush()
    return "PIR1:" + base64.urlsafe_b64encode(data).decode().rstrip("=")


def unpack(code: str) -> dict:
    m = re.search(r"PIR1:([A-Za-z0-9_-]+)", code)
    if not m:
        raise ValueError("no PIR1: code found")
    s = m.group(1)
    data = base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
    return json.loads(zlib.decompress(data, -15))


def _git(args: list[str], cwd: Path, env: Optional[dict] = None, input: Optional[bytes] = None) -> str:
    r = subprocess.run(["git", *args], cwd=cwd, env=env, input=input, capture_output=True, timeout=60)
    if r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args[:2])}: {r.stderr.decode(errors='replace').strip()[:300]}")
    return r.stdout.decode().strip()


def file_name(p: dict) -> str:
    stamp = re.sub(r"[^0-9]", "", p["created_at"])[:14]
    slug = re.sub(r"[^a-z0-9]+", "-", p["title"].lower()).strip("-")[:40] or "report"
    return f"reports/{stamp}-{slug}.json"


def publish(p: dict, branch: str = "phone-reports", remote: str = "origin", repo: Optional[Path] = None) -> dict:
    repo = Path(repo or config.REPO_ROOT)
    name = file_name(p)
    content = (json.dumps(p, ensure_ascii=False, indent=1) + "\n").encode()
    env_base = dict(os.environ)
    env_base.setdefault("GIT_AUTHOR_NAME", "ProjectInvest advisor")
    env_base.setdefault("GIT_AUTHOR_EMAIL", "advisor@projectinvest.local")
    env_base.setdefault("GIT_COMMITTER_NAME", env_base["GIT_AUTHOR_NAME"])
    env_base.setdefault("GIT_COMMITTER_EMAIL", env_base["GIT_AUTHOR_EMAIL"])
    last_err = None
    for _attempt in range(3):                     # retry if the branch moved under us
        try:
            _git(["fetch", "--quiet", remote, f"+refs/heads/{branch}:refs/remotes/{remote}/{branch}"], repo)
        except RuntimeError:
            pass                                  # branch does not exist yet
        try:
            parent = _git(["rev-parse", "--verify", "-q", f"refs/remotes/{remote}/{branch}"], repo)
        except RuntimeError:
            parent = ""
        with tempfile.TemporaryDirectory() as td:
            env = {**env_base, "GIT_INDEX_FILE": str(Path(td) / "index")}
            _git(["read-tree", parent] if parent else ["read-tree", "--empty"], repo, env)
            blob = _git(["hash-object", "-w", "--stdin"], repo, env, input=content)
            _git(["update-index", "--add", "--cacheinfo", f"100644,{blob},{name}"], repo, env)
            tree = _git(["write-tree"], repo, env)
            commit = _git(["commit-tree", tree, *(["-p", parent] if parent else []), "-m", f"report: {p['title'][:72]}"],
                          repo, env)
        try:
            _git(["push", "--quiet", remote, f"{commit}:refs/heads/{branch}"], repo, env_base)
            return {"published": name, "branch": branch, "commit": commit[:10]}
        except RuntimeError as e:
            last_err = e
    raise RuntimeError(f"could not push to {branch}: {last_err}")
