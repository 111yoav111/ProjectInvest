# ProjectInvest on Android

The phone app is the same dashboard, packaged as an Android APK. There's **no server
and no hosting cost**: your portfolio is stored only on the phone, and live prices come
straight from Yahoo, the same source as the PC app.

| Part | Where it runs |
|---|---|
| Portfolio, prices, charts | On the phone (or, optionally, your PC server) |
| AI advisor (`/invest`) | Claude Code **cloud session** started from the Claude app, on your Claude plan |
| Reports back to the app | Your private GitHub repo (automatic) **or** a pasted code (no setup) |

## 1. Install

1. Get the APK: on GitHub, **Releases** → the latest `phone-v…` → download the `.apk` on your phone.
   (New builds: push a tag, see §5.)
2. Open it and allow "install unknown apps" for your browser when Android asks.
3. Open **ProjectInvest** → **+ Add holding**. Use shares, a money amount, or a trade log, exactly as on the PC.

Everything stays in the app's private storage: no Google cloud backup (it's switched off),
nothing uploaded. To move to a new phone: **Settings → This phone → Copy backup** /
**Restore from clipboard**.

## 2. Data source modes (Settings → This phone)

- **On this phone** (default): no setup.
- **My PC server**: the app shows your home ProjectInvest instead (same data as the PC,
  including the PC's web-chat advisor). Run the server with a token on your PC:
  ```bash
  python -m invest serve --host 0.0.0.0 --token <a long random token>
  ```
  Then enter `http://<PC address>:8765` and the token in the app. Use
  [Tailscale](https://tailscale.com) (free) so the phone reaches the PC privately from
  anywhere, and the connection is encrypted. Without a token the server refuses to listen
  beyond your PC.

## 3. Ask the AI advisor from the phone

1. **Advisor** tab → type a question, or tap a suggestion → choose **Share % only** (default)
   or **Share amounts** → **Copy & open Claude**.
2. In the Claude app: **Code** → pick your **ProjectInvest** repo → paste → send.
   The `/invest` skill sees `[phone …]` and runs the full scan in the cloud.
3. Get the report back:
   - **Paste a code** (default): Claude ends with a `PIR1:…` line → copy it →
     **Advisor → Import code**.
   - **Automatic**: Claude commits the report to the `phone-reports` branch of your private
     repo → **Advisor → ↻ Sync**. One-time setup in **Settings → This phone → AI advisor**:
     repo `owner/ProjectInvest`, and a fine-grained GitHub token with access to only this
     repository and **Contents: Read-only**. It's stored only on the phone.

**What the AI sees**: you see it too. **Advisor → "Exactly what was shared"** shows the full text.
With "% only" it's tickers, weights, P/L % and sectors, with no money amounts. Reports never
list your holdings.

**Token use**: the prompt is about 15 tokens per holding, the scan uses the same compact data
tools as on the PC, and the chat reply is capped at 4 lines. The detail goes into the report,
not the chat.

**Cloud environment**: the session needs network access to `query1/query2.finance.yahoo.com`,
`api.usaspending.gov`, `www.sec.gov`, `www.quiverquant.com`, `raw.githubusercontent.com`,
`en.wikipedia.org`, `www.nasdaqtrader.com` and PyPI. A setup script that installs the
Python packages saves time on each run:
```bash
pip install -e ProjectInvest -e "ProjectInvest/packages/pattern_engine"
```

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

### Signing key (one time, recommended)

Android only installs an update over the app if both are signed with the **same key**.
Without your own key, each build gets a throwaway debug key, and updating means uninstalling
first, which deletes the on-phone portfolio (back it up first). Set a key once:

```bash
keytool -genkeypair -v -keystore projectinvest.jks -alias projectinvest \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=ProjectInvest"
base64 -w0 projectinvest.jks > projectinvest.jks.b64
```
(`keytool` comes with Java: on Arch, `sudo pacman -S jdk-openjdk`.) Then on GitHub: repo →
**Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Value |
|---|---|
| `PI_KEYSTORE_B64` | contents of `projectinvest.jks.b64` |
| `PI_KEYSTORE_PASSWORD` | the password you chose |
| `PI_KEY_ALIAS` | `projectinvest` |
| `PI_KEY_PASSWORD` | the same password (unless you set a different key password) |

Keep `projectinvest.jks` somewhere safe and **never commit it**. If you install a debug build
first, uninstall it once before installing the first signed build.

## 6. Development

```bash
cd web
npm test                 # phone logic (portfolio math, Yahoo parsing, report codes)
npm run dev              # then open http://127.0.0.1:5173/?phone  (phone UI in the browser)
npx cap sync android     # after npm run build, to update the Android project
```
