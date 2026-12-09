// The portfolio page's Filings card: new SEC filings on the holdings (last 30 days), a few short neutral lines with a
// link to each filing. Read with the user's own SEC contact (Settings > Data sources); kept in memory for 30 minutes.
import { useEffect, useState } from "react";
import { api, getBackend, type FamousHolder, type Snapshot } from "../api";
import { FAMOUS_INVESTORS, famousByCik, filerMatches, shortFund } from "../famousInvestors";
import { localDay, shortDay } from "../format";
import { buyNotes, DAYS, daysBefore, eightKNotes, FUND_DAYS, fundNotes, newestFirst, officialNotes, type FilingNote } from "../local/filings";
import { Hint } from "./Hint";

type Read = { notes: FilingNote[]; needs: string | null; partial: boolean };
let cached: { at: number; key: string; r: Read } | null = null;
const CIKS = FAMOUS_INVESTORS.map((f) => f.cik);
const US = /^[A-Z]{1,5}([-.][A-Z])?$/;                 // US listings only: the SEC has no filings for ESLT.TA or BTC-USD
const POLL = 15_000, POLLS = 40;                       // while the famous funds' 13Fs are still being read (at most 10 minutes)

/** The famous funds' notes; `partial` while their 13Fs are still being read (asking again keeps the reading going). */
async function famousNotes(tickers: string[], fundSince: string): Promise<{ notes: FilingNote[]; partial: boolean }> {
  const notes: FilingNote[] = [];
  let partial = false;
  if (!getBackend().famousFunds) return { notes, partial };
  for (const t of tickers) {
    const f = await api.famousFunds!(t, CIKS).catch(() => null);
    if (!f || f.needs_contact) continue;
    partial ||= f.partial;
    const known = f.holders.filter((h: FamousHolder) => { const x = famousByCik(h.cik); return x && filerMatches(x, h.name); });
    notes.push(...fundNotes(t, known, fundSince, (c) => { const x = famousByCik(c); return x && shortFund(x); }));
  }
  return { notes, partial };
}

async function readAll(tickers: string[]): Promise<{ filings: FilingNote[]; read: Read; us: string[] }> {
  const today = localDay(), since = daysBefore(today, DAYS);
  const filings: FilingNote[] = [], us: string[] = [];
  let needs: string | null = null;
  for (const t of tickers) {                             // one holding at a time: the SEC asks for a gentle pace
    const d = await api.secFilings!(t).catch(() => null);
    if (d?.needs_contact) { needs = d.needs_contact; break; }
    if (!d || d.unmatched) continue;
    us.push(t);
    filings.push(...eightKNotes(t, d.filings, since), ...buyNotes(t, d.buys, since));
  }
  // officials' trades reported lately, from what is already read (memory only, never a new download for this card)
  for (const t of tickers) {
    const tr = await api.officialsIfRead!(t).catch(() => null);
    if (tr) filings.push(...officialNotes(t, tr, since));
  }
  const fam = needs ? { notes: [], partial: false } : await famousNotes(us, daysBefore(today, FUND_DAYS));
  return { filings, us, read: { notes: newestFirst([...filings, ...fam.notes]), needs, partial: fam.partial } };
}

export function FilingsCard({ snap, onOpenStock }: { snap: Snapshot; onOpenStock: (t: string) => void }) {
  const tickers = snap.holdings.map((h) => h.ticker).filter((t) => US.test(t)).sort();
  const key = tickers.join(",");
  const [r, setR] = useState<Read | null>(cached?.key === key ? cached.r : null);
  useEffect(() => {
    if (!tickers.length || (cached?.key === key && !cached.r.partial && Date.now() - cached.at < 1_800_000)) return;
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined;
    const show = (x: Read) => { cached = { at: Date.now(), key, r: x }; if (alive) setR(x); };
    readAll(tickers).then(({ filings, us, read }) => {
      show(read);
      // The famous funds' 13Fs are read in the background: ask again until they are all in, then keep the full card.
      let left = POLLS;
      const again = () => {
        if (!alive || !cached?.r.partial || !left--) return;
        timer = setTimeout(() => famousNotes(us, daysBefore(localDay(), FUND_DAYS)).then((fam) => {
          if (!alive) return;
          show({ notes: newestFirst([...filings, ...fam.notes]), needs: null, partial: fam.partial });
          again();
        }), POLL);
      };
      again();
    });
    return () => { alive = false; clearTimeout(timer); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!getBackend().secFilings || !tickers.length) return null;
  return (
    <section className="filings card" aria-label="Filings">
      <h2 className="risk-h">Filings <Hint label="About the filings card">
        New SEC filings on your US holdings from the last {DAYS} days: 8-K reports of a bankruptcy, an impairment, a delisting
        notice, a change of auditor, restated results or a change of officers or directors; open-market insider buys of
        $100K or more (Form 4); famous funds opening or closing a position (13F); and officials' buys and sales reported
        lately (Congress and the executive branch, amounts as ranges, from what the Insiders tab has read). As filed; open
        a line to read it.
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
