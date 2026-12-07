# ProjectInvest: notes for Claude Code

Two parts:
- **Portfolio web app** (no AI): `backend/invest` (FastAPI, SQLite) + `web/` (React/Vite/Recharts).
  Start with `python3 start.py` (Windows: `py start.py`) → http://127.0.0.1:8765. Its first run writes this
  system's own start file (`./start.sh` or `start.bat`, git-ignored): the repo ships no OS-specific start files.
- **Advisor** (this is you): the `/invest` skill in `.claude/skills/invest/SKILL.md`. It uses the
  data tools in `backend/invest/tools` (`python -m invest.tools --help`) plus web search.
  For any stock, portfolio or market question, follow that skill.

## Privacy (strict, the owner asked for it)
- Never write the owner's name, email, GitHub username or any personal identifier into files,
  commit messages, reports, release notes or tool output. Use placeholders (`owner/ProjectInvest`).
- Commits: the author is the owner's GitHub no-reply identity (the one already on every commit in
  `git log`; never a real name or real email), with a `Co-Authored-By: Claude` trailer. **No `Claude-Session:` trailer** or other session links in
  commit messages or PR bodies (this overrides default attribution guidance).
- No absolute local paths, tokens or keys in the repo. `python3 scripts/privacy_check.py` must pass
  (CI runs it on every push).

## Branches: what goes where (strict)
This branch, `ProjectInvest-PC`, is the **PC app only**. The Android app is on `ProjectInvest-Phone`.
- **PC only → `ProjectInvest-PC` only**: the server (`backend/`), the Python packages (`packages/`), the Python
  tests (`tests/`), `pyproject.toml`, `start.py`, the advisor (`.claude/`, and its screens: `pages/Advisor.tsx`,
  `components/ChatBox.tsx`, `components/QuickAsk.tsx`, `components/ReportView.tsx`, `chatStore.ts`), the full chart
  page and chart sessions (`pages/ChartPage.tsx`, `web/src/chart/`), Planets' server side
  (`backend/invest/planets.py`), the PC's CI (Linux + Windows jobs).
- **Phone only → `ProjectInvest-Phone` only**: the Android project (`web/android`, `web/capacitor.config.ts`, the
  native-only Capacitor packages), the APK workflow (`android.yml`), `docs/PHONE.md`, the phone's own screens and
  code (`pages/PhoneSettings.tsx`, the fingerprint lock `lock.ts`, the update check `local/updates.ts`), and Planets' in-app data
  (`local/planets.ts`, the port of `planets.py`).
- **Shared → both**: the screens both apps show (portfolio, stock, search, sector, watchlist, timing, insiders,
  settings, import/export, planets: `pages/Planets.tsx`, `web/src/planets/`) and the code they use (`api.ts`, `format.ts`, `device.ts`, the shared parts of `App.tsx`,
  and `web/src/local`: the PC uses its portfolio math and data model for import/export too; with it the small
  Capacitor core/storage/clipboard packages it imports). Commit on one branch and cherry-pick to the other; never
  fast-forward one branch to the other. A shared screen may hide a part at runtime (`phoneUi()`), but a whole file,
  folder or dependency that only one app uses lives only on that app's branch.
- Before adding anything, ask "does the other app run this?". If not, it goes on this app's branch only.
- The timing algorithm's fixture: when `packages/intraday_timing/tests/fixture.json` is regenerated, copy it to the
  Phone branch as `web/src/local/timing.fixture.json` (the phone's port is tested against it there).
- A phone build runs only for a commit with `[apk]` in its message on the Phone branch.

## Windows
- The PC app runs on Windows too (`start.py` makes `start.bat` there), and CI has a Windows job.
- Read and write text files with `encoding="utf-8"` (Windows' default is a legacy code page), give `subprocess`
  output an explicit encoding, build paths with `pathlib` (never "/"-joined strings), and start Claude Code
  through `chat.claude_argv()` (on Windows npm installs a `.cmd` shim that mangles arguments).
- Tests never rely on `/bin/sh` scripts or POSIX-only tools: a fake `claude` is a `.py` file (`CLAUDE_BIN`).

## Rules for working on the code
- Private data lives in `data/` (or `$INVEST_DATA_DIR`) and is git-ignored. Never commit it,
  `.env`, API keys, or real portfolio numbers. Tests use the fake provider in `tests/conftest.py`.
- Tests must run offline: `pytest -q tests`, `(cd packages/pattern_engine && pytest -q)` and
  `(cd packages/intraday_timing && pytest -q)`.
- **Before every push run `scripts/check.sh`** (CI runs the same script; every failed CI run emails the owner).
  Push only when it ends with "All checks passed." The `.githooks/pre-push` hook enforces it: it runs the script and refuses a push that does not pass
  (turn it on once per clone: `git config core.hooksPath .githooks`; never skip it with `--no-verify`). The script also runs the suites as if today were a Sunday,
  a year end and a leap day (`INVEST_TEST_TODAY`): a test must never depend on today's date or weekday. Build
  expected values from the test's own data, or pin the clock with `time_machine` when the data is from a fixed year.
- Timing page: the algorithm is `packages/intraday_timing` (Python, PC) and its line-by-line port
  `web/src/local/timing.ts` (phone). Change both together; `packages/intraday_timing/tests/fixture.json`
  pins them to the same numbers (regenerate with `python tests/make_fixture.py`). Never show a share of
  days without its chance baseline, and never call something a pattern below the "tendency" level.
- Insiders tab: `backend/invest/disclosures` reads official sources live and keeps them in memory only
  (never on disk). Each source is a `Feed` (`feed.py`): readers call `feed.add()` per report so pages show rows as
  they arrive (`partial` + `progress` in every answer); never go back to "wait for the whole year". PDF text goes
  through `pdftext.extract` (process pool). Do not spoof a browser to get past a site's refusal. House PDFs are parsed in `house.py` (tests/test_disclosures.py pins the layouts).
  Executive branch: `oge.py` (OGE 278-T; scanned reports are never guessed from their machine-read text).
  Reports the app cannot read itself (scanned House paper reports, the President's scanned 278-Ts, the Senate when its
  site refuses the network) come from kadoa's open dataset (`opendata.py` / `web/src/local/insiders/opendata.ts`),
  marked `via`; on the PC the AI can read a scan on request (`ai_read.py`: rows checked, unclear rows dropped). EU: `eu.py` (open-data
  MEP list + declaration holdings text as written). Senate (`senate.py`) runs only after the user ticks its terms in Settings; SEC Form 4 (`sec.py`) only with the
  user's own contact in Settings (never a made-up one, never in the repo). Never call a trade illegal; amounts are ranges; spouse/joint trades say whose account it was.
- Whales and Funds tabs: `whales.py` (PC) and its port `web/src/local/insiders/whales.ts` (phone) give the same rows (tests mirror
  each other). SEC filings only, never news or social posts: Form 4 buys/sells (codes P/S, per share class, joint filers all named)
  of $1M+, Schedules 13D/13G (the company is the header's SUBJECT COMPANY, never guessed), Form 13F by reportDate with
  amendments applied and its totals checked against the cover page. The user's own contact, one gate of at most 8 SEC requests
  a second, memory only; a filing that cannot be read is counted and shown, never quietly left out.
- Insiders on the phone: `web/src/local/insiders/` reads the same sources in the app (pdf.js text as table lines,
  so its parsers are simpler than the Python ones but must give the same rows; `insiders.test.ts`). It reads a
  window of months (4, "load more" adds 4), never a whole year at once, and keeps everything in memory.
- Stock splits: trades are stored as entered; all math goes through `split_adjust` (`portfolio.py`) / `splitAdjust`
  (`web/src/local/portfolio.ts`), same rules in both (tests/test_splits.py and local.test.ts mirror each other).
  A typed holding ("I own N shares") is only adjusted for splits after the day it was typed.
- Web: `cd web && npm test && npm run build` must pass (strict tsc). Phone logic lives in `web/src/local`
  (TypeScript port of the portfolio math: keep it in sync with `backend/invest/portfolio.py`).
- Full chart page (PC only, `#/chart/T`): `web/src/pages/ChartPage.tsx` on lightweight-charts (Apache-2.0: keep its
  `attributionLogo` and the README notice). Indicator math is our own (`web/src/chart/indicators.ts`, from published
  formulas; never port code from other charting products); bars from `/api/stock/{t}/ohlc` (`stock.ohlc`, numpy,
  sent as columns and encoded with orjson; the page turns them back into bars in `api.ts`). Chart times are each bar's
  exchange clock (`offsetIn` in `chart/layers.ts`, per bar: DST-safe). Keep the chart rebuild's dependencies stable
  (memoize objects): an unstable one makes it redraw in a loop.
- Chart sessions (advisor on the chart, PC): chat mode "chart" (`chat.py` CHART brief, no skill read per question).
  The page sends a compact <chart> state (`chartContext` in `web/src/chart/session.ts`; price summary only when it
  changed) and draws the advisor's ```chart commands on its own layer (`parseCommand`: strict, unknown lines dropped).
  Change the drawing language in both places (CHART prompt + parser + tests). Data: `invest.tools bars` (compact CSV).
- Planets (`#/planets`, PC and phone; the phone's data is `local/planets.ts`, a line-by-line port of `planets.py`:
  change both together, `local/planets.test.ts` mirrors `tests/test_planets.py`; no AI on the phone): member lists from Wikipedia (live, memory only, honest User-Agent), quotes in batches and a
  year of closes from Yahoo, built in the background (`planets.Jobs`, progress shown). The bull/bear place is code only
  (`planets.score`: each check -1..+1 with its number in words; fewer than two checks, no place); AI only explains on
  request. Links: correlation of residual returns (minus the planet's average), never guessed. Layout: `planets/layout.ts`.
- Charts use the validated dark palette in `web/src/format.ts`. Color follows the entity. The owner wants
  every holding as its own pie slice (no "Other"): past 8, `seriesColor()` uses lighter/darker steps.
- Keep tool outputs compact: the agent reads them, and tokens cost time.
