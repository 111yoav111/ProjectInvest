# ProjectInvest: the full guide

Everything the [README](../README.md) leaves out: each page in detail, the advisor, the phone app, privacy and how
to work on the code. All pictures use made-up companies and simulated prices.

## Why ProjectInvest

Most portfolio apps want an account, a subscription and your data on their servers. Most "AI stock
pickers" give you a confident verdict and no way to check it.

ProjectInvest does neither. It is a **local investing workstation in two parts**:

1. **Portfolio.** A web app that runs on your own machine: a live allocation donut, total value, P/L,
   history and holdings. No AI is involved, and your data stays in a folder on your disk.
2. **Advisor.** A Claude Code skill that runs a deep, sourced scan of a stock or of the market: company,
   analysts, price and positioning, insiders, government, financial health, news and competitors. It runs on your
   Claude Code subscription, with no API key and no per-call cost. Use it from the terminal (`/invest`)
   or from the chat box in the web app. The chat box can also run on ChatGPT (OpenAI's Codex CLI) or
   Gemini (Gemini CLI) with your own account and no API key, on a local Ollama model, or with an API key:
   see [The advisor's AI](#the-advisors-ai).

> **You are the judge.** The advisor shows the full picture with its sources first. Its own opinion
> stays hidden behind a button. Not financial advice.

<br>

This branch, **`ProjectInvest-PC`**, is the PC app. Its sibling,
[`ProjectInvest-Phone`](../../../tree/ProjectInvest-Phone), holds the same code plus the Android project.
The two share every screen and every formula; your portfolio moves between them only when you tell it to.

<br>

## Quick start

```bash
python3 start.py
```

That's it, on Linux, macOS and Windows (there: `py start.py`). It creates `.venv`, installs everything,
builds the web app and opens **http://127.0.0.1:8765**. You need Python 3.10+ and Node.js 20+.
On Arch: `sudo pacman -S python nodejs npm`.

The first run also makes a start file for your system only: **`./start.sh`** on Linux and macOS,
**`start.bat`** on Windows (double-click it). Use it from then on; it only reinstalls or rebuilds what changed.
`--dev` adds the Vite dev server with hot reload; `--port 8800` and `--no-browser` do what they say.

Ctrl+C in that terminal stops the app. To update, run `git pull` and start it again (it reinstalls only what
changed). To remove it, delete the folder; your data is in its `data/` folder, so back that up first
(Docker: `docker compose down -v` deletes the data volume too).

For the advisor, open Claude Code in this folder and type `/invest`. Or use the **Advisor** tab in the
web app, with any of the AIs in [The advisor's AI](#the-advisors-ai).

### On Windows

In the project folder, run **`py start.py`** (or `python start.py`). It creates `.venv`, installs everything,
builds the web app, opens **http://127.0.0.1:8765**, and makes **`start.bat`**: double-click that from then on.

You need:
- **Python 3.10+** from [python.org](https://www.python.org/downloads/) (tick *Add python.exe to PATH*).
- **Node.js 20+** from [nodejs.org](https://nodejs.org/) (the LTS installer).
- **Git** from [git-scm.com](https://git-scm.com/download/win), to clone the project. It also brings Git Bash,
  which Claude Code uses on Windows for the advisor's tools.
- For the advisor: an AI to run it. `start.py` offers to connect one the first time (Claude Code, ChatGPT,
  Gemini, Ollama or an API key) and does the sign-in for you. It never installs anything: a program that is
  missing gets the command to install it yourself.

`start.bat --dev` adds the Vite dev server with hot reload. No PowerShell scripts are involved, so no execution
policy gets in the way. Everything else works as on Linux: the data folder is `data\` in the project (or `%INVEST_DATA_DIR%`), and the
Insiders tab uses the `curl` that ships with Windows 10 and 11.

Certificates: the app also trusts the certificates Windows trusts, so prices load when an antivirus or a company
network checks HTTPS (it writes them to `data\projectinvest-ca.pem` at start). To use your own file instead, set
`SSL_CERT_FILE` to it.

### With Docker

```bash
docker compose up -d
```

It builds the image (the first time takes a few minutes) and opens nothing: go to **http://127.0.0.1:8765**.
No Python or Node.js needed, only Docker (Docker Desktop on Windows and macOS).

- **Your data** (portfolio, settings, reports) lives in the `projectinvest-data` volume, never in the image.
  Update with `git pull && docker compose up -d --build`: the data stays. A backup is still one click in
  Settings (*Backup & move*).
- **Only this computer can open it.** The port is published on `127.0.0.1` only, and the app answers only
  requests from this computer (`serve --container`): another machine that reaches the container is refused, even
  if it fakes the address. Keep the `127.0.0.1:` in `compose.yaml`: the app has no password.
- **Time zone:** the container runs on UTC unless you say otherwise: `TZ=Europe/London docker compose up -d`
  (or put `TZ=...` in a `.env` file next to `compose.yaml`). "Today" and market days follow it.
- **Port:** `INVEST_PORT=8800 docker compose up -d`.
- **The advisor:** inside Docker it can use **Ollama on your computer**, at `host.docker.internal:11434`.
  - *Windows and macOS (Docker Desktop):* nothing to do; Ollama's default works.
  - *Linux:* Ollama listens only on 127.0.0.1, which a container cannot reach. Let it listen on Docker's own
    address on your computer (usually `172.17.0.1`; `ip -4 addr show docker0` shows it), not on your whole network:
    `OLLAMA_HOST=172.17.0.1 ollama serve`, or for the systemd service `sudo systemctl edit ollama` with
    `Environment="OLLAMA_HOST=172.17.0.1"`. Your own `ollama` commands then need `OLLAMA_HOST=172.17.0.1` too.
    With a firewall on, let Docker's networks in: `sudo ufw allow from 172.16.0.0/12 to any port 11434 proto tcp`.
  - Claude Code, ChatGPT, Gemini and API keys need their own programs and sign-ins on your computer: use
    `start.py` for those.
- **Use the compose file**, not a bare `docker run`: it keeps the port on `127.0.0.1` and adds `init`. By hand:
  `docker run -d --init -p 127.0.0.1:8765:8765 -v projectinvest-data:/data projectinvest`.
- **Logs and stopping:** `docker compose logs -f` · `docker compose down` (the data volume stays;
  `docker compose down -v` deletes it).

<br>

## Portfolio

<img src="readme/f-portfolio.webp" alt="Portfolio page: total value, today's change, total P/L, allocation donut by holding, a second donut by sector, value over time" width="100%">

<sub>Everything in these pictures is made up: the companies (XXX, YYY, ...), the people (Member A, Official B, ...), the prices and the amounts.</sub>

Every holding gets **its own slice**: no "Other" bucket, however many you own. Flip the donut between
holding, sector and type, add a second donut next to it, and watch the value over time (what you
actually had, or today's holdings valued back in time).

**Getting your holdings in**

- **Import** adds many at once: paste lines like `AAPL 10 150`, paste rows from a spreadsheet, or drop
  your broker's CSV export. Company names are matched to symbols, and you check the list before
  anything is saved.
- **Export** gives a short transfer code: copy it, send it to yourself, and paste it into **Import** on
  the other device (PC or phone). Trades, buy prices, cash and the watchlist all come along. On the PC,
  Export also saves a backup file or a CSV of your holdings.
- **Move by QR code** (Settings > Backup & move > "Move by QR code…", or "QR code for the phone…" in Export and
  "QR code from the phone…" in Import): the PC shows the code and the phone app scans it (phone: Settings → Privacy &
  backup → Scan from PC); the PC never uses a camera.
  - *Export: PC → phone*: your portfolio as QR codes (a larger one is a few codes, shown in turn).
  - *Import: phone → PC*: a code with a one-time address on this PC's home network and a key made in the page. The
    phone shows the PC's address, asks, then sends its portfolio there encrypted with that key (AES-256-GCM: the
    server and the Wi-Fi only see ciphertext). The page decrypts it and the usual Import preview opens; nothing is
    saved until you press Import. The address takes one upload, closes after 5 minutes or five wrong uploads, drops
    silent connections, and keeps what it gets in memory only. It opens only on a home-network address (10.x,
    172.16–31.x, 192.168.x).
    Both devices must be on the same Wi-Fi. The phone reaches the PC on TCP port 8766 (`INVEST_QR_PORT` changes
    it): allow it once from your home network in the PC's firewall (the window shows a ready `ufw` line for Linux,
    and opens it by itself when ufw is on or nothing arrives; Windows asks to allow the app on private networks). With a
    VPN or Docker on, the window takes the Wi-Fi or cable address and lets you pick another. In Docker the phone can't
    reach the app: use Copy backup on the phone and paste it in Import.

There are three ways to enter a holding, and you can mix them per stock:

| Mode | You type | Notes |
|---|---|---|
| Shares | `10 AAPL`, optional avg buy price | Without a price, P/L shows "—" rather than a guess |
| Money amount | `$5,000 in AAPL`, optional total paid | Converted to shares at today's price |
| Trade log | every buy/sell with date, price, fee | Average-cost method, realized P/L |

A typed buy price is checked against today's price: a total typed as the price of one share ("$5" for a
fractional share), or a Tel Aviv/London price in agorot/pence, gets a warning with a one-tap fix, in the
forms and in the Import preview. Log a trade also takes the total paid instead of the price per share.

**Stock splits are handled for you.** Enter trades as they were on the day (10 shares at $400). If the
stock splits later (10-for-1), the totals count them as 100 shares at $40. The trade list still shows
what you typed, with a small "= 100 after the split" note. A holding typed as "I own N shares" is taken
as current on the day you typed it.

**What it covers**

- **Any market Yahoo Finance covers**: US (`AAPL`), Tel Aviv (`.TA`, agorot are converted to ILS
  automatically), crypto (`BTC-USD`), ETFs, London (`.L`) and more. Cash can be held in several
  currencies; everything is converted to your base currency.
- **Live updates**: prices refresh every 60 s by default (configurable, min 15 s) while the tab is
  visible. Only tickers you hold or watch are fetched.
- **Data source**: `yfinance` (free, about 15 min delayed). The provider sits behind one interface
  (`backend/invest/prices.py`), so Finnhub or another vendor can be added.
- **Night session (optional)**: Nasdaq and NYSE Arca trade 21:00-04:00 New York (23/5). Yahoo has no
  night prices yet; with your own free Alpaca key (Settings > Night prices) the app shows Alpaca's
  overnight price for US stocks when Yahoo has none, marked "via Alpaca" (up to 15 min late, or the
  bid/ask middle marked as an estimate). Without a key nothing changes. The key stays in your local
  settings and is never in a backup or transfer code.
- **Views**: donut by holding, sector or type, a second donut, value over time and a sortable holdings
  table. Turn each one on or off in Settings.
- **Return view**: the value chart's "Return" button shows your time-weighted return, what your holdings
  earned each day with your own buys and sells left out (prices and currencies only; no fees or dividends).
  For a range reaching back before your first record (your first trade or typed holding), the earlier part is
  dashed: today's holdings valued back, an estimate, since the app does not know what you held then. The
  Portfolio page's ranges start at your first record and say so.
- **Dividends**: an estimate per year and per holding, from your trades (shares held on each ex-date) and
  Yahoo's dividend history, before tax. A holding Yahoo could not answer for is named, not counted as zero.
- **Watchlist notes and price alerts**: ✎ on a watchlist row (or "Price alert" on a stock page) sets a note
  and an "under" and/or "over" price. Each level is sent once as an alert when reached (Settings > Alerts
  must be on); change the price to be told again. On the phone a reached level is shown, with no
  notification.
- **Calendar**: the rates strip under the totals opens it: the Fed's range, the 10-year yield, inflation and
  jobs releases, and your holdings' earnings and dividend dates.
- **Filings card**: besides company insiders and famous funds, it lists officials' reported buys and sales
  of your holdings (House, Senate, executive branch) once the Insiders tab has read those reports.
  Amounts are the reported ranges, and a spouse's or joint account says so.

### Any stock, one page

<img src="readme/f-stock.webp" alt="Stock page for a made-up company: price, one-year chart, and who among insiders and officials bought or sold it" width="100%">

Click any holding (or search any symbol) for its chart from one day to five years, your position, key
numbers, the trend, and **who with inside knowledge or political power traded it**. Two switches under
the chart drop small markers on the trade days: officials' trades and company insiders' trades.

<br>

### Full chart (PC)

<img src="readme/f-chart.webp" alt="Full chart page: a made-up stock's daily candles with 50- and 200-day averages, support and resistance zones, volume and RSI, officials' trades marked, and what the chart shows on the side" width="100%">

**Full chart** next to a stock's chart opens a large charting page:

- **Chart types:** candles, hollow candles, Heikin-Ashi, OHLC bars, line, area, baseline.
- **Bars and ranges:** 1-minute to monthly bars, any range from one day to the whole history (or type one, like `18m`).
- **24 indicators**, each with settings you can change:
  - on the price: moving averages (simple, exponential, weighted, Hull), VWAP, Bollinger Bands®, Keltner and
    Donchian channels, Ichimoku, Parabolic SAR, Supertrend, support and resistance zones (shaded price bands where
    past swing highs and lows bunched together; stronger and more recent ones are darker; past turning points, not
    a forecast);
  - in their own panes: RSI, MACD, stochastic, ADX, CCI, Williams %R, rate of change, OBV, money flow,
    Chaikin money flow, ATR, standard deviation.
- **Scales and compare:** price, log, percent and index-to-100 scales; compare with other symbols (SPY, QQQ...).
- **Drawings:** horizontal lines, trend lines, Fibonacci retracements and a measure tool, with a magnet,
  undo/redo and keyboard shortcuts.
- **Marks:** your own trades and average cost, dividends and splits, and officials' or insiders' trades.
- **Visible range stats:** change, high and low, distance from the high, biggest drop, yearly volatility and
  average volume, for the bars on screen.
- **Snapshot** saves the chart as an image.

**Only in ProjectInvest** (the side panel's *ProjectInvest layers*, built on this app's own engines and data):

- **What followed look-alikes:** the last 3 months are matched against past periods of many stocks
  (`packages/pattern_engine`), and the spread of what followed is drawn ahead of the last bar. Each horizon is shown
  next to what *any* period did; the lines stay grey when the look-alikes did no better or worse than random periods.
- **Usual time of the day's low** (`packages/intraday_timing`): shaded on intraday bars only when it beats chance
  (lightly for a weak hint), always with the chance baseline.
- **What the chart shows:** the chart in plain words (averages, 52-week range, RSI, MACD, volume, streaks), facts only.
- **Your position on the chart:** your trades, average cost, and your P/L at the price and date under the cursor
  (from your own trades), plus your P/L change over the bars on screen.
- **Your advisor reports** on the day they were written, with how the price moved since; **earnings** days;
  **news** on the bar it came out in; officials' and company insiders' trades.
- **Month by month:** each calendar month's average move and share of up years, next to the share of all months.
- **Advisor on the chart** (chart sessions): talk with the advisor right on the chart. It explains what it sees and
  draws it on its own layer (numbered levels, bands, trend lines, zones and notes; "#3" in its text picks out
  drawing 3), adds the indicators it talks about, shows examples from the past (with a way back) and compares
  symbols, one teaching step at a time (Back / Next). Every reading comes with the price that would prove it
  wrong. You steer it: point at a bar, select a span, draw your own lines and ask about them, tap its follow-up
  questions, or press "?" next to an indicator to have it taught on your chart; keep any of its lines as yours. Each question carries a
  compact summary of the chart (the price summary only when the chart changed), so answers are quick and cheap.
  The session is saved per symbol and comes back with its drawings.

Settings and drawings stay in your browser; prices are read live and never saved.

<br>

## Timing

<img src="readme/f-timing.webp" alt="Timing page: on 57% of days the low came between 12:30 and 14:30, against 19% by chance alone, labelled a real tendency" width="100%">

**"At what time of day is this stock usually at its lowest?"** Pick any symbol and get an answer like
*"On 66% of days the low came between 12:00 and 13:30"*, with charts that compare the days.
It runs without the AI, on the PC and on the phone.

The catch, and the fun part: **every share of days is shown next to what chance alone would give.**
Stocks swing most right after the open, so the day's low *and* high land there in every stock. The
baseline keeps that clock, and only a real habit of dipping at a certain time beats it. A window is
labelled a **real tendency** only if it beats that baseline after correcting for having tried every
window, *and* holds on the newest days it was not chosen on. Anything weaker is never called a pattern.

The same page answers a second question, **close or next morning?** (buy near the close or at the next
open), and has a day-by-day heat map where a real habit shows up as a column of L's. Details:
[packages/intraday_timing](../packages/intraday_timing/README.md).

On the PC the page also has **Pattern history**: past periods whose price moved like the stock's recent
stretch, what followed, and whether that differs from any random period.

<br>

## Insiders

<img src="readme/insiders.webp" alt="Insiders tab sources: US House, US Senate, OGE 278-T, SEC Form 4, 13F funds, EU Parliament, UK MPs, and an open dataset for scanned reports" width="100%">

<img src="readme/f-insiders.webp" alt="Insiders tab: totals for the year and the newest reports, each with how late it was filed" width="100%">

Who with power or inside knowledge bought or sold what, from official disclosures:

- **US House**: every Periodic Transaction Report (STOCK Act), read live from the Clerk of the House.
  Trades appear as each report is read (newest reports first, a few seconds for the first ones); the
  list of reports is re-checked every 15 minutes, so a new filing shows up shortly after the Clerk posts
  it. Late reports (over 45 days) and mistyped dates are flagged; trades repeated by an amended report
  are counted once. "What stands out" lists stocks several members bought or sold.
- **US Senate** (optional): Periodic Transaction Reports from efdsearch.senate.gov, merged with the
  House. Off until you tick the Senate site's terms in Settings > Data sources (personal, non-commercial
  use). The Senate site refuses some countries and networks outright (browser included); the app then
  says so.
- **US President and executive branch**: OGE Form 278-T trade reports posted by the Office of Government
  Ethics (President, Vice President, cabinet, agency heads), read live. Reports OGE releases only on
  request (Form 201) are listed.
- **EU Parliament**: every sitting MEP (Parliament open data) and the holdings section of their latest
  declaration of private interests (holdings, paid outside work, board seats), as written. The
  Parliament's site turns away Python's HTTP client but serves `curl` (and its robots.txt allows these
  pages), so the app uses the system's `curl` for them.
- **UK MPs**: declared shareholdings from the Parliament register (the UK publishes holdings, not trades).
- **Companies**: officials who traded the stock, and the company's own insiders (Form 4, buys and sells
  separated from awards and option exercises; trades under a pre-arranged 10b5-1 plan are marked). With
  a contact name and email in Settings > Data sources they come straight from the SEC (the SEC requires
  a contact on automated requests; it stays in your local settings); without one, from Yahoo Finance's
  shorter list. Plus the biggest funds with their latest change.
- **Whales** (needs your SEC contact in Settings): big buys and sells by company insiders and 10% owners
  ($1M and up, Form 4) and 5% filings (Schedules 13D/13G), today and the business day before, a few
  minutes after they are filed. Only what the filings say: the company of a 5% filing is the one its
  header names, each share class is its own row, and filings that could not be read are counted on the
  page. Well-known investors are starred. Reading starts when the Insiders page opens.
- **Funds**: tap a famous investor (Warren Buffett, Michael Burry, Bill Ackman, Cathie Wood and 25 more), type
  their name in either search box, or search any fund at the SEC, and see the fund's latest Form 13F as a pie:
  holdings at the quarter's end with amendments applied, what is new, added, cut or sold since the
  quarter before (stock splits are not counted as buys), and a warning when the filing's own totals do
  not add up. Each famous investor is tied to their fund's SEC filer number, and the app checks the SEC's own
  name for it before showing anything. A 13F is the fund's US-listed holdings, not the person's whole wealth.
  An official's page also has a pie of what they bought or sold (low end of the ranges).
- **Reports the app cannot read itself** are filled in, and marked as such: scanned paper House
  reports, the President's scanned reports, and the Senate when its site refuses your network come from
  [kadoa's open dataset](https://github.com/kadoa-org/congress-trading-monitor) of the same official
  filings (the latest ~3 months, refreshed daily). On the PC, the AI can also read any other scanned
  report when you click **Read with AI**: it reads the page images, every row is checked, and unclear
  rows are left out.
- **Deep check with AI**: the advisor uses the same data (`python -m invest.tools officials ...`,
  compact output) and adds what the tools cannot read (other countries, request-only OGE reports, and
  the Senate if it is off).

Amounts are ranges, as filed; spouse and joint trades say whose account it was; nothing here calls a
trade illegal. **Nothing is stored on your machine**: it is read from the sources and kept in memory
while the app runs.

<br>

## Planets (PC and phone)

<img src="readme/f-planets.webp" alt="Planets: a made-up market of 180 fictional stocks as dots grouped by sector, with each sector's move today" width="100%">

A market as a planet: **sectors are clusters, stocks are dots** (size: market cap, colour: today's move). Your
holdings glow, a dashed ring marks earnings in the next three weeks, and hovering a stock draws lines to the stocks
whose daily moves go together with it beyond the market (a year of prices). S&P 500, NASDAQ-100 and your portfolio
are ready; **＋ Market** lists 19 markets to add as planets (Dow 30, S&P 400 and 600, TSX 60, FTSE 100 and 250, DAX,
MDAX, CAC 40, Euro Stoxx 50, AEX, IBEX 35, FTSE MIB, OMX Stockholm 30 and Helsinki 25, PSI, TA-35), and **＋ New planet**
merges several into one, adds any stocks you search for, or keeps only some sectors.

The planet's **outline** is green when the planet as a whole is up and red when it is down, and the **% above it** is
that move: the planet's total value against the previous close, each stock weighted by its market cap (on your
portfolio planet, by your holding). Point at it for how many stocks it counts.

- **Drag a sector or a stock off the planet** to open it: a sector shows charts (against the S&P 500, its biggest
  moves, where its stocks sit from bearish to bullish, the next earnings days, a few headlines); a stock opens its page.
- **Circle an area** (◌, or Shift-drag) to list its stocks or make a new planet from them.
- **Bearish · Bullish** splits the planet: each stock moves left or right by the app's own checks, never by AI:
  analysts' mean rating, trend (200-day average, 52-week high), 12-month momentum against the planet's median, the EPS
  forecast, and your saved advisor scan (counts double). Click a stock for each check's number; **Ask AI** is optional.
- **▶** replays the last six months (dots' colour: the move since the start, size: the price then; the outline and
  the % above the planet: its move on the day shown).

Member lists are read live from each index's Wikipedia list (facts only: ticker, name, sector), prices and ratings
from Yahoo Finance; all of it stays in memory.
The phone app has Planets too (no AI there: no Ask AI and no advisor-scan check); it starts on your portfolio.

<br>

## The advisor

<img src="readme/advisor.webp" alt="An advisor report shown as a map: the stance, the bull and bear share, and each area's facts around the stock" width="100%">

<sub>Illustration: the signals shown are examples of the format, not a call on any stock.</sub>

```bash
claude            # in this folder, then:  /invest analyze NVDA
```

### A picture for each question

<img src="readme/advisor-race.webp" alt="NVDA or AMD, drawn as a race: one lane per question, such as who is growing faster, with the winner of each round" width="100%">

A full scan is a map. Other questions get their own picture, in the chat and in reports:

| You ask | You see |
|---|---|
| Which is better, NVDA or AMD? (up to 4) | **A race**: one round per question (growth, profit, price, debt, the last year, calm), with the winner of each |
| Is it a good price now? | **A hill** from the year's low to its high, with flags for the average, the analysts' target and what you paid |
| Why did it move? | **Pushes**: how much came from the market, from its sector and from the company itself, beside that day's news |
| How does it make money? | **Streams**: where each $100 of sales goes, and what it keeps |
| What dipped? What should I look at? | **A treasure map**: healthy companies against how far they fell |
| What moved my portfolio today? | **A tug of war** between your holdings |
| Am I too concentrated? | **100 coins**: your money, one coin per 1% |
| How is the market? | The same tug of war, between the 11 sectors |
| Do its own people buy? | **A scale**: bought against sold |
| Is there a best time to buy? | **A clock** of the day, always beside what chance gives |

Touch any part to read what it means. The figures and the sentences in a picture are made by the app from the data;
the AI picks which one to show and explains it. Comparing two scans opens with the race too.

### The advisor's AI

| Choice | Runs | Account | Web search |
|---|---|---|---|
| Claude (default) | Claude Code CLI | your Claude subscription, no API key | yes |
| ChatGPT | OpenAI Codex CLI | your ChatGPT subscription, no API key | when the CLI offers it |
| Gemini | Gemini CLI | your Google account, no API key | yes |
| Ollama | your running Ollama (this PC or another) | none, free and private | no |
| OpenAI / Gemini / Anthropic API | the app's own tool loop | an API key (pay per use; Gemini has a free tier) | no |

Connecting takes one step. The first time you run `start.py`, it asks which one to use and signs you in right in
the terminal: a browser page for ChatGPT, the CLI's own sign-in for Claude and Gemini, a list of Ollama's models, or
a hidden prompt for a key. Or later, on the Advisor page or in Settings > Advisor, press a tile: ChatGPT's sign-in
opens in the browser by itself, Claude and Gemini show the one command to run, and the API choices show their key
link and a paste box. The app never installs or downloads anything: a missing program gets the command to run
yourself. Ollama is used as it is: the one running on this PC, or on another PC at the address you set under it
(that Ollama must listen on the network, `OLLAMA_HOST=0.0.0.0`, and allow port 11434), with one of the models it
already has, picked from its list; "Thinking" lets the model think before it answers (off = `--think=false`).

**Model per question** (Settings > Advisor): pick a model for quick asks, the chart, the map and the full scan, or
"Other…" to type one ("Opus 5.6" is saved as `claude-opus-5-6`). It is saved at once and used from the next question;
under each answer you see the model that wrote it. Every choice gets the same advisor
instructions and data tools. Claude Code is limited by its permission list. Codex and Gemini run in their own sandbox
in the project folder. The tool loop can only run the data tools, read the advisor's files, write report drafts and
open https pages. API keys are kept in your data folder (or read from `OPENAI_API_KEY` / `GEMINI_API_KEY` /
`ANTHROPIC_API_KEY`) and are never shown back in full.

The **Advisor** tab has a chat box that runs the chosen AI (by default `claude -p`, headless Claude Code) on your
machine and streams the answer back. Every analysis is saved as a report you can reopen later. Chats are saved on
your PC the moment you send a message (Advisor > Chats): the advisor keeps working if you close the
page, and any chat can be reopened and continued. On wide screens a **Quick ask** panel sits on the
right of every page (a button on smaller ones): short answers with live data, in the same conversation
as the Advisor tab.

### What it scans for each stock

| # | Section | Data |
|---|---|---|
| 1 | Company | Profile, valuation, margins, latest quarter, next earnings date (Yahoo) |
| 2 | Analysts | Analyst mix, price targets, up/downgrades; labelled: estimate revisions, target dispersion. Credit ratings come from web search |
| 3 | Price & positioning | Returns and drawdown; labelled: trend vs the sector, the reaction to the last results (dated by the SEC filing), short interest (FINRA's public files) |
| 4 | Insiders & funds | Open-market buys vs sales (grants excluded), 13F top holders; labelled: opportunistic insider buyers/sellers (SEC Form 4, routine and 10b5-1 trades left out) |
| 5 | Government | Money from the governments that matter for the company: its home government first (stakes, grants, subsidies, contracts), then others where it builds or sells (e.g. US CHIPS Act grants to a foreign chip maker). US federal contracts from USAspending.gov; the rest, Congress trades and policy from the web |
| 6 | Financial health | Annual + quarterly figures, FCF, EPS surprises; labelled from SEC filings: dilution, Piotroski F, solvency, red-flag filings, offerings, IPO lock-up |
| 7 | News | Company headlines, plus web search for **world** (rates, tariffs, wars), **country** and **sector** |
| 8 | Competitors | Auto peers (Yahoo industry leaders, editable) side by side, plus their recent moves from the web |

Each label (bull, bear or none) comes from a fixed, published rule ([advisor/signals.md](advisor/signals.md)):
it tilts the odds, it never predicts. The verdict weighs one vote per section (trend, earnings reaction and revisions
count as one), and a severe red flag (a restatement, a late filing, a going-concern doubt) forces low confidence.
The SEC labels need your SEC contact in Settings > Data sources; without it they say so.

"What should I buy now?" first runs a market screener (`scan`: dip / long-term / momentum / value on the
S&P 500, Nasdaq-100, all US stocks or your watchlist), then the full scan on the top 3 to 5.

**Reports are short**: a summary, then one signal per area (bullish / bearish / neutral / mixed), 2 to 5
facts each with source links, and charts where they help. The AI's own opinion is hidden behind a
**Show AI opinion** button. You decide.

**Accuracy guards.** `quote` gives live prices with the time of the last trade; every `brief` lists what
is stale and must be re-checked (`freshness.must_check`); and `report save` compares the report's prices
with the market and refuses a report that is off by more than 1.5% or states facts without a source.
Saved reports show the verified price and time.

### Data tools

```bash
python -m invest.tools --help
python -m invest.tools brief NVDA                       # the whole scan's data in one call (~1.7k tokens)
python -m invest.tools scan --style dip --universe sp500
python -m invest.tools patterns-build --universe sp500  # optional: full-universe pattern search (Timing page)
```

### Settings that control the AI

<img src="readme/f-settings.webp" alt="Settings: the investor profile is empty until you fill it in; scans and alerts are off by default" width="100%">

- **Investor profile** (risk, horizon, style, sectors to avoid, max position) is empty until *you* fill
  it in. The advisor never makes one up.
- **AI portfolio edits**: "only when I ask" (default) or "never". Edits also need an explicit
  `--user-asked` flag in the tool, and the web chat only allows them under the first setting.
- **Daily report / alerts**: off by default. Alerts (big moves) use no AI. The daily report runs Claude
  Code at the time you set, while the server is running.

<details>
<summary><b>Optional: fewer permission prompts in the terminal</b></summary>

<br>

Claude Code asks before running each tool command. To pre-approve the read-only data tools, add this to
`.claude/settings.local.json` (git-ignored) yourself:

```json
{ "permissions": {
    "allow": ["Bash(python -m invest.tools brief:*)", "Bash(python -m invest.tools portfolio:*)",
              "Bash(python -m invest.tools scan:*)",
              "Bash(python -m invest.tools report:*)", "Write(/.inbox/**)", "WebSearch", "WebFetch"],
    "ask": ["Bash(python -m invest.tools edit:*)"] } }
```

</details>

<br>

## The phone app

<img src="readme/phones-1.webp" alt="The Android app: portfolio donut, holdings list, a stock page, and the same portfolio with money amounts hidden" width="100%">

The same app runs on Android with **no server**: the portfolio lives on the phone, and prices come
straight from Yahoo. It has Portfolio, Watchlist, Timing, Insiders and Planets; the advisor is PC only. Moving
your portfolio across takes one transfer code (Export here, Import there), a QR code shown here and scanned
by the phone (Settings > Backup & move > Move by QR code, either way), or point the phone at this PC with
**My PC server** mode.

The phone app is built from the [`ProjectInvest-Phone`](../../../tree/ProjectInvest-Phone) branch (same
screens, plus the Android project). Install, modes and setup are in that branch's `docs/PHONE.md`.

<br>

## Privacy

- The server binds to `127.0.0.1` only. To reach it from the phone, it refuses to listen beyond your PC
  without an access token.
- Everything personal lives in `data/` (or `$INVEST_DATA_DIR`): the SQLite portfolio, settings, reports
  and downloaded price stores. **`data/` and `.env` are git-ignored.**
- No API keys are needed. Optional keys go in `.env` (see `.env.example`), never in code.
- Insider data is read live and kept in memory only.

<br>

## How it is built

```
backend/invest/           FastAPI app, portfolio math, price provider, settings, reports,
                          web-chat bridge (chat.py), optional scheduler (scheduler.py)
backend/invest/tools/     advisor data tools (python -m invest.tools)
backend/invest/disclosures/  Insiders: House, Senate, OGE, SEC, EU, UK readers (in memory only)
.claude/skills/invest/    the /invest Claude Code skill
web/                      React + Vite + Recharts dashboard (web/src/chart: the full chart page's indicators; web/src/local: the phone's data layer, also
                          used by the PC's export/transfer code; the Android project is on the Phone branch)
packages/pattern_engine/  historical pattern search (the Timing page's pattern history)
packages/intraday_timing/ time-of-day statistics for the Timing page (ported to the phone in web/src/local/timing.ts)
tests/                    offline tests (fake price provider)
start.py                  one-command start on every system; its first run makes ./start.sh or start.bat
```

## Development

```bash
source .venv/bin/activate
pytest -q tests                            # backend, offline
(cd packages/pattern_engine && pytest -q)  # pattern engine
(cd packages/intraday_timing && pytest -q) # time-of-day statistics
(cd web && npm test && npm run build)      # web: tests and a strict TypeScript build
python3 start.py --dev                     # Vite hot reload on :5173, API on :8765
```

Before pushing, run everything CI runs with one command:

```bash
scripts/check.sh      # privacy check, all tests (also as if today were every weekday, a year end and a leap day), web build
```

On Windows, run it from Git Bash: `bash scripts/check.sh` (it finds `.venv\Scripts\python.exe`).

CI runs this same script on every push, on Ubuntu and on Windows, so a green run here means a green CI.
Both jobs also run `start.py` and check that the server answers and that it made only that system's start file.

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

<br>

## Third-party notices

See [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). The full chart page uses **TradingView Lightweight Charts™** (Apache License 2.0):
Copyright (c) 2026 TradingView, Inc., https://www.tradingview.com/. The library's attribution logo stays on
the chart. ProjectInvest is not made or endorsed by TradingView. TradingView® is a registered trademark of TradingView, Inc.
Bollinger Bands® is a registered trademark of
John Bollinger. The indicator math is written for this project from the published formulas (`web/src/chart/indicators.ts`).

<div align="center">
<sub>ProjectInvest shows data and sources. It does not give financial advice, and you make every decision. Prices come from
Yahoo Finance's public data, unofficially: ProjectInvest is not affiliated with Yahoo, and the data is for your personal use.</sub>
</div>
