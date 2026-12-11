#!/usr/bin/env python3
"""Fail if tracked files or recent commit metadata contain personal data or secrets.

Runs in CI on every push. Checks:
  * email addresses (except a short allowlist of neutral/placeholder ones)
  * local machine paths (/home/<user>, /Users/<user>, C:\\Users\\<user>)
  * Claude session links, private keys, GitHub/AWS/Anthropic tokens
  * commit author/committer emails of the last 50 commits
Usage: python scripts/privacy_check.py
"""
from __future__ import annotations

import re
import subprocess
import sys

ALLOWED_EMAILS = {"noreply@anthropic.com", "advisor@projectinvest.local", "t@t"}
# GitHub's own shared address: it signs as committer every edit made on github.com (no one's personal email).
GITHUB_WEB = "noreply@github.com"
# Reserved-for-examples domains (RFC 2606 / 6761) can never belong to a real person.
RESERVED = re.compile(r"@(example\.(com|org|net)|[\w.-]+\.(local|invalid|test|example))$", re.I)
PATTERNS = {
    "email": re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"),
    "home path": re.compile(r"(/home/(?!runner\b)[A-Za-z0-9._-]+/|/Users/[A-Za-z0-9._-]+/|/root/\w|[A-Za-z]:\\+Users\\+\w)"),
    "private host": re.compile(r"\b[\w-]+\.ts\.net\b|\b(?:192\.168|10\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b"),
    "Claude session link": re.compile(r"claude\.ai/code/session_"),
    "private key": re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    "GitHub token": re.compile(r"\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}"),
    "AWS key": re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    "Anthropic key": re.compile(r"\bsk-ant-[A-Za-z0-9_-]{20,}"),
}
EXAMPLE_HOST = "100.101.102.103"      # the made-up address the phone settings show as an example
SKIP_SUFFIX = (".png", ".jpg", ".webp", ".jar", ".lock", "package-lock.json", "Cargo.lock", ".enc")


NOTICES = "web/public/third-party-licenses.txt"


def _copyright_line(text: str, at: int) -> bool:
    line = text[text.rfind("\n", 0, at) + 1:text.find("\n", at) if text.find("\n", at) >= 0 else len(text)]
    return line.lstrip().lower().startswith(("copyright", "(c)", "©"))


def git(*a: str) -> str:
    return subprocess.run(["git", *a], capture_output=True, text=True, encoding="utf-8", errors="replace", check=True).stdout


def main() -> int:
    problems: list[str] = []
    for path in git("ls-files").splitlines():
        if path.endswith(SKIP_SUFFIX) or path == "scripts/privacy_check.py":
            continue
        try:
            text = open(path, encoding="utf-8", errors="ignore").read()
        except OSError:
            continue
        for name, rx in PATTERNS.items():
            for m in rx.finditer(text):
                if name == "email" and (m.group(0) in ALLOWED_EMAILS or RESERVED.search(m.group(0))):
                    continue
                if name == "private host" and m.group(0) == EXAMPLE_HOST:
                    continue
                if name == "email" and path == NOTICES and _copyright_line(text, m.start()):
                    continue          # a library author's own copyright line, kept as written (its licence asks for it)
                line = text.count("\n", 0, m.start()) + 1
                problems.append(f"{path}:{line}: {name}")
    for row in git("log", "-1000", "--format=%ae|%ce").splitlines():
        for k, e in enumerate(row.split("|")):
            if k == 1 and e == GITHUB_WEB:
                continue
            # GitHub's private no-reply address is the owner's chosen commit identity (hides the real email).
            if e and e not in ALLOWED_EMAILS and not RESERVED.search(e) and not e.endswith("@users.noreply.github.com"):
                problems.append(f"commit metadata: author/committer email {e!r}")
    # Commit messages: no session links / Claude-Session trailers, no emails beyond the allowed ones.
    for i, msg in enumerate(git("log", "-1000", "--format=%B%x00").split("\x00")):
        if re.search(r"claude\.ai/code/session_|^Claude-Session:", msg, re.M):
            problems.append(f"commit message #{i + 1} from the top: Claude session link")
        for m in PATTERNS["email"].finditer(msg):
            e = m.group(0)
            if e not in ALLOWED_EMAILS and not RESERVED.search(e) and not e.endswith("@users.noreply.github.com"):
                problems.append(f"commit message #{i + 1} from the top: email address")
    if problems:
        print("Privacy check FAILED:\n  " + "\n  ".join(sorted(set(problems))))
        return 1
    print("Privacy check passed: no personal data or secrets found.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
