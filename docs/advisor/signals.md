# The research signals

Read this only when the user asks what a signal means or why it fired. The rules are fixed in
`backend/invest/tools/signals.py`; this page explains them in words. Each published effect shrinks by about a third
after publication: a label **tilts the odds**, it never predicts.

| Key | Section | Bull | Bear | Source and paper |
|---|---|---|---|---|
| `dil` | Financial health | diluted shares fall >= 2%/yr over 3 years (split-adjusted) | rise >= 3%/yr; an M&A year: none | SEC company facts; Pontiff & Woodgate 2008 |
| `qual` | Financial health | Piotroski F >= 7 (at least 7 of 9 tests computable) | F <= 3; financials: none | SEC company facts; Piotroski 2000 |
| `solv` | Financial health | - | interest coverage < 1.5, Altman Z < 1.8 (manufacturers) or Z'' < 1.1 (others), or debt due in 2 years > cash + 2 years of FCF | SEC company facts; Campbell, Hilscher & Szilagyi 2008 |
| `red` | Financial health | - | severe (24 months): 8-K 4.02, 3.01, 1.03, 2.04, NT 10-K/10-Q, going-concern opinion; bear (12 months): auditor resigned/declined or a disagreement, CEO/CFO exit with no successor | SEC filings; Whisenant 2003; Kausar et al. 2009 |
| `offer` | Financial health | - | ATM (424B5), S-1 resale or convertible (8-K 3.02) within 12 months while FCF < 0 | SEC filings; Asquith & Mullins 1986 |
| `lockup` | Financial health | - | IPO lock-up ends within 30 days (IPO under 2 years old) | 424B4; Field & Hanka 2001 |
| `rev` | Street view | FY+1 EPS consensus +3% in 90 days and 30-day revisions up >= 2x down | the mirror | Yahoo; Chan, Jegadeesh & Lakonishok 1996 |
| `disp` | Street view | - | (high - low target) / mean > 0.8, at least 5 analysts | Yahoo; Diether, Malloy & Scherbina 2002 |
| `trend` | Price & positioning | 2 of 3: 12-1 month return >= 10pp over the sector, price >= 0.95 of 52-week high | 2 of 3: <= -10pp, <= 0.70 of high, top-decile residual volatility (S&P 500) | bars; Jegadeesh & Titman 1993; George & Hwang 2004; Ang et al. 2006 |
| `earn` | Price & positioning | 3-day reaction to results, net of the sector, z >= 1.5 | z <= -1.5; none after 60 trading days; caps over $200B marked weak | 8-K 2.02 time; Bernard & Thomas 1989 |
| `si` | Price & positioning | days to cover <= 1.5 and falling 2 reports | >= 7 and rising 2 reports | FINRA files; Hong et al. NBER w21166 |
| `sig` (insiders) | Insiders & funds | >= 2 opportunistic buyers in 90 days, >= $250k together | >= 3 opportunistic sellers and no buys | SEC Form 4; Cohen, Malloy & Pomorski 2012 |

Opportunistic = not routine (routine: traded in the same month in each of the prior 3 years) and not under a 10b5-1
plan. Per Cohen, Malloy & Pomorski 2012, opportunistic sales also predict negative returns.

Limits to say when they matter: Yahoo's consensus cannot be checked against a second source; XBRL tags have gaps
(`x/9 testable`); float figures differ by source; non-US listings get "none" from every SEC signal; the Yahoo short
interest fallback has no days to cover.
