<div align="center">

<img src="docs/readme/hero-pc.webp" alt="ProjectInvest: your own investing terminal, with every number you need and an AI advisor to talk it through" width="100%">

<br>

<img src="https://img.shields.io/badge/runs%20on-your%20PC-3987e5?style=flat-square&labelColor=1a1a19" alt="Runs on your PC">
<img src="https://img.shields.io/badge/API%20keys-none%20needed-199e70?style=flat-square&labelColor=1a1a19" alt="No API keys needed">
<img src="https://img.shields.io/badge/advisor-Claude%20·%20ChatGPT%20·%20Gemini%20·%20Ollama-9085e9?style=flat-square&labelColor=1a1a19" alt="Advisor: Claude, ChatGPT, Gemini or Ollama">
<img src="https://img.shields.io/badge/Linux%20·%20macOS%20·%20Windows%20·%20Android-c98500?style=flat-square&labelColor=1a1a19" alt="Linux, macOS, Windows and Android">

<br><br>

<a href="#quick-start"><img src="docs/readme/btn-linux.png" alt="Linux and macOS: python3 start.py" height="52"></a>
<a href="docs/GUIDE.md#on-windows"><img src="docs/readme/btn-windows.png" alt="Windows: py start.py" height="52"></a>
<a href="../../tree/ProjectInvest-Phone"><img src="docs/readme/btn-phone.png" alt="The Android app (ProjectInvest-Phone branch)" height="52"></a>

<br>

<b>Your own investing terminal: every number you need, and an AI advisor to talk it through.</b><br>
Your portfolio, charts, insider and fund trades and the economy's calendar in one place, on your own computer.<br>
No account, no subscription, no data on anyone's server.

</div>

<br>

## What you get

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/readme/card-portfolio.webp" alt="Portfolio page" width="100%"><br>
<b>Portfolio</b><br>
Live value, profit and loss, and every holding as its own slice. Your data stays on your disk.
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
When in the day a stock tends to make its low or high, always shown next to what chance alone would give.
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
Ask about a stock or your portfolio. It gathers the facts from eight angles, each with its source, and talks it through with you.
</td>
</tr>
</table>

<sub>All pictures use made-up companies and simulated prices.</sub>

**Also inside:** a watchlist with notes and price alerts · a page for any stock (analysts, financials, filings, officials'
trades) · a calendar with interest rates, inflation, jobs and your holdings' earnings and dividends this week · your
return against the S&P 500 or any index · dividend income · import from your broker's CSV · alerts for big moves and price levels.

## On your phone too

<img src="docs/readme/phones-1.webp" alt="The Android app: portfolio donut, holdings list, a stock page, and the same portfolio with money amounts hidden" width="100%">

Portfolio, Planets, Timing and Insiders on Android, with no server: the portfolio lives on the phone. Move it across with one code.
Get it from the [`ProjectInvest-Phone`](../../tree/ProjectInvest-Phone) branch.

## Quick start

```bash
python3 start.py
```

On Windows: `py start.py`. It installs everything and opens **http://127.0.0.1:8765**.
You need Python 3.10+ and Node.js 20+. The first run offers to connect an AI for the advisor (optional).

### With Docker

```bash
docker compose up -d
```

Then open **http://127.0.0.1:8765**. Your data stays in the `projectinvest-data` volume across updates
(`git pull && docker compose up -d --build`). Set your time zone with `TZ=Europe/London docker compose up -d`.
In Docker the advisor uses Ollama on your computer ([setup](docs/GUIDE.md#with-docker)); Claude Code and the other
AI programs need `start.py`.

## Private by design

- Runs on `127.0.0.1`: nothing leaves your computer unless you ask.
- Your portfolio, settings and reports live in `data/`, which is never committed.
- Insider filings are read live and kept in memory only.

## Learn more

The **[full guide](docs/GUIDE.md)** covers every page, the advisor's AI choices and data tools, the phone app,
and how to work on the code.

## License

ProjectInvest is free software under the [GNU Affero General Public License v3.0 or later](LICENSE).
You may use, change and share it; if you share a changed version, or run one for others over a network,
you must make its source available under the same licence.

<sub>Third-party software and notices: <a href="THIRD_PARTY_NOTICES.md">THIRD_PARTY_NOTICES.md</a>.</sub>

<br>

<div align="center">
<sub>ProjectInvest shows data and sources. It does not give financial advice, and you make every decision.</sub>
</div>
