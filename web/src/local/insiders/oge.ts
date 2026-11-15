// US executive branch: OGE Form 278-T on the phone. Same source and row format as
// backend/invest/disclosures/oge.py; the text comes from pdf.js as table lines (pdfText.ts).
export type OgeTrade = {
  n: number; asset: string; ticker: string | null; tx: string; date: string; notified_late: boolean;
  amount: string; amount_min: number | null; amount_max: number | null; type: string; owner: null; comment: string | null;
};

const TX: Record<string, string> = { purchase: "buy", sale: "sell", "sale (partial)": "sell (partial)", exchange: "exchange" };
const AMT = String.raw`(?:Over \$[\d,]+|\$[\d,]+ - \$[\d,]+|\$[\d,]+ -|\$[\d,]+)`;
const ANCHOR = new RegExp(String.raw`^(\d+)\s+(.+?)\s+(Purchase|Sale \(Partial\)|Sale|Exchange)\s+(\d{2}\/\d{2}\/\d{4})\s+(Yes|No)\s+(${AMT})$`);
const STOP = /(?: - Page \d+$)|^(?:# DESCRIPTION|RECEIVED OVER$|30 DAYS AGO$|AMOUNT$|Endnotes$|Summary of Contents$|PART # ENDNOTE|Privacy Act Statement|5 U\.S\.C\.|The 278-T discloses)/;
const iso = (d: string) => `${d.slice(6, 10)}-${d.slice(0, 2)}-${d.slice(3, 5)}`;

/** Lines of one 278-T -> trades. A scanned report (no Integrity.gov text) returns electronic=false and no trades. */
export function parse278t(lines: string[]): { electronic: boolean; trades: OgeTrade[]; unread_rows: number } {
  if (!lines.some((l) => l.includes("Integrity"))) return { electronic: false, trades: [], unread_rows: 0 };
  type Open = { n: number; asset: string[]; tx: string; date: string; late: boolean; amount: string; closed: boolean };
  const rows: Open[] = [], notes = new Map<number, string>();
  let cur: Open | null = null;
  for (const raw of lines) {
    const ln = raw.replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
    if (!ln) continue;
    const e = /^Transactions (\d+) (.+)$/.exec(ln);
    if (e) { notes.set(Number(e[1]), e[2]); cur = null; continue; }
    if (STOP.test(ln)) { if (cur) cur.closed = true; continue; }
    const a = ANCHOR.exec(ln);
    if (a) {
      cur = { n: Number(a[1]), asset: [a[2]], tx: a[3], date: a[4], late: a[5] === "Yes", amount: a[6], closed: false };
      rows.push(cur);
      continue;
    }
    if (!cur || cur.closed) continue;
    let rest = ln;
    const tail = /\s*(\$[\d,]+)$/.exec(ln);
    if (tail && /-$/.test(cur.amount)) { cur.amount = `${cur.amount} ${tail[1]}`; rest = ln.slice(0, tail.index).trim(); }
    if (rest) cur.asset.push(rest);
  }
  const trades = rows.map((r): OgeTrade => {
    const asset = r.asset.join(" ").replace(/\bSee Endnote\b/g, "").replace(/\s+/g, " ").trim();
    const t = /\(([A-Z][A-Z.\-]{0,5})\)(?=[^()]*$)/.exec(asset);
    const n = [...r.amount.matchAll(/\$([\d,]+)/g)].map((m) => parseInt(m[1].replace(/,/g, ""), 10)), over = r.amount.startsWith("Over");
    return { n: r.n, asset, ticker: t ? t[1] : null, tx: TX[r.tx.toLowerCase()] ?? r.tx.toLowerCase(), date: iso(r.date), notified_late: r.late,
             amount: r.amount, amount_min: n[0] ?? null, amount_max: over || n.length < 2 ? null : n[1], type: t ? "stock" : "other",
             owner: null, comment: notes.get(r.n) ?? null };
  });
  const seen = new Set(trades.map((t) => t.n)), max = Math.max(0, ...seen);
  let unread = 0;
  for (let i = 1; i <= max; i++) if (!seen.has(i)) unread++;
  return { electronic: true, trades, unread_rows: unread };
}
