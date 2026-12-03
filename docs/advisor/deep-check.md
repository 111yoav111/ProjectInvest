# Insider & official deep check

Read this when a message starts with "Insider & official deep check:". The user wants who, with power or inside
knowledge, bought or sold: a person (a member of Congress, a minister, an executive) or a stock. It must be exact:
every trade you mention comes from a filing.

## 1. Tools first (exact and cheap; repeats are instant)
- A stock: `officials ticker NVDA`: House members who traded it this year and last, company insiders' open-market
  buys/sells, top funds and their latest change, UK MPs holding it.
- A person: `officials person "Pelosi" --years 2026,2025,2024` (add years for history).
- The landscape: `officials overview`; UK: `officials uk [COMPANY]`.
- US President, cabinet and senior officials: `officials executive [NAME]` (OGE 278-T, read live).
- EU Parliament: `officials eu NAME` (holdings as written in the declaration).

Every House row is `[trade date, member, B/S, stock, amount range, owner, days late]`; each filing's PDF URL is in
`sources`. Quote amounts as ranges, never as one number.

## 2. Then the web, only for what the tools do not cover (at most 8 searches)
- US Senate trades, only if the tool's `source` does not include the Senate (the user has not accepted the Senate
  site's terms in Settings): news coverage of specific filings, cited as secondary with its date. Never accept those
  terms yourself.
- Executive branch: scanned or request-only reports, and annual 278e reports.
- Other countries' registers if the person is from there.
- News around each notable trade date: committee hearings, contracts, legislation, earnings.

## 3. Rules
- A trade is a fact only with its filing (tool row or official URL). News articles are secondary: say so.
- Never call a trade "insider trading" or illegal. Describe timing ("bought 9 days before the committee hearing on X")
  and let the user judge.
- Spouse/joint trades: say whose account it was.
- Late reports (over 45 days) are worth a line: the tool computes it.
- Awards, option exercises, gifts and tax withholding are pay, not conviction: only open-market buys and sells count.
  Big funds: say the report date (a 13F is up to 135 days old).

## 4. Report
Save it like any other. Summary first (who, what, how much, when), then sections: officials (by person), company
insiders, big holders, timing vs events, data gaps (scanned paper filings, Senate coverage, anything not verified).
`ai_opinion` may say what the timing could mean; it is hidden by default.
