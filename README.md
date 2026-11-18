# ProjectInvest

A local investing workstation in two parts:

1. **Portfolio**: a local web app with a live allocation donut, total value, P/L,
   history and holdings. No AI is involved, and the data stays on your machine.
2. **Advisor**: a Claude Code skill that runs a deep, sourced scan of a stock or
   of the market. It covers pattern history, company info, ratings, insiders,
   government, financials, news and competitors. It runs on your Claude Code
   subscription, with no API key or per-call cost. You can use it from the
   terminal (`/invest`) or from the chat box in the web app.

> The user is the judge. The advisor shows the full picture with sources first.
> Its own opinion stays hidden behind a button. Not financial advice.

## Quick start (Linux)

```bash
./start.sh
```

It creates `.venv`, installs everything, builds the web app and opens
**http://127.0.0.1:8765**. Requirements: Python 3.10+ and Node.js 20+.
On Arch: `sudo pacman -S python nodejs npm`.

To use the advisor, open Claude Code in this folder and type `/invest`. You can also
use the **Advisor** tab in the web app, which needs the `claude` CLI logged in.

## Portfolio

**Import** adds many holdings at once: paste lines like `AAPL 10 150`, paste rows from a
spreadsheet, or drop your broker's CSV export. Company names are matched to symbols, and you
check the list before anything is saved.

**Export** (next to Import, on the PC and the phone) gives a short transfer code: copy it, send it
to yourself, and paste it into **Import** on the other device. Trades, buy prices, cash and the
watchlist all come along. On the PC, Export also saves a backup file or a CSV of your holdings.

There are three ways to enter a holding, and you can mix them per stock:

| Mode | You type | Notes |
|---|---|---|
| Shares | `10 AAPL`, optional avg buy price | Without a price, P/L shows "—" rather than a guess |
| Money amount | `$5,000 in AAPL`, optional total paid | Converted to shares at today's price |
| Trade log | every buy/sell with date, price, fee | Average-cost method, realized P/L |

Stock splits are handled for you: enter trades as they were on the day (10 shares at $400), and if the
stock split later (10-for-1), the totals count them as 100 shares at $40. The trade list still shows what
you typed, with a small "= 100 after the split" note. A holding typed as "I own N shares" is taken as
current on the day you typed it.

- **Any market Yahoo Finance covers**: US (`AAPL`), Tel Aviv (`TEVA.TA`, agorot are
  converted to ILS automatically), crypto (`BTC-USD`), ETFs, London (`.L`) and more.
  Cash can be held in several currencies. Everything is converted to your base currency.
- **Live updates**: prices refresh every 60 s by default (configurable, min 15 s)
  while the tab is visible. Only tickers you hold or watch are fetched.
- **Data source**: `yfinance` (free, about 15 min delayed). The provider sits behind
  one interface (`backend/invest/prices.py`), so Finnhub or another vendor can be added.
- **Views**: donut by holding, sector or type, a second donut, value over time
  (actual vs. current holdings) and a sortable holdings table. Turn each one on
  or off in Settings.

## Advisor (Claude Code)

Use it from a terminal or from the web app:

```bash
claude            # in this folder, then:  /invest analyze NVDA
```

The **Advisor** tab in the web app has a chat box that runs `claude -p` (headless Claude Code)
on your machine and streams the answer back. Every analysis is saved as a report you can
reopen later. Chats are saved on your PC the moment you send a message (Advisor → Chats): the
advisor keeps working if you close the page, and any chat can be reopened and continued. On wide screens a **Quick ask** panel sits on the right of every page (a button
on smaller ones): short answers with live data, in the same conversation as the Advisor tab.

**Accuracy guards.** `quote` gives live prices with the time of the last trade; every `brief`
lists what is stale and must be re-checked (`freshness.must_check`); and `report save` compares
the report's prices with the market and refuses a report that is off by more than 1.5% or states
facts without a source. Saved reports show the verified price and time.

### What it scans for each stock

| # | Area | Data |
|---|---|---|
| 1 | Pattern history | `packages/pattern_engine`: past periods shaped like the last N months, outcomes vs random baseline |
| 2 | Company | Profile, valuation, margins, balance sheet (Yahoo) |
| 3 | Ratings | Analyst mix, price targets, up/downgrades, ESG. Credit ratings come from web search |
| 4 | Insiders & funds | Open-market buys vs sales (grants excluded), 13F top holders and their changes |
| 5 | Government | US federal contracts (USAspending.gov). Congress trades, policy/subsidies and the political agenda come from the web |
| 6 | Reported data | Annual + quarterly revenue, margins, FCF, EPS surprises, next earnings |
| 7 | News | Company headlines, plus web search for **world** (rates, tariffs, wars), **country** and **sector** |
| 8 | Competitors | Auto peers (Yahoo industry leaders, editable) side by side, plus their recent moves from the web |

"What should I buy now?" first runs a market screener (`scan`: dip / long-term / momentum / value
on the S&P 500, Nasdaq-100, all US stocks or your watchlist), then the full scan on the top 3–5.

**Reports** are short: a summary, then one signal per area (bullish/bearish/neutral/mixed),
2–5 facts each with source links, and charts where they help. The AI's own opinion is hidden
behind a **Show AI opinion** button. You decide.

### Data tools

```bash
python -m invest.tools --help
python -m invest.tools brief NVDA                     # all structured areas at once (~4k tokens)
python -m invest.tools scan --style dip --universe sp500
python -m invest.tools patterns-build --universe sp500  # optional: full-universe pattern search
```

### Settings that control the AI

- **Investor profile** (risk, horizon, style, sectors to avoid, max position) is empty until
  *you* fill it in. The advisor never makes one up.
- **AI portfolio edits**: "only when I ask" (default) or "never". Edits also need an explicit
  `--user-asked` flag in the tool, and the web chat only allows them under the first setting.
- **Daily report / alerts**: off by default. Alerts (big moves) use no AI. The daily report runs
  Claude Code at the time you set, while the server is running.

### Optional: fewer permission prompts in the terminal

Claude Code asks before running each tool command. To pre-approve the read-only data tools,
add this to `.claude/settings.local.json` (git-ignored) yourself:

```json
{ "permissions": {
    "allow": ["Bash(python -m invest.tools brief:*)", "Bash(python -m invest.tools portfolio:*)",
              "Bash(python -m invest.tools scan:*)", "Bash(python -m invest.tools patterns:*)",
              "Bash(python -m invest.tools report:*)", "Write(/.inbox/**)", "WebSearch", "WebFetch"],
    "ask": ["Bash(python -m invest.tools edit:*)"] } }
```

## Timing page

**Timing** answers "at what time of day is this stock usually at its lowest?" for any symbol:
"On 60% of days the low came between 12:00 and 14:00", with charts that compare the days.
It runs without the AI, on the PC and on the phone.

Every share of days is shown next to what chance alone would give. Stocks swing most right after
the open, so the day's low *and* high land there in every stock; the baseline keeps that clock and
only a real habit of dipping at a certain time beats it. A window is labelled a **real tendency**
only if it beats that baseline after correcting for having tried every window, and also holds on
the newest days it was not chosen on. Details: [packages/intraday_timing](packages/intraday_timing/README.md).

On the PC the same page has **Pattern history**: past periods whose price moved like the stock's
recent stretch, what followed, and whether that differs from any random period.

## Insiders tab (PC)

Who with power or inside knowledge bought or sold what, from official disclosures:

- **US House**: every Periodic Transaction Report (STOCK Act), read live from the Clerk of the House.
  Trades appear as each report is read (newest reports first, a few seconds for the first ones); the list of
  reports is re-checked every 15 minutes, so a new filing shows up shortly after the Clerk posts it. Scanned
  paper reports are linked, not guessed. Late reports (over 45 days) and mistyped dates are flagged; trades
  repeated by an amended report are counted once. "What stands out" lists stocks several members bought or sold.
- **US Senate** (optional): Periodic Transaction Reports from efdsearch.senate.gov, merged with the House.
  Off until you tick the Senate site's terms in Settings > Data sources (personal, non-commercial use).
  The Senate site refuses some countries and networks outright (browser included); the app then says so.
- **US President & executive branch**: OGE Form 278-T trade reports posted by the Office of Government
  Ethics (President, Vice President, cabinet, agency heads), read live. Scanned reports are linked, not guessed;
  reports OGE releases only on request (Form 201) are listed.
- **EU Parliament**: every sitting MEP (Parliament open data) and the holdings section of their latest
  declaration of private interests (holdings, paid outside work, board seats), as written. The Parliament's
  site turns away Python's HTTP client but serves `curl` (and its robots.txt allows these pages), so the app
  uses the system's `curl` for them.
- **UK MPs**: declared shareholdings from the Parliament register (the UK publishes holdings, not trades).
- **Companies**: officials who traded the stock, the company's own insiders (Form 4, buys and sells
  separated from awards and option exercises; trades under a pre-arranged 10b5-1 plan are marked). With a contact
  name and email in Settings > Data sources they come straight from the SEC (the SEC requires a contact on
  automated requests; it stays in your local settings); without one, from Yahoo Finance's shorter list, and the biggest funds with their latest change.
- **On the price chart**: on any stock's page, two switches under the chart add small markers for officials'
  trades and company insiders' trades (up = bought, down = sold), placed on the trade day; hovering shows who,
  how much and when it was reported. Off by default.
- **Deep check with AI**: the advisor uses the same data (`python -m invest.tools officials ...`,
  compact output) and adds what the tools cannot read (other countries, request-only OGE reports, and the Senate if it is off).

- **Reports the app cannot read itself** are filled in, and marked as such: scanned paper House reports, the
  President's scanned reports, and the Senate when its site refuses your network come from
  [kadoa's open dataset](https://github.com/kadoa-org/congress-trading-monitor) of the same official filings
  (the latest ~3 months, refreshed daily). On the PC, the AI can also read any other scanned report when you click
  **Read with AI** (it reads the page images, every row is checked, and unclear rows are left out).

Nothing is stored on your machine: it is read from the sources and kept in memory while the app runs.

The phone app has the Insiders tab too (House, executive branch, UK, EU), reading the last 4 months by
default with a button to load more; see [docs/PHONE.md](docs/PHONE.md).

## Android app

The same app runs on Android with **no server**: the portfolio lives on the phone, prices
come straight from Yahoo. The phone app is portfolio, watchlist and settings; the advisor is PC only.
Install, modes and setup: **[docs/PHONE.md](docs/PHONE.md)**. APKs are built on demand by
pushing a `phone-v*` tag.

## Privacy

- The server binds to `127.0.0.1` only.
- Everything personal lives in `data/` (or `$INVEST_DATA_DIR`): the SQLite portfolio,
  settings, reports and downloaded price stores. **`data/` and `.env` are git-ignored.**
- No API keys are needed. Optional keys go in `.env` (see `.env.example`), never in code.

## Layout

```
backend/invest/          FastAPI app, portfolio math, price provider, settings, reports,
                         web-chat bridge (chat.py), optional scheduler (scheduler.py)
backend/invest/tools/    advisor data tools (python -m invest.tools)
.claude/skills/invest/   the /invest Claude Code skill
web/                     React + Vite + Recharts dashboard (+ phone mode in web/src/local)
web/android/             Capacitor Android project (APK)
packages/pattern_engine/ historical pattern search (advisor scan #1, and the Timing page)
packages/intraday_timing/ time-of-day statistics for the Timing page (ported to the phone in web/src/local/timing.ts)
tests/                   offline tests (fake price provider)
start.sh                 one-command start
```

## Development

```bash
source .venv/bin/activate
pytest -q tests                           # backend, offline
(cd packages/pattern_engine && pytest -q) # pattern engine
(cd packages/intraday_timing && pytest -q) # time-of-day statistics
./start.sh --dev                          # Vite hot reload on :5173, API on :8765
```

CI runs one light Ubuntu job: the offline tests and the web build.
