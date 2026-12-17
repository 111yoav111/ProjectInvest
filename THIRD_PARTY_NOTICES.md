# Third-party notices

ProjectInvest's own code is described in the README. The phone app also bundles:

| Software | Version | License | Used for |
|---|---|---|---|
| jsQR | 1.4.0 | Apache-2.0 | reading the PC's QR code (Settings > Scan from PC) |
| PDF.js (pdfjs-dist, Mozilla) | 6.5.438 | Apache-2.0 | reading official disclosure PDFs (Insiders) |
| QuickJS (in @capacitor/background-runner) | 2025-04-26 | MIT | running the alert checks in the background |
| AndroidX, Kotlin standard library | (with Capacitor) | Apache-2.0 | the Android app framework |

QR Code is a registered trademark of DENSO WAVE INCORPORATED. The full license text ships with the app in
[`web/public/third-party-licenses.txt`](web/public/third-party-licenses.txt). Other packages are listed in
`web/package.json` with their own licenses.
