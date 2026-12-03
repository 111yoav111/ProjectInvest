# Advisor workflows other than the full scan

Read only the part you need. Every number still comes from a tool output or a page opened in this chat.

## Earnings digest ("how were NVDA's results?", "did they raise guidance?")
1. `earnings TICKER`: the company's own press release (8-K Item 2.02, Exhibit 99.1) and the one before it.
2. Quote each guidance line exactly, with its `period` and units. Say "raised"/"lowered"/"unchanged" only where
   `change` says so (same metric, basis, period and units). `new period` means the guides are for different quarters:
   write both ("Q4 FY2027 guide $65.0B vs Q3 guide $54.0B, +20.4%" from `vs_prior_guide_pct`/`_pts`). `flag` (no
   period stated) and `no_longer_guided` are worth a line each.
3. Primary sources only: the release and the 8-K (cite `press_release` and `filed`). Remarks made only on the call
   are not in the release: say they are not covered by a filing. Tool `data_gaps` go to the report's `data_gaps`.

## "Why did X move on <day>?"
`move TICKER --date DAY`: quote `z` and the move net of market and sector. A cause counts only if its timestamp (a
filing's accepted time, an article's published time) is inside `window`; check the time of every web result too.
Nothing inside the window: write "cause not confirmed", never a likely story.

## "When during the day should I buy X?"
`timing TICKER`. Report the share of days AND the chance figure together. Only `verdict.level == "tendency"` may be
called a pattern; for `weak`/`none` say plainly that there is no reliable time of day, and that the open is simply
when the stock moves most. `close_vs_next_open` is a separate question with its own level. Never promise a better
price.

## Filings (risk factors, MD&A, an 8-K)
`filing TICKER --form 10-K --section 1A [--diff]` gives the text as filed with its URL, date and section name: cite
"(10-K filed 2026-02-25, Item 1A, URL)". Quote filing text exactly. It needs the SEC contact in Settings; if it says
the contact is missing, tell the user and do not use another way.

## Portfolio review
`portfolio` + `alerts`; flag concentration (sector/position vs `max_position_pct`), big movers, upcoming earnings
and the weakest 1-3 holdings by the data. `brief` only the holdings that need it.

## "What changed overnight?" / before the open
`changes` (one call; quiet holdings come as one list). Say "pre-market" for pre-market moves, give each filing's form
and link, and keep a quiet day to one line.

## Daily report / alerts (scheduler, kind `daily`/`alert`)
`portfolio` + `alerts` + company news for holdings that moved. Under ~15 bullet points in total.

## Thesis
`thesis check [TICKER]`: the user's own conditions, tested by code. Say "thesis condition failed", never "sell".

## Ten-year figures and side by side
`fundamentals TICKER` (10 years, each SEC figure with its filing) and `compare A B [C D]` (paste its `table` as is;
never fill an "n/a").
