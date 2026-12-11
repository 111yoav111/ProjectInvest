<div align="center">

<img src="docs/readme/hero-phone.webp" alt="ProjectInvest on Android: three phones showing the portfolio donut, a stock chart and the Timing page" width="100%">

<br>

<img src="https://img.shields.io/badge/Android-APK-199e70?style=flat-square&labelColor=1a1a19&logo=android&logoColor=white" alt="Android APK">
<img src="https://img.shields.io/badge/phone%20app-0.6.0-3987e5?style=flat-square&labelColor=1a1a19" alt="Phone app 0.6.0">
<img src="https://img.shields.io/badge/Capacitor-React%20%2B%20TypeScript-3987e5?style=flat-square&labelColor=1a1a19&logo=capacitor&logoColor=white" alt="Capacitor, React, TypeScript">
<img src="https://img.shields.io/badge/server-none-199e70?style=flat-square&labelColor=1a1a19" alt="No server">
<img src="https://img.shields.io/badge/cloud%20backup-off-c98500?style=flat-square&labelColor=1a1a19" alt="Cloud backup off">
<img src="https://img.shields.io/badge/lock-fingerprint%20%2F%20PIN-9085e9?style=flat-square&labelColor=1a1a19" alt="Fingerprint or PIN lock">

<br><br>

<a href="../../releases"><img src="docs/readme/btn-apk.png" alt="Download the APK" height="52"></a>
<a href="docs/PHONE.md"><img src="docs/readme/btn-guide.png" alt="Phone guide: docs/PHONE.md" height="52"></a>
<a href="../../tree/ProjectInvest-PC"><img src="docs/readme/btn-pc.png" alt="The PC app (ProjectInvest-PC branch)" height="52"></a>

<br>

[Install](#install-in-three-steps) · [Tour](#a-quick-tour) · [Phone and PC](#phone-and-pc) · [Insiders](#insiders-on-the-phone) · [Security](#security) · [New builds](#new-builds-and-updates) · [The PC side](#the-pc-side)

</div>

<br>

## Why a phone app

ProjectInvest started as a local investing workstation on the PC: a private portfolio dashboard, plus an
AI advisor that shows its sources before its opinion. This branch, **`ProjectInvest-Phone`**, puts the
portfolio half of it in your pocket.

There is **no server and no hosting cost**. Your portfolio is stored only on the phone, in the app's
private storage. Live prices come straight from Yahoo, the same source as the PC app. No account, no
sign-up, no Google cloud backup (it is switched off), nothing uploaded.

> The phone app is portfolio, watchlist, timing, insiders and settings. The AI advisor runs Claude Code,
> so it stays on the PC. Not financial advice.

<br>

## Install in three steps

1. **Get the APK.** On GitHub, open [**Releases**](../../releases), take the latest `phone-v…` and
   download the `.apk` on your phone.
2. **Install it.** Allow "install unknown apps" for your browser when Android asks.
3. **Bring your holdings.** Open ProjectInvest, tap **Import** and paste your holdings, a broker CSV, or
   a transfer code from the PC (PC: **Portfolio > Export > Copy code**). Or **+ Add holding** for one at
   a time.

The full guide (modes, signing, updates) is in **[docs/PHONE.md](docs/PHONE.md)**.

<br>

## A quick tour

<img src="docs/readme/phones-1.webp" alt="Portfolio donut, holdings list, a stock page, and the same portfolio with money amounts hidden" width="100%">

<sub>Everything in these pictures is made up: the companies (XXX, YYY, ...), the prices and the amounts.</sub>

- **Portfolio**: total value, last session, total P/L, and an allocation donut where every holding is its
  own slice (no "Other", however many you own). Flip it between holding, sector and type.
- **Any stock**: chart from one day to five years, your position, key numbers and the trend.
- **Hide amounts**: one switch turns every money amount into `••••`. Percentages stay, so you can still
  check your day on the bus.

<img src="docs/readme/phones-2.webp" alt="Timing on the phone: the low came between 12:00 and 13:30 on 66% of days against 20% by chance; this phone's settings" width="100%">

- **Timing**: "at what time of day is this stock usually at its lowest?" Every share of days is shown
  next to what chance alone would give, and a window is called a **real tendency** only when it beats
  that baseline after correcting for having tried every window, and holds on the newest days too. It is
  the PC's algorithm, ported line by line to TypeScript and pinned to the same numbers by a shared test
  fixture.
- **This phone**: lock, backup and restore, where your data comes from, and in-app updates.

**Getting holdings in and out**

| | How |
|---|---|
| Import | Paste lines like `AAPL 10 150`, rows from a spreadsheet, or your broker's CSV. Names are matched to symbols and you check the list first |
| From the PC | PC: **Export > Copy code**. Phone: **Import**, paste. Trades, buy prices, cash and watchlist come along |
| To the PC | Phone: **Export > Copy code**. PC: **Import** |
| New phone | **Settings > This phone > Copy backup**, then **Restore from clipboard** on the new one |

Holdings can be shares, a money amount or a full trade log, and you can mix them per stock. Stock splits
are handled for you: enter trades as they were on the day, and the totals count them after the split.
Any market Yahoo Finance covers works: US (`AAPL`), Tel Aviv (`.TA`, agorot converted to ILS),
crypto (`BTC-USD`), ETFs, London (`.L`) and more.

<br>

## Phone and PC

<img src="docs/readme/two-apps.webp" alt="The PC app and the Android app: same screens, connected by a transfer code, a PC-server mode and shared code" width="100%">

The two branches are one project, split by what runs where. **`ProjectInvest-PC`** is the PC app: its
server, the advisor and the Python packages. This branch is the **phone app only**: the screens both apps
share (`web/`), the phone's own data layer (`web/src/local`), the Android project (`web/android`), the APK
build (`.github/workflows/android.yml`) and the phone guide (`docs/PHONE.md`). Fixes both apps need are made
once and cherry-picked to the other branch; the portfolio math (`web/src/local/portfolio.ts`) and the timing
statistics (`web/src/local/timing.ts`) are TypeScript ports of the PC's Python, kept in step by tests.

| | On the phone | On the PC |
|---|---|---|
| Portfolio, prices, charts | yes, stored on the phone | yes, SQLite on your disk |
| Timing | yes | yes, plus Pattern history |
| Insiders | yes, 4 months at a time | yes, a whole year, plus the AI reading scans |
| AI advisor (`/invest`) | no | yes |
| Fingerprint lock, hide amounts | yes | no |

**Two data source modes** (Settings > This phone):

- **On this phone** (default): no setup.
- **My PC server**: the app shows your home ProjectInvest instead (the same portfolio as the PC). Run the
  server with a token on your PC (the PC app, from the `ProjectInvest-PC` branch):

  ```bash
  python -m invest serve --host 0.0.0.0 --token <a long random token>
  ```

  Then enter `http://<PC address>:8765` and the token in the app. Use
  [Tailscale](https://tailscale.com) (free) so the phone reaches the PC privately from anywhere, over an
  encrypted connection. Without a token the server refuses to listen beyond your PC.

<br>

## Alerts for your stocks

**Settings → Notifications** (off until you turn it on; Android then asks for permission):

- An **official** (Congress, the executive branch) reports a buy or sell of one of your stocks (holdings and/or
  watchlist), from the open STOCK Act dataset the Insiders tab also uses.
- A **company insider** buys or sells on the market (Form 4). Checked when you open the app. With your SEC
  contact in Settings → Data sources (as on the PC), from the SEC's own Form 4 filings; without it, from Yahoo's
  list. Either lists each stock's recent trades, so a trade since your last visit is still found (up to 3 weeks back).
- **Major news**: an investigation, a lawsuit by a regulator, a deal, a change at the top (a CEO, CFO or chair
  leaving, named or coming back), a cut forecast. Every run reads every one of your stocks' latest headlines (10
  stocks to one small request), so big news arrives with the next check. Ordinary
  market chatter (price moves, ratings, "should you buy") does not alert.

On time, one at a time: a light alarm wakes the app every 15 minutes, also while the phone sleeps (every 10
during US market hours with **Breaking news** on), for a check of a few seconds. Android lets apps check only now
and then in deep sleep, which made alerts come late and several at once; the Alerts tab asks once to allow
ProjectInvest to check while the phone sleeps (about 1% battery a day on Wi-Fi, 2-3% on mobile data; every 30 minutes at night and at weekends). Each check shows **one** notification:
the alert itself (a tap opens its story) or the first one and "+N more". Turned off, nothing runs. A headline is pushed only
while it is news (published at most 2 hours before the app finds it; older ones are listed, marked "Found late"),
and once per story: more headlines on a story already told that day are listed as "More on this story"; a new
development of the same kind (a CFO leaving after the CEO came back) is told. At most 2 headline notifications per stock
in 24 hours (filings are not counted); the rest are listed, marked "Many headlines today". Talk about the news is not
news: questions, opinion, explainers, previews, the market's day, comparisons and headlines where the company is only
a backer, partner, supplier or rival never alert. On the Alerts page a stock's headlines of one kind on one day are one
row with "+N more"; filings and trades always keep their own rows.

How nothing slips: every report and headline is remembered (60 days), so nothing alerts twice, and a late or
skipped run still finds what came in meanwhile. A stock's older items are taken in silently the first time it is
watched; only new ones alert. A failed check is retried on the next run.

**The Alerts tab** appears once notifications are on: today's summary, a search (a stock or a word), categories
(leadership, lawsuits, investigations, insiders, officials, deals, big moves, bankruptcy & accounting), and every
alert with its stock (tap: the stock page) and **Read** (the story or filing behind it).


### The whole market (optional)

**Settings → Notifications → Also alert me about the whole market**: every listed stock of the markets you pick
(Nasdaq and NYSE with NYSE American built in; **Add a market** for London, Toronto, Paris, Frankfurt, Tokyo,
Hong Kong, Sydney, India or Tel Aviv), not only yours. You can **Follow** any stock from the market list: it then
alerts like your own stocks.

Built not to spam:

- **"Only the big things" (the default).** Companies over $10B. Only urgent news notifies right away (a move of 10% or
  more in a day, with the headline behind it; a CEO leaving, coming or coming back, from headlines and 8-K filings;
  bankruptcy, a debt default, a restatement, a cyber attack, criminal charges), at most 3 a day, never in quiet hours. The
  notable rest (officials' trades over $50K, insider buys over $250K, 3 or more of a company's own people buying
  it, probes, regulators, deals, CEO/CFO changes) comes in one summary at 6 pm. Everything is listed in Settings.
- **"My own choice".** Pick the size, which news topics (lawsuits, investigations, regulators, bankruptcy,
  delisting, restatements, cyber incidents, deals, leadership, outlook cuts, sanctions…), all officials or only
  some by name, insider buys and/or sells and their amounts, what notifies right away, a daily cap and the summary
  hour.
- **Quiet hours** (Settings > Notifications, 10 pm to 7 am unless you change them) cover every alert: your own
  stocks, followed officials and the whole market. What comes in then waits and arrives as one notification when
  they end.
- **Calm by design.** The same company with the same kind of news (or the same person trading it) within 7 days is
  listed but not told again, unless it is more serious (a probe, a fine and a lawsuit are one kind; the same story
  from several sites is taken once). A summary notification names each company once, with counts ("NVDA 14"). An official's report with dozens of trades is one alert.
  Law firms' "investor alert" ads are dropped. Planned (10b5-1) sales never alert. A headline only counts as news
  about a company when it names it as the subject. Changing a filter starts from that moment, so a wider filter
  never floods you.

Why not an always-running service (as some antivirus apps do): in deep sleep its loop stops too, and Android 15
limits such services to 6 hours a day; what keeps alerts on time is the alarm above (Android's own "allow while
idle" alarm, at most one every ~9 minutes) with the app allowed to check while the phone sleeps. Every check reads
everything since the last one (by day, by version, by id), so nothing is missed. A failed check is retried on the
next one; a source is shown as having a problem only after 3 failed checks in a row.

Sources: officials from the same open dataset (no extra download); company insiders (Form 4) and company events
(8-K: bankruptcy, default, delisting notices, restatements, auditor changes, cyber incidents, takeovers) from the
SEC's filing index, read day by day in full; U.S. Justice Department press releases; Yahoo headlines for the
largest companies in turn (best effort). The SEC sources and the US size filter need a contact, which the SEC asks
every app to name: your name and email in Settings → Data sources (as on the PC), then "Reload the lists".
Markets you add: headlines for their stocks (their lists come from Wikidata's open data; companies also listed in
New York are left to the US alerts).

Light: per run, a few small requests (the SEC index costs a few 10 KB pages once per finished day; Form 4s only for
listed companies of the chosen size, at most 20 a run; the Justice Department and today's filings every 2 hours;
3 headline requests). Nothing slips: a day is closed only once all its pages were read, a filing that failed is
read again later, and each item is listed once.

## Insiders on the phone

<img src="docs/readme/insiders.webp" alt="Insiders sources: US House, US Senate, OGE 278-T, company insiders, funds, EU Parliament, UK MPs, and an open dataset for scanned reports" width="100%">

The Insiders tab works on the phone without the PC. The phone reads the official reports itself:

- **Officials (US House)** and **Executive** (President, cabinet, agency heads): the last 4 months of
  trade reports, newest first, shown as they arrive. **Load 4 more months** reads further back (up to 24
  months); reports already read are reused. Three downloads at a time and one PDF read at a time keep it
  light.
- **UK MPs** and **EU** work as on the PC.
- **Companies**: officials who traded the stock, plus the company's own insiders (open-market buys and
  sells separated from awards and gifts) and its biggest holders, from Yahoo Finance.
- **Senate** and **scanned reports** (paper House reports, the President's scanned reports): the phone
  cannot read these itself, so they come from
  [kadoa's open dataset](https://github.com/kadoa-org/congress-trading-monitor) of the same filings (the
  latest ~3 months), marked as such.
- Not on the phone: the AI (deep check, reading other scanned reports). With the data source set to
  **My PC server**, the tab shows the PC's full version.

Amounts are ranges, as filed, and nothing here calls a trade illegal. **Nothing is saved on the phone**:
reports are kept in memory while the app is open.

<br>

## Security

- **Lock with fingerprint / phone PIN**: off by default. When on, it asks on open and after 1 minute in
  the background.
- **Hide money amounts**: shows `••••` instead of amounts; percentages stay.
- **Private storage only**: the portfolio is one small JSON document in the app's private storage, which
  other apps cannot read. Android's cloud backup is switched off for it.
- **PC mode needs a token**: the PC server will not listen on your network without one.

<br>

## New builds and updates

APKs are built on GitHub **only when you ask**, so normal CI stays cheap. Any of these works:

- **From the phone**: GitHub > the repo > **Releases > Draft a new release** > new tag `phone-v0.16.2`,
  target branch `ProjectInvest-Phone` > **Publish**. The APK is attached to that release a few minutes
  later.
- **From the PC**: `git tag phone-v0.16.2 && git push origin phone-v0.16.2`
- **Or** put `[apk]` in a commit message on this branch (handy when Claude makes the change). The release
  is created automatically.

About 6 to 10 minutes later the APK is on the **Releases** page (also under Actions > artifacts).

**Updates without reinstalling.** Android only installs a new version over the old one (keeping your
data) if both are signed with the same key. Set a `PI_KEY_PASSWORD` repository secret once: the first
build creates the app's signing key, encrypts it with that password (AES-256) and commits only the
encrypted file. From then on **the app updates itself**: when it opens it offers a newer build at the top
("ProjectInvest x.y is ready · Update"); one tap downloads it and Android asks to install it as an update
(the first time, it asks to allow ProjectInvest to install updates). Nothing to download by hand. Step by step: [docs/PHONE.md](docs/PHONE.md#updates-without-reinstalling-one-time-setup).

<br>

## The PC side

<img src="docs/readme/advisor.webp" alt="The advisor's eight areas: pattern history, company, ratings, insiders and funds, government, reported data, news, competitors; the AI opinion is behind a Show AI opinion button" width="100%">

<sub>Illustration: the signals shown are examples of the format, not a call on any stock.</sub>

The PC app (its own branch, [`ProjectInvest-PC`](../../tree/ProjectInvest-PC)) adds the **advisor**: a
Claude Code skill (`/invest analyze NVDA`) that scans a stock from eight angles (pattern history, company,
ratings, insiders and funds, government, reported data, news, competitors), gives every fact a source,
refuses reports whose prices are off the market, and keeps its own opinion behind a **Show AI opinion**
button. It runs on your Claude Code subscription, with no API key, on Linux, macOS or Windows.

The full PC tour, with screenshots of every page, is on the
[`ProjectInvest-PC`](../../tree/ProjectInvest-PC) branch.

<br>

## How it is built

```
web/                      React + Vite + Recharts: the screens both apps share
web/src/local/            the phone's data layer: portfolio math, Yahoo client, storage, timing, insiders
web/android/              Capacitor Android project (APK)
.github/workflows/android.yml   on-demand APK build and GitHub Release
docs/PHONE.md             install, modes, signing and updates
scripts/check.sh          everything CI checks (privacy, web tests, strict build)
```

## Development

```bash
cd web
npm test                 # phone logic (portfolio math, Yahoo parsing, import, timing, insiders, updates)
npm run dev              # then open http://127.0.0.1:5173/?phone  (phone UI in the browser)
npm run build && npx cap sync android    # update the Android project
```

Before pushing, run everything CI runs with one command:

```bash
scripts/check.sh      # privacy check, web tests (also as if today were every weekday, a year end and a leap day), web build
```

CI runs this same script on every push, so a green run here means a green CI. The PC app's server, Python and
Windows checks run on the `ProjectInvest-PC` branch.

### Rules for changes

The rules every change follows:

- **Checks before every push.** Run `scripts/check.sh` and push only when it ends with "All checks passed."
  A pre-push hook does it for you and refuses a push that fails. Turn it on once per clone:
  `git config core.hooksPath .githooks`. Never skip it with `--no-verify`. CI runs the same script, and a
  failed run emails the owner.
- **Tests run offline** with fake data, and never depend on today's date or weekday: the checks also run them as
  if today were every weekday, a year end and a leap day (`INVEST_TEST_TODAY`).
- **Privacy.** No names, emails, usernames, real portfolio numbers, API keys, tokens or absolute local paths in
  the repo, commits or release notes (`scripts/privacy_check.py` enforces it). Private data lives in `data/`,
  which is git-ignored.
- **Two apps, two branches.** `ProjectInvest-PC` is the PC app only and `ProjectInvest-Phone` the Android app
  only. Code both apps use is committed on one branch and cherry-picked to the other, never by merging one branch
  into the other. Before adding something, ask whether the other app runs it. A phone build runs only for a commit
  with `[apk]` in its message.
- **Windows too.** Text files are read and written as UTF-8, paths are built with `pathlib`, and tests use no
  POSIX-only tools. CI has a Windows job.
- **Legal.** Indicators and statistics are written for this app from published formulas, and code is never
  copied from other charting products or paid indicators. Their names are not used either: "Momentum waves" is
  our own panel. Sites are read as themselves (no pretending to be a browser to get past a refusal), the Senate
  only after its terms are accepted, and the SEC only with the user's own contact. Licences of bundled code are
  kept (see Third-party notices).
- **Kept in step.** The timing statistics (Python and the phone's TypeScript port) and the home-screen widget
  (TypeScript and Java) are line-by-line ports, each pinned to the same numbers by a shared fixture: change both
  sides together.
- **Honest numbers.** A share of days is always shown with its chance baseline, nothing below the "tendency"
  level is called a pattern, a trade is never called illegal, and disclosure amounts are ranges.

## License

ProjectInvest is free software under the [GNU Affero General Public License v3.0 or later](LICENSE).
You may use, change and share it; if you share a changed version, or run one for others over a network,
you must make its source available under the same licence.

<br>

<div align="center">
<sub>ProjectInvest shows data and sources. It does not give financial advice, and you make every decision.</sub>
</div>
