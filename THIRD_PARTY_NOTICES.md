# Third-party notices

ProjectInvest's own code is described in the README. The PC web app also bundles:

| Software | Version | License | Used for |
|---|---|---|---|
| TradingView Lightweight Charts™ | 5.3.0 | Apache-2.0 | the full chart page |
| fancy-canvas (by TradingView) | 2.1.0 | MIT | a dependency of the above |
| tslib parts (Microsoft Corporation), inside Lightweight Charts | | 0BSD | a dependency of the above |
| QR Code Generator for JavaScript (qrcode-generator), Copyright (c) 2009 Kazuhiko Arase | 2.0.4 | MIT | the QR code that moves your portfolio to the phone (Settings) |
| PDF.js (pdfjs-dist, Mozilla) | 6.5.438 | Apache-2.0 | reading official disclosure PDFs in the browser (Insiders, shared with the phone) |

TradingView Lightweight Charts™, Copyright (c) 2026 TradingView, Inc., https://www.tradingview.com/.
The library's attribution logo stays on the chart. ProjectInvest is not made or endorsed by TradingView.
TradingView® is a registered trademark of TradingView, Inc. Bollinger Bands® is a registered trademark of John Bollinger.
QR Code is a registered trademark of DENSO WAVE INCORPORATED.

The full license texts ship with the app in [`web/public/third-party-licenses.txt`](web/public/third-party-licenses.txt)
(served at `/third-party-licenses.txt`, linked under the chart). Other packages the web app and backend use are listed
in `web/package.json` and `pyproject.toml` with their own licenses.

The indicator math (`web/src/chart/indicators.ts`) is written for this project from the published formulas.
