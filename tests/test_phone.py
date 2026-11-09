"""Report hand-off to the phone app: pack (code) and publish (git branch)."""
import json
import subprocess

import pytest

from invest.tools import phone

BODY = {"summary": "NVDA: no clear edge.", "tickers": ["NVDA"],
        "sections": [{"title": "1 · Pattern history", "signal": "neutral", "points": ["x"]}]}


def test_pack_roundtrip_and_size():
    p = phone.payload(BODY, "NVDA check")
    code = phone.pack(p)
    assert code.startswith("PIR1:") and phone.unpack(f"text before {code} after") == p
    assert len(code) < len(json.dumps(p))          # compressed: fewer tokens to print
    with pytest.raises(ValueError):
        phone.payload({"summary": "x", "sections": [{"title": "t", "signal": "moon"}]}, "bad")


def git(*a, cwd):
    return subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


@pytest.fixture
def repo(tmp_path):
    remote = tmp_path / "remote.git"
    git("init", "--bare", "-q", str(remote), cwd=tmp_path)
    work = tmp_path / "work"
    git("init", "-q", "-b", "main", str(work), cwd=tmp_path)
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init", cwd=work)
    git("remote", "add", "origin", str(remote), cwd=work)
    git("push", "-q", "origin", "main", cwd=work)
    (work / "untracked.txt").write_text("keep me")
    return work, remote


def test_publish_appends_to_branch_without_touching_worktree(repo):
    work, remote = repo
    r1 = phone.publish(phone.payload(BODY, "First report"), repo=work)
    r2 = phone.publish(phone.payload(BODY, "Second report"), repo=work)
    assert r1["branch"] == "phone-reports" and r1["published"].startswith("reports/")
    files = git("ls-tree", "--name-only", "-r", "phone-reports", cwd=remote).splitlines()
    assert len(files) == 2 and all(f.startswith("reports/") and f.endswith(".json") for f in files)
    data = json.loads(git("show", f"phone-reports:{r2['published']}", cwd=remote))
    assert data["v"] == 1 and data["title"] == "Second report"
    assert git("rev-parse", "--abbrev-ref", "HEAD", cwd=work) == "main"          # still on main
    assert (work / "untracked.txt").read_text() == "keep me"
    assert git("status", "--porcelain", cwd=work) == "?? untracked.txt"


def test_cli_publish_falls_back_to_code(tmp_path, monkeypatch, capsys):
    from invest.tools import __main__ as m
    monkeypatch.setattr(phone, "publish", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("no push access")))
    f = tmp_path / "r.json"
    f.write_text(json.dumps(BODY))
    import io
    buf = io.StringIO()
    monkeypatch.setattr(m, "_REAL_STDOUT", buf)
    assert m.main(["report", "publish", str(f), "--title", "T"]) == 0
    out = json.loads(buf.getvalue())
    assert out["code"].startswith("PIR1:") and "no push access" in out["publish_failed"]


def test_published_reports_never_carry_the_users_git_identity(repo, monkeypatch):
    """Even if the user's git identity is configured, report commits use a neutral author."""
    work, remote = repo
    git("config", "user.name", "Real Person", cwd=work)
    git("config", "user.email", "real.person@example.com", cwd=work)
    for k in ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"):
        monkeypatch.delenv(k, raising=False)
    phone.publish(phone.payload(BODY, "Private"), repo=work)
    who = git("log", "-1", "--format=%an <%ae> | %cn <%ce>", "phone-reports", cwd=remote)
    assert who == "ProjectInvest advisor <advisor@projectinvest.local> | ProjectInvest advisor <advisor@projectinvest.local>"
