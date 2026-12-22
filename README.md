<div align="center">

https://github.com/user-attachments/assets/88b5d1bb-9461-44d8-a88c-dc3731d23142

<a href="#quick-start"><img src="docs/readme/btn-linux.png" alt="Linux and macOS: python3 start.py" height="52"></a>
<a href="docs/GUIDE.md#on-windows"><img src="docs/readme/btn-windows.png" alt="Windows: py start.py" height="52"></a>
<a href="../../tree/ProjectInvest-Phone"><img src="docs/readme/btn-phone.png" alt="The Android app (ProjectInvest-Phone branch)" height="52"></a>

<br>

<b>Your own investing terminal: every number you need, and an AI advisor to talk it through.</b><br>
Your portfolio, charts, insider and fund trades and the economy's calendar in one place, on your own computer.<br>
No account and no API keys. The advisor uses an AI you already have, or a local Ollama model.

</div>

## Features

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/readme/card-portfolio.webp" alt="Portfolio page" width="100%"><br>
<b>Portfolio</b><br>
Value, profit and loss, and every holding as its own slice, against the S&P 500 or any index you pick.
</td>
<td width="50%" valign="top">
<img src="docs/readme/card-chart.webp" alt="Full chart with support and resistance zones" width="100%"><br>
<b>Full chart</b><br>
Candles, 24 indicators with support &amp; resistance zones, drawings, and an advisor that draws on the chart.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/readme/card-planets.webp" alt="Planets: a market as sectors and stocks" width="100%"><br>
<b>Planets</b><br>
A whole market at a glance: sectors are clusters, stocks are dots. Split it bearish to bullish, replay six months.
</td>
<td width="50%" valign="top">
<img src="docs/readme/card-timing.webp" alt="Timing page" width="100%"><br>
<b>Timing</b><br>
When in the day a stock tends to make its low or high, next to what chance alone would give. Pattern history finds past stretches that moved like today's and shows what came next.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/readme/card-insiders.webp" alt="Insiders tab" width="100%"><br>
<b>Insiders</b><br>
What officials, company insiders and big funds bought or sold, read live from the official filings.
</td>
<td width="50%" valign="top">
<img src="docs/readme/card-advisor.webp" alt="An advisor report shown as a map of its eight areas" width="100%"><br>
<b>Advisor</b><br>
Ask about a stock or your portfolio. It checks eight areas (company, analysts, price, insiders, government, finances, news, competitors) and links each fact to its source. Comparisons, price moves and your portfolio get pictures of their own.
</td>
</tr>
</table>

Also:
- a page for any stock: analysts, financials, filings and officials' trades
- a watchlist with notes and price alerts
- a calendar with rates, inflation, jobs, and your holdings' earnings and dividends
- dividend income per year and per holding
- import from your broker's CSV file

## On your phone too

<img src="docs/readme/phones-1.webp" alt="The Android app: portfolio donut, holdings list, a stock page, and the same portfolio with money amounts hidden" width="100%">

Portfolio, Watchlist, Timing, Insiders and Planets on Android. The phone needs no server: your portfolio is stored on it, and you can move it from the PC with a QR code.
Get it from the [`ProjectInvest-Phone`](../../tree/ProjectInvest-Phone) branch.

## Requirements

- Windows 10/11, macOS or Linux
- Python 3.10+ and Node.js 20+ (or just Docker)
- For the advisor (optional): Claude Code, ChatGPT, Gemini, or Ollama

## Quick start

Get the code (the green **Code** button: `git clone` it or download the ZIP), then in its folder:

```bash
python3 start.py
```

On Windows: `py start.py`. It sets up its own Python environment, builds the web app and opens **http://127.0.0.1:8765**
(the first run downloads its packages and takes a few minutes). Ctrl+C stops it. The first run offers to connect an AI
for the advisor. To update: `git pull`, then start it again.

### With Docker

```bash
docker compose up -d
```

Then open **http://127.0.0.1:8765**. Your data stays in the `projectinvest-data` volume across updates
(`git pull && docker compose up -d --build`). Set your time zone with `TZ=Europe/London docker compose up -d`.
In Docker the advisor uses Ollama on your computer ([setup](docs/GUIDE.md#with-docker)); Claude Code and the other
AI programs need `start.py`.

## Privacy

- The server listens on `127.0.0.1` only. It fetches prices from Yahoo and filings from official sites; your portfolio is never uploaded.
- Advisor questions go to the AI you picked, and only when you ask one.
- Your portfolio, settings and reports live in `data/`, which is never committed.
- Insider filings are read live and kept in memory only.

## Documentation

The **[full guide](docs/GUIDE.md)** covers every page, the advisor's AI choices and data tools, the phone app,
and how to work on the code.

## License

[AGPL-3.0-or-later](LICENSE).

<sub>Third-party software and notices: <a href="THIRD_PARTY_NOTICES.md">THIRD_PARTY_NOTICES.md</a>.</sub>

> [!NOTE]
> ProjectInvest shows data and where it came from. It is not financial advice: every decision is yours.
> Prices come from Yahoo Finance's public data, unofficially: ProjectInvest is not affiliated with Yahoo, and the data is for your personal use under Yahoo's terms.
