# syntax=docker/dockerfile:1
# ProjectInvest PC app in one container: the web app is built in a Node stage, the server runs on Python.
#   docker compose up -d            (see compose.yaml)   ->  http://127.0.0.1:8765
# Your data (portfolio, settings, reports) lives in the /data volume, never in the image.

# ---- 1. the web app (static files) ----
FROM node:22-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---- 2. the server ----
FROM python:3.12-slim AS app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    INVEST_DATA_DIR=/data INVEST_NO_VENV=1
WORKDIR /app
# curl: the Insiders tab reads the EU Parliament's declarations with it (as on Windows, macOS and Linux).
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*
# Dependencies first, at the tested versions (constraints.txt), so a code change does not reinstall them.
COPY pyproject.toml constraints.txt ./
COPY packages/intraday_timing/pyproject.toml packages/intraday_timing/
COPY packages/pattern_engine/pyproject.toml packages/pattern_engine/
RUN python - <<'PY' > /tmp/requirements.txt
import tomllib
need = []
for f, extras in (("pyproject.toml", ()), ("packages/intraday_timing/pyproject.toml", ()), ("packages/pattern_engine/pyproject.toml", ("api",))):
    p = tomllib.load(open(f, "rb"))["project"]
    need += p.get("dependencies", []) + [d for e in extras for d in p["optional-dependencies"][e]]
print("\n".join(d for d in need if "sys_platform == 'win32'" not in d))
PY
RUN pip install -c constraints.txt -r /tmp/requirements.txt
# The app itself (editable: it finds web/dist and its own files next to its code, as with start.py).
COPY backend/ backend/
COPY packages/ packages/
RUN pip install --no-deps -e . -e packages/intraday_timing -e packages/pattern_engine
COPY --from=web /src/web/dist web/dist
COPY web/src/sectors.json web/src/sectors.json
# The advisor's instructions (it reads them when it scans), not the rest of .claude/.
COPY .claude/skills .claude/skills
# The licence and the notices travel with the image (AGPL-3.0).
COPY LICENSE THIRD_PARTY_NOTICES.md ./
# Not root: a user of its own, owning only the data folder and the advisor's drafts folder (.inbox).
RUN useradd --uid 10001 --create-home invest && mkdir -p /data /app/.inbox && chown invest:invest /data /app/.inbox
USER invest
VOLUME ["/data"]
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8765/api/health', timeout=4)" || exit 1
# --container: listens on the container's addresses and answers only this computer (see compose.yaml's ports).
CMD ["python", "-m", "invest", "serve", "--container", "--port", "8765"]
