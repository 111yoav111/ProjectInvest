// Add many holdings at once: paste or drop anything (broker CSV, spreadsheet rows,
// typed lines, a ProjectInvest backup), check the preview, import.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { api, type Snapshot } from "../api";
import { importTrades, parseImport, type ImportRow } from "../importer";
import { decodeTransfer } from "../transfer";
import { localDay, num, price } from "../format";
import { Modal } from "./Modals";
import { priceCheck } from "../priceCheck";

type Row = ImportRow & { name?: string | null; state: "new" | "checking" | "ok" | "unknown" | "saving" | "saved" | "error"; error?: string; skip?: boolean };

const EXAMPLE = "AAPL 10 150\nNVDA 5 @ 120.50\nMicrosoft 3\nVOD.L 100\ncash 2500 USD\n\n…or a transfer code (PIT1:…) from Export";

/** Run `fn` over items, a few at a time (the price source rate-limits). */
async function pool<T>(items: T[], n: number, fn: (x: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; await fn(items[i], i); }
  }));
}

/** `initialText`: a code to start from (the PC's QR window hands over what the phone sent). `onQr`: the PC's
 *  "QR code…" button (Move by QR code); the phone has no such button. */
export function ImportModal({ snap, onClose, onSaved, initialText = "", onQr }: {
  snap: Snapshot; onClose: () => void; onSaved: () => void; initialText?: string; onQr?: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ ok: number; failed: number } | null>(null);
  const [replaceAll, setReplaceAll] = useState(false);
  const [boughtOn, setBoughtOn] = useState("");          // for lines without their own date
  const today = localDay();
  const [drag, setDrag] = useState(false);
  const f = useId();
  const file = useRef<HTMLInputElement>(null);
  // A transfer code (PIT1:…) from Export on another device is unpacked to its backup first.
  const [unpacked, setUnpacked] = useState<{ from: string; json: string } | null>(null);
  const [codeErr, setCodeErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setCodeErr(null);
    if (!/PIT1:/.test(text)) { setUnpacked(null); return; }
    decodeTransfer(text).then((json) => { if (alive && json) setUnpacked({ from: text, json }); })
      .catch((e) => { if (alive) { setUnpacked(null); setCodeErr((e as Error).message); } });
    return () => { alive = false; };
  }, [text]);
  const source = unpacked && unpacked.from === text ? unpacked.json : /PIT1:/.test(text) ? "" : text;
  const parsed = useMemo(() => parseImport(source), [source]);
  const owned = useMemo(() => new Set([...snap.holdings.map((h) => h.ticker), ...(snap.missing_quotes ?? [])]), [snap]);   // with those whose price did not load
  // Today's prices, to check each typed buy price (a total typed as the price of one share, agorot/pence).
  const [live, setLive] = useState<Record<string, { price: number; currency: string }>>({});
  const priced = rows ? [...new Set(rows.filter((r) => r.kind === "holding" && !r.txs && r.avg_cost != null && r.ticker && r.state === "ok").map((r) => r.ticker))] : [];
  const need = priced.filter((t) => !(t in live)).sort().join(",");
  useEffect(() => {
    if (!need || rows?.some((r) => r.state === "checking")) return;
    let alive = true;
    (api.livePrices?.(need.split(",")) ?? Promise.resolve({} as typeof live))
      .then((r) => { if (alive) setLive((m) => ({ ...m, ...Object.fromEntries(need.split(",").map((t) => [t, r[t] ?? { price: 0, currency: "" }])) })); })
      .catch(() => { /* no check, no harm */ });
    return () => { alive = false; };
  }, [need, rows]);
  const patch = (i: number, p: Partial<Row>) => setRows((rs) => rs && rs.map((r, j) => (j === i ? { ...r, ...p } : r)));

  async function readFile(f: File | undefined) {
    if (!f) return;
    if (f.size > 2_000_000) return alert("That file is too large for a holdings list.");
    setText(await f.text());
  }

  /** Step 2: confirm every symbol exists and turn company names into symbols. */
  async function review() {
    // Backup rows keep their symbol as it is (its trades are filed under it): no lookup needed.
    const look = (r: ImportRow) => r.kind === "holding" && !r.txs;
    const start: Row[] = parsed.rows.map((r) => ({ ...r, name: r.label, state: look(r) ? "checking" : "ok" }));
    setRows(start);
    await pool(start, 4, async (r, i) => {
      if (!look(r)) return;
      await check(i, r.ticker || r.query || "");
    });
  }
  // What another device just sent (QR code) goes straight to the preview: there is nothing to type or fix in a code.
  const sent = useRef(!!initialText);
  useEffect(() => {
    if (sent.current && parsed.format === "backup" && parsed.rows.length) { sent.current = false; void review(); }
  });
  async function check(i: number, term: string) {
    const q = term.trim();
    if (!q) return patch(i, { state: "unknown", ticker: "" });
    patch(i, { state: "checking" });
    try {
      const hits = await api.lookup(q);
      const exact = hits.find((h) => h.ticker === q.toUpperCase());
      const hit = exact ?? (/\s/.test(q) || q !== q.toUpperCase() || !hits.length ? hits[0] : undefined);
      if (hit) patch(i, { ticker: hit.ticker, name: hit.name, state: "ok" });
      // Search can miss a valid symbol (some funds, new listings): keep it, the server checks the price on import.
      else patch(i, /^[A-Z0-9.\-=^]{1,15}$/.test(q) ? { ticker: q, name: null, state: "ok" } : { ticker: "", state: "unknown" });
    } catch {
      patch(i, /^[A-Z0-9.\-=^]{1,15}$/.test(q.toUpperCase()) ? { ticker: q.toUpperCase(), state: "ok" } : { state: "unknown" });
    }
  }

  async function run() {
    if (!rows) return;
    setBusy(true);
    let ok = 0, failed = 0;
    const todo = rows.map((r, i) => [r, i] as const).filter(([r]) => !r.skip && r.state !== "saved" && (r.kind === "cash" || r.ticker));
    if (replaceAll) {
      const keep = new Set(todo.filter(([r]) => r.kind === "holding").map(([r]) => r.ticker));
      // also those whose price did not load (listed apart from the holdings, but held all the same)
      for (const t of owned) if (!keep.has(t)) await api.deleteHolding(t).catch(() => undefined);
    }
    await pool(todo, 3, async ([r, i]) => {
      patch(i, { state: "saving", error: undefined });
      try {
        if (r.kind === "cash") await api.setCash(r.currency || snap.base_currency, r.amount ?? 0);
        else if (r.kind === "watch") await api.watch(r.ticker);
        else if (r.txs?.length) await importTrades(api, r.ticker, r.txs);     // backup: every trade, so history and realized P/L come along
        else if (r.amount != null && r.shares == null) await api.setHolding({ mode: "amount", ticker: r.ticker, amount: r.amount, currency: snap.base_currency, date: r.date || boughtOn || undefined });
        else await api.setHolding({ mode: "shares", ticker: r.ticker, shares: r.shares, avg_cost: r.avg_cost ?? undefined, date: r.date || boughtOn || undefined });
        ok++;
        patch(i, { state: "saved" });
      } catch (e) {
        failed++;
        patch(i, { state: "error", error: (e as Error).message });
      }
    });
    setBusy(false);
    setDone({ ok, failed });
    onSaved();
  }

  const ready = rows?.filter((r) => !r.skip && (r.kind === "cash" || r.ticker) && r.state !== "saved") ?? [];
  const checking = rows?.some((r) => r.state === "checking");

  return (
    <Modal title="Import holdings" onClose={busy ? () => undefined : onClose} wide>
      {!rows ? (
        <>
          <p className="sub" style={{ margin: "0 0 10px" }}>Paste your holdings in any shape, drop a file exported from your broker (CSV), or paste a transfer code from Export on another device. One line per stock is enough:
            symbol or company name, number of shares, and the price you paid if you know it.</p>
          <div className={`drop ${drag ? "over" : ""}`}
               onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
               onDrop={(e) => { e.preventDefault(); setDrag(false); readFile(e.dataTransfer.files[0]); }}>
            <textarea className="import-text" autoFocus value={text} spellCheck={false} placeholder={EXAMPLE} aria-label="Holdings to import" autoComplete="off" onChange={(e) => setText(e.target.value)} />
          </div>
          <div className="import-bar">
            <button type="button" className="btn sm" onClick={() => file.current?.click()}>Choose a file…</button>
            <input ref={file} type="file" accept=".csv,.tsv,.txt,.json,text/*" hidden onChange={(e) => readFile(e.target.files?.[0])} />
            <button className="btn sm ghost" onClick={async () => { try { setText(await navigator.clipboard.readText()); } catch { /* blocked: paste by hand */ } }}>Paste from clipboard</button>
            {onQr && <button type="button" className="btn sm ghost" onClick={onQr}>QR code from the phone…</button>}
            <span className="muted small" style={{ marginLeft: "auto" }}>
              {parsed.format === "empty" ? "Nothing leaves this device." : <>
                Found <b>{parsed.rows.length}</b> {parsed.rows.length === 1 ? "line" : "lines"}
                {parsed.format === "table" ? " in a table" : parsed.format === "backup" ? (unpacked ? " in a transfer code" : " in a ProjectInvest backup") : ""}
                {parsed.skipped.length ? `, ${parsed.skipped.length} skipped` : ""}</>}
            </span>
          </div>
          {codeErr && <div className="err" role="alert" style={{ marginTop: 8 }}>{codeErr}</div>}
          {parsed.skipped.length > 0 && (
            <details className="small muted" style={{ marginTop: 8 }}>
              <summary>Skipped lines ({parsed.skipped.length})</summary>
              {parsed.skipped.slice(0, 12).map((s) => <div key={s.line}>Line {s.line}: {s.why} · <code>{s.text.trim().slice(0, 60)}</code></div>)}
            </details>
          )}
          <div className="modal-foot">
            <button className="btn ghost" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={!parsed.rows.length} onClick={review}>Review {parsed.rows.length || ""} →</button>
          </div>
        </>
      ) : (
        <>
          <p className="sub" style={{ margin: "0 0 10px" }}>Check the list. You can fix a symbol or untick a line. A stock you already hold is replaced by the line here.</p>
          <div className="table-wrap import-table">
            <table>
              <thead><tr><th scope="col"><span className="visually-hidden">Include</span></th><th scope="col">Symbol</th><th scope="col">Company</th><th scope="col">Shares</th><th scope="col">Buy price</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={r.skip ? "off" : ""}>
                    <td><input type="checkbox" checked={!r.skip} disabled={busy || r.state === "saved"} onChange={(e) => patch(i, { skip: !e.target.checked })}
                               aria-label={`Include line ${i + 1}${r.kind === "cash" ? " (cash)" : r.ticker || r.query ? ` (${r.ticker || r.query})` : ""}`} /></td>
                    <td>{r.kind === "cash" ? <b>Cash</b> : r.kind === "watch" ? <b>{r.ticker}</b> : (
                      <input className="cell-input" value={r.ticker} placeholder={r.query ? "symbol?" : ""} disabled={busy || r.state === "saved"} spellCheck={false}
                             aria-label={`Symbol, line ${i + 1}`} autoComplete="off" autoCapitalize="characters" autoCorrect="off" aria-invalid={r.state === "unknown"}
                             onChange={(e) => patch(i, { ticker: e.target.value.toUpperCase(), state: "new" })}
                             onBlur={(e) => r.state === "new" && check(i, e.target.value)} />)}</td>
                    <td className="tk-name">{r.kind === "cash" ? r.currency || snap.base_currency : r.kind === "watch" ? "Watchlist" : r.name ?? r.query ?? ""}</td>
                    <td>{r.kind !== "holding" ? "" : r.txs ? <>{r.shares ? num(r.shares) : r.shares === 0 ? "sold" : ""} <span className="muted small">· {r.txs.length} {r.txs.length === 1 ? "trade" : "trades"}</span></>
                      : r.shares != null ? num(r.shares) : "by amount"}</td>
                    <td>{r.kind === "watch" ? "" : r.kind === "cash" || (r.amount != null && r.shares == null) ? price(r.amount, r.currency || snap.base_currency) : r.avg_cost != null ? (() => {
                      const h = r.state === "ok" && !r.txs ? priceCheck(r.avg_cost, r.shares, live[r.ticker]?.price, r.date || boughtOn, r.ticker) : null;
                      return <>{num(r.avg_cost, 4)}{h && (
                        <div className="small warn-text" style={{ whiteSpace: "normal" }}>{h.text} Today: {num(live[r.ticker].price, 2)}.
                          {h.fix != null && !busy && r.state === "ok" && <> <button type="button" className="btn sm" onClick={() => patch(i, { avg_cost: +h.fix!.toFixed(4) })}>Use {num(h.fix, 2)}</button></>}</div>)}</>;
                    })() : <span className="muted">—</span>}</td>
                    <td className="small">
                      {r.state === "checking" ? <span className="muted">checking…</span>
                        : r.state === "saving" ? <span className="muted">saving…</span>
                        : r.state === "saved" ? <span className="up">✓ imported</span>
                        : r.state === "error" ? <span className="down" title={r.error}>✗ {r.error?.slice(0, 48)}</span>
                        : r.state === "unknown" ? <span className="warn-text">Not found: type the symbol</span>
                        : r.kind === "holding" && owned.has(r.ticker) ? <span className="muted">replaces current</span>
                        : <span className="muted">ready</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!done && rows.some((r) => r.kind === "holding" && !r.date) && (
            <div className="field" style={{ marginTop: 12, marginBottom: 0 }}>
              <label htmlFor={`${f}-on`}>Bought on (for the lines above without a date, optional)</label>
              <input id={`${f}-on`} type="date" max={today} value={boughtOn} onChange={(e) => setBoughtOn(e.target.value)} style={{ maxWidth: 220 }} aria-describedby={`${f}-onhint`} />
              <span className="hint" id={`${f}-onhint`}>Leave empty if you don't know: they count from today, and “Value over time” shows today's holdings instead.</span>
            </div>
          )}
          {!done && owned.size > 0 && (
            <label className="check small" style={{ marginTop: 12 }}>
              <input type="checkbox" checked={replaceAll} onChange={(e) => setReplaceAll(e.target.checked)} />
              This is my whole portfolio: remove holdings that are not in this list
            </label>
          )}
          <div role="status">{done && <div className={done.failed ? "note" : "ok-note"} style={{ marginTop: 12 }}>{done.ok} imported{done.failed ? `, ${done.failed} failed (fix the symbol and press Import again)` : ""}.</div>}</div>
          <div className="modal-foot">
            {!done && <button className="btn ghost" disabled={busy} onClick={() => setRows(null)}>← Back</button>}
            <button className="btn ghost" disabled={busy} onClick={onClose}>{done ? "Close" : "Cancel"}</button>
            {(!done || done.failed > 0) && (
              <button className="btn primary" disabled={busy || checking || !ready.length} onClick={run}>
                {busy ? "Importing…" : checking ? "Checking symbols…" : `Import ${ready.length}`}
              </button>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
