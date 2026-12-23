# ProjectInvest on Android

The phone app is the same dashboard, packaged as an Android APK. There's **no server
and no hosting cost**: your portfolio is stored only on the phone, and live prices come
straight from Yahoo, the same source as the PC app.

| Part | Where it runs |
|---|---|
| Portfolio, prices, charts | On the phone (or, optionally, your PC server) |
| AI advisor (`/invest`) | **PC only.** The phone app is portfolio, watchlist and settings |

## 1. Install

1. Get the APK once: on GitHub, **Releases** → the latest `phone-v…` → download the `.apk` on your phone.
   That is the only download: from 0.9.0 on, the app offers each new version itself (one tap, see §5).
2. Open it and allow "install unknown apps" for your browser when Android asks.
3. Open **ProjectInvest** → **Import** and paste your holdings, a broker CSV, or a transfer code from
   the PC (PC: **Portfolio → Export → Copy code**). Or **+ Add holding** for one at a time.
   The other way works the same: phone **Export → Copy code**, then **Import** on the PC.
   Or by QR code: on the PC **Settings → Backup & move → Move by QR code…** (or "QR code for the phone…" in
   Export, "QR code from the phone…" in Import), on the phone **Settings → Privacy & backup → Scan from PC**.
   Only the phone uses a camera.
   - **Export** (PC → phone): replaces the phone's portfolio with the PC's (a large one comes as a few codes the
     PC shows in turn). The phone lists the stocks first; it can't be undone, so **Copy backup** first if needed.
   - **Import** (phone → PC): the code holds a one-time address on the PC's home network and a key. The phone
     shows the PC's address (check it matches "This PC" under the code), asks, then sends its portfolio
     encrypted with that key; the PC shows it in Import before saving. Same Wi-Fi needed, and the PC's firewall
     must allow its port (8766; the PC's window shows how). The phone sends only to a home-network address.
   The camera is asked for only when you scan, and its picture never leaves the phone.

Everything stays in the app's private storage: no Google cloud backup (it's switched off),
nothing uploaded. To move to a new phone: **Settings → Privacy & backup → Copy backup** /
**Restore from clipboard**. A backup holds the portfolio, watchlist (with notes), settings, your planets, theses, price
alerts and alert choices; notifications restored from a backup start switched off until you turn them on
again on the new phone.

Watchlist notes and price levels (✎ on a watchlist row, or "Price alert" on a stock page) work as on the PC,
and the phone tells you once when a level is reached, within about 15 minutes in the day (Settings → Notifications → "Price levels I set"; your stocks'
alerts must be on, and quiet hours hold it until the morning). The Portfolio page's
Dividends card and the value chart's "Return" view are the same as on the PC.

## 2. Data source modes (Settings → Where your data lives)

- **On this phone** (default): no setup.
- **My PC server**: the app shows your home ProjectInvest instead (same portfolio as the PC). Run the server with a token on your PC:
  ```bash
  python -m invest serve --host 0.0.0.0 --token <a long random token>
  ```
  Then enter `http://<PC address>:8765` and the token in the app. Use
  [Tailscale](https://tailscale.com) (free) so the phone reaches the PC privately from
  anywhere, and the connection is encrypted. Without a token the server refuses to listen
  beyond your PC.
  The app sends the token with every request, so it accepts plain `http://` only for Tailscale addresses
  (`100.64–127.x`, `*.ts.net`) and home-network addresses (`192.168.x`, `10.x`, a PC name; with a warning that
  others on the same Wi-Fi could read it). An internet address needs `https://`.

## 3. The advisor

The AI advisor is not in the phone app: it runs Claude Code on your PC (the **Advisor** tab and
the quick-ask panel of the PC app, or `/invest` in a terminal).

## Planets on the phone

The Planets tab works on the phone without the PC, with no AI. A market (or your portfolio, or your own mix) is drawn
as a planet: sectors are clusters, stocks are dots (size: market cap, colour: today's move). Tap a stock for its
bull/bear checks (analysts' rating, trend, 12-month momentum, earnings forecast: plain math), pinch to zoom, drag a
stock or a sector off the planet to open it, circle an area with ◌, and ▶ replays six months. The planet's outline is
green when it is up and red when down, with its move (cap-weighted) above it; in the replay both follow the day shown.
**＋ Market** adds any of 19 markets as a planet. The phone reads the
same sources as the PC (Wikipedia's index lists, Yahoo's prices) and keeps them in memory; only your list of planets
is saved. It opens on your portfolio: a big market (the S&P 500) is a year of prices for 500 stocks, so it takes a
minute and uses more mobile data the first time. The PC's "Ask AI" and its advisor-scan check are PC only.

## Insiders on the phone

The Insiders tab works on the phone without the PC. The phone reads the official reports itself:

- **Officials (US House)** and **Executive** (President, cabinet, agency heads): the last 4 months of trade
  reports, newest first, shown as they arrive. **Load 4 more months** reads further back (up to 24 months);
  reports already read are reused. Three downloads at a time and one PDF read at a time keep it light.
- **UK MPs** and **EU** work as on the PC.
- **Companies**: officials who traded the stock, plus the company's own insiders (open-market buys and sells
  separated from awards and gifts) and its biggest holders, from Yahoo Finance.
- **Whales** and **Funds** (with your SEC contact in Settings → Data sources, as on the PC): big buys and sells by
  insiders and 10% owners ($1M+, Form 4) and 5% filings (13D/13G) from today and the business day before, and any
  fund's latest 13F as a pie with what changed since the quarter before. Famous investors (Buffett, Burry, Ackman,
  Wood ...) are one tap away, or type their name; the SEC's own name for the fund is checked before anything is shown. Same rules and rows as the PC
  (`local/insiders/whales.ts`). Every SEC request on the phone goes through one gate of at most 8 a second. The first
  read of a day's filings takes a few minutes and shows rows as they arrive; it stops soon after you leave the page and
  goes on from there next time, and past days are not read again.
- **Senate** and **scanned reports** (paper House reports, the President's scanned reports): the phone cannot
  read these itself, so they come from kadoa's open dataset of the same filings (the latest ~3 months), marked as such.
- Not on the phone: the AI (deep check, reading other scanned reports). With the data source set to **My PC server**, the tab shows the PC's full version.

Nothing is saved on the phone: reports are kept in memory while the app is open.

## Alerts for your stocks (Settings → Notifications)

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
during US market hours with **Faster checks (US hours)** on), for a check of a few seconds. Android lets apps check only now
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
- **Hide alert text on the lock screen** (Settings > Notifications, on unless you turn it off): while the phone is
  locked an alert shows only "Contents hidden", so whoever sees the phone does not see your stocks; unlock to read it.
  This works whatever the phone's own lock-screen setting is (the alerts use a channel made private for it).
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

## Home-screen widget and weekly recap (Settings → the two tiles at the top)

Both are off until you turn them on.

- **Widget**: build it in the widget studio. It shows a home screen with the widget on it, redrawn as you change it.
  - Tap a part of the widget to move it, make it half width or remove it.
  - Tap the tray to add a part: value, today, all time, today's line, movers, a stock, markets, pie, your text, updated.
  - Pick a look (the app's own is the default) or any colours, gradient, glow, opacity and corners.
  - Amounts are hidden when the app hides them or is locked.
  - It refreshes from Yahoo's public price charts only while it is on the home screen: at most every 25 minutes on
    weekdays and every 3 hours at night and at weekends.
  - Turning it off deletes what it kept.
- **Weekly recap**: one short card that pops up once a week, at the day and hour you pick. It appears nowhere else.
  - It shows the week's %, a graph, up/down days, you vs the S&P 500, best and worst, earnings ahead, and your alerts.
  - Each part can be turned on or off, in any order, with its own look.
  - An optional notification tells you when it is ready.

## 4. Security options (Settings → Privacy & backup)

- **Lock with fingerprint / phone PIN**: off by default. When on, it asks on open and after
  1 minute in the background.
  While it is on, the recent-apps picture leaves the app out (Android 13+; on older phones the app's screen
  cannot be captured at all while the lock is on, screenshots included).
- **What is kept where**: everything is in the app's private storage, which other apps cannot read, and is never
  backed up to Google or copied to a new phone. The tokens (PC server, GitHub) are kept apart from the portfolio and
  are never in a backup or transfer code. A backup code holds your portfolio and settings (your SEC contact
  included): keep it private and clear the clipboard after pasting it.
- **Updates** come only from the app's own GitHub Releases over https: the app checks that the file is this app,
  signed with the same key, before Android's installer opens (and Android checks again). Nothing installs without
  your tap.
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
4. Uninstall the old app **one last time** (back up first: Settings → Privacy & backup → Copy backup),
   install the new signed build, and restore.

From then on the app updates itself: when it opens (at most every 12 hours) it looks for a newer build and
shows **"ProjectInvest x.y is ready · Update"** at the top. One tap downloads it and Android asks to install
it; your portfolio stays. The first time, Android asks to allow ProjectInvest to install updates (one
switch). **Settings → App version & updates → Check for updates** does the same on demand. While the repository is
private, the app needs a read-only token (Settings → App version & updates); a public one needs none.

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
