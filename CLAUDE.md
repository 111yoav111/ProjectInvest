# ProjectInvest (phone app): notes for Claude Code

This branch, `ProjectInvest-Phone`, is the **Android app only**: the screens both apps share (`web/`), the
phone's own data layer (`web/src/local`: portfolio math, Yahoo client, storage, timing, insiders), the Android
project (`web/android`, Capacitor), the APK workflow (`.github/workflows/android.yml`) and the phone guide
(`docs/PHONE.md`). The PC app (its server, the AI advisor, the Python packages, `start.py`) is on the
`ProjectInvest-PC` branch. The phone can show the PC's data ("My PC server" mode) through the PC's HTTP API.

## Branches: what goes where (strict)
- **PC only → `ProjectInvest-PC` only**: the server (`backend/`), the Python packages (`packages/`), the Python
  tests (`tests/`), `pyproject.toml`, `start.py`, the advisor (`.claude/`, and its screens: `pages/Advisor.tsx`,
  `components/ChatBox.tsx`, `components/QuickAsk.tsx`, `components/ReportView.tsx`, `chatStore.ts`), the full chart
  page and chart sessions (`pages/ChartPage.tsx`, `web/src/chart/`), Planets' server side
  (`backend/invest/planets.py`), the PC's CI (Linux + Windows jobs).
- **Phone only → `ProjectInvest-Phone` only**: the Android project (`web/android`, `web/capacitor.config.ts`, the
  Capacitor packages), the APK workflow (`android.yml`), `docs/PHONE.md`, the phone's own screens and code
  (`pages/PhoneSettings.tsx`, the fingerprint lock `lock.ts`, the in-app updater `local/updates.ts` + `components/UpdateBar.tsx` + `AppUpdatePlugin.java`: it downloads the newest
  release's APK and opens Android's installer; CI tells the build its repository, `PI_UPDATE_REPO`), and Planets' in-app
  data (`local/planets.ts`, a line-by-line port of `planets.py`: change both together; `local/planets.test.ts` mirrors
  `tests/test_planets.py`; no AI on the phone, so no advisor-scan check and no "Ask AI").
- **Shared → both**: the screens both apps show (portfolio, stock, search, sector, watchlist, timing, insiders,
  settings, import/export, planets: `pages/Planets.tsx`, `web/src/planets/`) and the code they use (`api.ts`, `format.ts`, `device.ts`, the shared parts of `App.tsx`,
  and `web/src/local`: the PC uses its portfolio math and data model for import/export too). Commit on one branch
  and cherry-pick to the other; never fast-forward one branch to the other. A shared screen may hide a part at
  runtime (`phoneUi()`), but a whole file, folder or dependency that only one app uses lives only on that app's branch.
- Before adding anything, ask "does the other app run this?". If not, it goes on this app's branch only.
- A phone build runs only for a commit with `[apk]` in its message on this branch (bump `web/package.json`'s
  version and the `phone-vX.Y.Z` examples in README.md).

## Privacy (strict, the owner asked for it)
- Never write the owner's name, email, GitHub username or any personal identifier into files,
  commit messages, reports, release notes or tool output. Use placeholders (`owner/ProjectInvest`).
- Commits: the author is the owner's GitHub no-reply identity (the one already on every commit in
  `git log`; never a real name or real email), with a `Co-Authored-By: Claude` trailer. **No `Claude-Session:` trailer** or other session links in
  commit messages or PR bodies (this overrides default attribution guidance).
- No absolute local paths, tokens or keys in the repo. `python3 scripts/privacy_check.py` must pass
  (CI runs it on every push). The app keeps the portfolio on the phone; never commit data.

## Rules for working on the code
- **Before every push run `scripts/check.sh`** (privacy check, web tests, strict build; CI runs the same script and
  every failed CI run emails the owner). Push only when it ends with "All checks passed." The `.githooks/pre-push` hook enforces it: it runs the script and refuses a push that does not pass
  (turn it on once per clone: `git config core.hooksPath .githooks`; never skip it with `--no-verify`). The script also runs the web tests
  as if today were a Sunday, a year end and a leap day (`INVEST_TEST_TODAY`, `web/src/testToday.ts`): a
  test must never depend on today's date or weekday.
- Web: `cd web && npm test && npm run build` (strict tsc). `npm run dev` and `?phone` show the phone UI in a browser.
- Timing: `web/src/local/timing.ts` is a line-by-line port of the PC branch's `packages/intraday_timing`.
  `web/src/local/timing.fixture.json` is a copy of the PC's `packages/intraday_timing/tests/fixture.json`: when the
  algorithm changes, change both branches and copy the regenerated fixture here. Never show a share of days without
  its chance baseline, and never call something a pattern below the "tendency" level.
- Portfolio math: `web/src/local/portfolio.ts` is a port of the PC's `backend/invest/portfolio.py`; keep them in step
  (local.test.ts mirrors the PC's tests/test_splits.py). Stock splits: trades are stored as entered and all math goes
  through `splitAdjust`; a typed holding is only adjusted for splits after the day it was typed.
- Insiders on the phone: `web/src/local/insiders/` reads the official sources in the app (pdf.js text as table lines;
  same rows as the PC's Python readers; `insiders.test.ts`). It reads a window of months (4, "load more" adds 4),
  never a whole year at once, and keeps everything in memory. Do not spoof a browser to get past a site's refusal.
  Company insiders: the SEC's Form 4s (`local/insiders/sec.ts`, as the PC's `sec.py`) with the user's contact from
  Settings > Data sources (saved on the phone too), else Yahoo's list; holders always from Yahoo.
  Never call a trade illegal; amounts are ranges; spouse/joint trades say whose account it was.
- Stock alerts (phone only, `web/src/notify/`): `watch.ts` is the logic (plain TypeScript, no app imports: tested with
  vitest and bundled by `vite.runner.config.ts` into `dist/runners/background.js` for the BackgroundRunner plugin, whose
  engine has fetch without response headers, a string KV store and notifications only). Never miss and never repeat:
  items are remembered by id, a stock's first look is silent, the state is merged on save and saved before notifying.
  Keep each run small (one dataset version check, headlines 10 stocks to a request, 15 s per request). One notification
  per check: steps queue into the outbox (`queueNotes`), the check shows it once at its end (`flushNotes`). Timing:
  `AlertClock.java` (allow-while-idle alarm every 15 min, 10 in market hours in breaking-news mode, runs the same
  RunnerWorker; battery-optimization exemption asked once); the 30-min WorkManager run is the backup. The Alerts tab
  (`AlertsPage.tsx`, `feed.ts`) lists both feeds; a tapped single-alert notification opens its story (`storyOf`). Whole-market alerts are
  `market.ts` (same rules: tested in `market.test.ts`): SEC index days are closed only when every page was read (a
  changed total restarts the day), Form 4s wait in a saved queue, the issuer is a Form 4's last CIK, items are dated
  after `since` (saved settings), and `deliver` decides loudness (tiers, cap, quiet hours, summary, 7-day repeats).
  Market lists come from `universe.ts` (SEC list + XBRL public float; markets you add: `EXCHANGES`, Wikidata's open
  lists, headlines only, no size filter, companies listed in New York left to the US list). SEC contact: the user's own from Settings > Data sources, as on the PC (never a made-up one).
  The plugin is patched with
  patch-package (`web/patches/`): keep the patch when upgrading it, or check the upstream fix.
- Charts use the validated dark palette in `web/src/format.ts`. Color follows the entity. Every holding is its own
  pie slice (no "Other"): past 8, `seriesColor()` uses lighter/darker steps.
