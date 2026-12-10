// Search any stock / ETF / crypto by name or symbol, then open its full page.
import { useEffect, useRef, useState } from "react";
import { api, type Holding, type LookupHit } from "../api";

const RECENT_KEY = "pi.recentSearches";
const loadRecent = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); } catch { return []; } };
const saveRecent = (t: string) => {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([t, ...loadRecent().filter((x) => x !== t)].slice(0, 8))); } catch { /* private mode */ }
};

const symbolLike = (x: string) => /^[A-Z0-9.\-=^]{1,15}$/i.test(x);

/** `tab`: shown as a main section (phone bottom bar), so no Back button. */
export function SearchPage({ holdings, onOpen, onBack, tab = false }: { holdings: Holding[]; onOpen: (t: string) => void; onBack: () => void; tab?: boolean }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<LookupHit[]>([]);
  const [hitsFor, setHitsFor] = useState("");                 // the term these hits answer (they lag behind typing)
  const enterWaits = useRef(false);                           // Enter pressed before this term's hits came: open the first
  const [state, setState] = useState<"idle" | "searching" | "done" | "error">("idle");
  const [err, setErr] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const seq = useRef(0);
  const own = new Set(holdings.map((h) => h.ticker));

  useEffect(() => {
    const term = q.trim();
    if (!term) { setHits([]); setState("idle"); return; }
    const my = ++seq.current;
    enterWaits.current = false;
    const id = window.setTimeout(() => {
      setState("searching");
      api.lookup(term)
        .then((h) => {
          if (my !== seq.current) return;
          setHits(h); setHitsFor(term); setState("done"); setErr(null);
          if (enterWaits.current) { enterWaits.current = false; const t = h[0]?.ticker ?? (symbolLike(term) ? term.toUpperCase() : null); if (t) open(t); }
        })
        .catch((e) => { if (my === seq.current) { setHits([]); setHitsFor(term); setState("error"); setErr((e as Error).message); enterWaits.current = false; } });
    }, 300);
    return () => window.clearTimeout(id);
  }, [q]);

  const open = (t: string) => { saveRecent(t); setRecent(loadRecent()); onOpen(t); };
  const typed = q.trim().toUpperCase();
  const fresh = hitsFor === q.trim();
  const showTyped = symbolLike(typed) && !(fresh && hits.some((h) => h.ticker === typed));
  function enter() {
    if (fresh) { const t = hits[0]?.ticker ?? (showTyped ? typed : null); if (t) open(t); }
    else if (q.trim()) enterWaits.current = true;              // the results of what was typed are still coming
  }

  return (
    <div className="stock-page">
      <div className="stock-head">
        {!tab && <button className="btn sm" onClick={onBack} aria-label="Back">← Back</button>}
        <input className="search-input" autoFocus={!tab} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search: Apple, NVDA, Toyota, bitcoin…"
               onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) enter(); }}
               autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" enterKeyHint="search" aria-label="Search stocks" />
      </div>
      <div className="card">
        {!q.trim() ? (
          <>
            <h2>{recent.length ? "Recent" : "Search"}</h2>
            {recent.length ? (
              <div className="chips" style={{ marginTop: 8 }}>{recent.map((t) => <button key={t} className="chip" onClick={() => open(t)}>{t}</button>)}</div>
            ) : <p className="muted small">Search by company name or ticker. Tap a result for its full page: price, charts, analysis, news and what the company does.</p>}
            {holdings.length > 0 && (
              <>
                <h2 style={{ marginTop: 18 }}>Your holdings</h2>
                <div className="chips" style={{ marginTop: 8 }}>{holdings.map((h) => <button key={h.ticker} className="chip" onClick={() => open(h.ticker)}>{h.ticker}</button>)}</div>
              </>
            )}
          </>
        ) : (
          <div className="results">
            {/* one polite line for screen readers once a search settles (the list itself is not announced) */}
            <div role="status" className="visually-hidden">
              {state === "done" ? (hits.length ? `${hits.length} ${hits.length === 1 ? "match" : "matches"}` : showTyped ? "No matches. You can open the symbol as typed." : "No matches.")
                : state === "error" ? "Search unavailable." : ""}
            </div>
            {hits.map((h) => (
              <button key={h.ticker} className="result" onClick={() => open(h.ticker)}>
                <span className="tk">{h.ticker}{own.has(h.ticker) && <span className="own">yours</span>}</span>
                <span className="nm">{h.name}</span>
                <span className="muted small">{[h.exchange, h.kind].filter(Boolean).join(" · ")}</span>
              </button>
            ))}
            {showTyped && (
              <button className="result" onClick={() => open(typed)}>
                <span className="tk">{typed}</span><span className="nm">Open this symbol</span><span className="muted small">{state === "searching" ? "searching…" : ""}</span>
              </button>
            )}
            {state === "searching" && !hits.length && <div className="skeleton" style={{ height: 120, marginTop: 6 }} />}
            {state === "done" && !hits.length && !showTyped && <p className="muted small">No matches. Try the company name or the exact symbol.</p>}
            {state === "error" && <p className="muted small">Search unavailable: {err} You can still open an exact symbol.</p>}
          </div>
        )}
      </div>
    </div>
  );
}
