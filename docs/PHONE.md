# ProjectInvest on Android

The phone app is the same dashboard, packaged as an Android APK. There's **no server
and no hosting cost**: your portfolio is stored only on the phone, and live prices come
straight from Yahoo, the same source as the PC app.

| Part | Where it runs |
|---|---|
| Portfolio, prices, charts | On the phone (or, optionally, your PC server) |
| AI advisor (`/invest`) | **PC only.** The phone app is portfolio, watchlist and settings |

## 1. Install

1. Get the APK: on GitHub, **Releases** → the latest `phone-v…` → download the `.apk` on your phone.
   (New builds: push a tag, see §5.)
2. Open it and allow "install unknown apps" for your browser when Android asks.
3. Open **ProjectInvest** → **Import** and paste your holdings, a broker CSV, or a transfer code from
   the PC (PC: **Portfolio → Export → Copy code**). Or **+ Add holding** for one at a time.
   The other way works the same: phone **Export → Copy code**, then **Import** on the PC.

Everything stays in the app's private storage: no Google cloud backup (it's switched off),
nothing uploaded. To move to a new phone: **Settings → This phone → Copy backup** /
**Restore from clipboard**.

## 2. Data source modes (Settings → This phone)

- **On this phone** (default): no setup.
- **My PC server**: the app shows your home ProjectInvest instead (same portfolio as the PC). Run the server with a token on your PC:
  ```bash
  python -m invest serve --host 0.0.0.0 --token <a long random token>
  ```
  Then enter `http://<PC address>:8765` and the token in the app. Use
  [Tailscale](https://tailscale.com) (free) so the phone reaches the PC privately from
  anywhere, and the connection is encrypted. Without a token the server refuses to listen
  beyond your PC.

## 3. The advisor

The AI advisor is not in the phone app: it runs Claude Code on your PC (the **Advisor** tab and
the quick-ask panel of the PC app, or `/invest` in a terminal).

## Insiders on the phone

The Insiders tab works on the phone without the PC. The phone reads the official reports itself:

- **Officials (US House)** and **Executive** (President, cabinet, agency heads): the last 4 months of trade
  reports, newest first, shown as they arrive. **Load 4 more months** reads further back (up to 24 months);
  reports already read are reused. Three downloads at a time and one PDF read at a time keep it light.
- **UK MPs** and **EU** work as on the PC.
- **Companies**: officials who traded the stock, plus the company's own insiders (open-market buys and sells
  separated from awards and gifts) and its biggest holders, from Yahoo Finance.
- **Senate** and **scanned reports** (paper House reports, the President's scanned reports): the phone cannot
  read these itself, so they come from kadoa's open dataset of the same filings (the latest ~3 months), marked as such.
- Not on the phone: the AI (deep check, reading other scanned reports). With the data source set to **My PC server**, the tab shows the PC's full version.

Nothing is saved on the phone: reports are kept in memory while the app is open.

## 4. Security options (Settings → This phone)

- **Lock with fingerprint / phone PIN**: off by default. When on, it asks on open and after
  1 minute in the background.
- **Hide money amounts**: shows `••••` instead of amounts; percentages stay.

## 5. Building a new APK (on demand)

Builds run on GitHub only when you ask, so normal CI stays cheap. Any of these works:

- **From the phone**: GitHub → your repo → **Releases → Draft a new release** → new tag
  `phone-v0.1.1`, target branch `ProjectInvest-Phone` → **Publish**. The APK is attached to
  that release a few minutes later.
- **From the PC**: `git tag phone-v0.1.1 && git push origin phone-v0.1.1`
- **Or** put `[apk]` in a commit message on the `ProjectInvest-Phone` branch (handy when Claude
  makes the change). The release is created automatically.

About 6–10 minutes later the APK is on the **Releases** page (also under Actions → artifacts).

### Updates without reinstalling (one-time setup)

Android only installs a new version **over** the old one (keeping your data) if both are signed
with the **same key**. Set that up once:

1. On GitHub: your repo → **Settings → Secrets and variables → Actions → New repository secret**.
   Name: `PI_KEY_PASSWORD`. Value: a long password you choose (save it in your password manager).
2. Start one build: **Actions → android-apk → Run workflow →** branch `ProjectInvest-Phone`
   (or ask Claude to push an `[apk]` commit).
3. That build creates the app's signing key, encrypts it with your password (AES-256) and commits
   only the encrypted file (`web/android/signing/release.jks.enc`). Every later build reuses it.
4. Uninstall the old app **one last time** (back up first: Settings → This phone → Copy backup),
   install the new signed build, and restore.

From then on: **Settings → This phone → Check for updates** → Download → Install. Android shows
"update", not a new install, and your portfolio stays.

Keep the password: without it, future builds can't reuse the key (you'd need a reinstall once more).
Advanced: to use your own keystore instead, set `PI_KEYSTORE_B64`, `PI_KEYSTORE_PASSWORD`,
`PI_KEY_ALIAS` and `PI_KEY_PASSWORD`.

## 6. Development

```bash
cd web
npm test                 # phone logic (portfolio math, Yahoo parsing, import, updates)
npm run dev              # then open http://127.0.0.1:5173/?phone  (phone UI in the browser)
npx cap sync android     # after npm run build, to update the Android project
```
