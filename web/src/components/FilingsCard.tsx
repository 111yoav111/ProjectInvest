// The portfolio page's Filings card: new SEC filings on the holdings (last 30 days), a few short neutral lines with a
// link to each filing. Read with the user's own SEC contact (Settings > Data sources); kept in memory for 30 minutes.
import { useEffect, useState } from "react";
import { api, getBackend, type FamousHolder, type Snapshot } from "../api";
import { FAMOUS_INVESTORS, famousByCik, filerMatches, shortFund } from "../famousInvestors";
import { localDay, shortDay } from "../format";
import { buyNotes, DAYS, daysBefore, eightKNotes, FUND_DAYS, fundNotes, newestFirst, type FilingNote } from "../local/filings";
import { Hint } from "./Hint";

type Read = { notes: FilingNote[]; needs: string | null };
let cached: { at: number; key: string; r: Read } | null = null;
const CIKS = FAMOUS_INVESTORS.map((f) => f.cik);
const US = /^[A-Z]{1,5}([-.][A-Z])?$/;                 // US listings only: the SEC has no filings for ESLT.TA or BTC-USD

async function readAll(tickers: string[]): Promise<Read> {
  const today = localDay(), since = daysBefore(today, DAYS), fundSince = daysBefore(today, FUND_DAYS);
  const notes: FilingNote[] = [];
  let needs: string | null = null;
  for (const t of tickers) {                             // one holding at a time: the SEC asks for a gentle pace
    const d = await api.secFilings!(t).catch(() => null);
    if (d?.needs_contact) { needs = d.needs_contact; break; }
    if (!d || d.unmatched) continue;
    notes.push(...eightKNotes(t, d.filings, since), ...buyNotes(t, d.buys, since));
    const f = getBackend().famousFunds ? await api.famousFunds!(t, CIKS).catch(() => null) : null;
    if (f && !f.partial && !f.needs_contact) {           // the famous funds' 13Fs are read once, in the background
      const known = f.holders.filter((h: FamousHolder) => { const x = famousByCik(h.cik); return x && filerMatches(x, h.name); });
      notes.push(...fundNotes(t, known, fundSince, (c) => { const x = famousByCik(c); return x && shortFund(x); }));
    }
  }
  return { notes: newestFirst(notes), needs };
}

export function FilingsCard({ snap, onOpenStock }: { snap: Snapshot; onOpenStock: (t: string) => void }) {
  const tickers = snap.holdings.map((h) => h.ticker).filter((t) => US.test(t)).sort();
  const key = tickers.join(",");
  const [r, setR] = useState<Read | null>(cached?.key === key ? cached.r : null);
  useEffect(() => {
    if (!tickers.length || (cached?.key === key && Date.now() - cached.at < 1_800_000)) return;
    let alive = true;
    readAll(tickers).then((x) => { cached = { at: Date.now(), key, r: x }; if (alive) setR(x); });
    return () => { alive = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!getBackend().secFilings || !tickers.length) return null;
  return (
    <section className="filings card" aria-label="Filings">
      <h2 className="risk-h">Filings <Hint label="About the filings card">
        New SEC filings on your US holdings from the last {DAYS} days: 8-K reports of a bankruptcy, an impairment, a delisting
        notice, a change of auditor, restated results or a change of officers or directors; open-market insider buys of
        $100K or more (Form 4); and famous funds opening or closing a position (13F). As filed; open a line to read it.
      </Hint></h2>
      {!r ? <span className="skeleton risk-sk" />
        : r.needs ? <p className="muted small fil-none">Add your contact in Settings › Data sources to see new SEC filings on your holdings.</p>
        : r.notes.length ? (
          <ul className="fil-list">
            {r.notes.map((n, i) => (
              <li key={`${n.ticker}${n.url}${i}`}>
                <button type="button" className="risk-tk" onClick={() => onOpenStock(n.ticker)}>{n.ticker}</button>
                <span className="fil-what">{n.what}</span>
                <span className="muted small">{shortDay(n.date)}</span>
                {n.url && <a href={n.url} target="_blank" rel="noreferrer noopener" title="Open the filing at sec.gov">↗</a>}
              </li>))}
          </ul>)
        : <p className="muted small fil-none">No new filings on your holdings ({DAYS} days).</p>}
    </section>
  );
}
