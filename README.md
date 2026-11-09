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

There are three ways to enter a holding, and you can mix them per stock:

| Mode | You type | Notes |
|---|---|---|
| Shares | `10 AAPL`, optional avg buy price | Without a price, P/L shows "—" rather than a guess |
| Money amount | `$5,000 in AAPL`, optional total paid | Converted to shares at today's price |
| Trade log | every buy/sell with date, price, fee | Average-cost method, realized P/L |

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

## Privacy

- The server binds to `127.0.0.1` only.
- Everything personal lives in `data/` (or `$INVEST_DATA_DIR`): the SQLite portfolio,
  settings, reports and downloaded price stores. **`data/` and `.env` are git-ignored.**
- No API keys are needed. Optional keys go in `.env` (see `.env.example`), never in code.

## Layout

```
backend/invest/          FastAPI app, portfolio math, price provider, settings, reports
web/                     React + Vite + Recharts dashboard
packages/pattern_engine/ historical pattern search (advisor scan #1)
tests/                   offline tests (fake price provider)
start.sh                 one-command start
```

## Development

```bash
source .venv/bin/activate
pytest -q tests                           # backend, offline
(cd packages/pattern_engine && pytest -q) # pattern engine
./start.sh --dev                          # Vite hot reload on :5173, API on :8765
```

CI runs one light Ubuntu job: the offline tests and the web build.
