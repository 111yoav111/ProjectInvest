// US House Periodic Transaction Reports on the phone: the same source and the same row format as
// backend/invest/disclosures/house.py, but the text comes from pdf.js as clean table lines
// (pdfText.ts), so the parser is simpler than the Python one. Kept in memory only.
export type RawTrade = {
  asset: string; ticker: string | null; type: string; tx: string; date: string; notified: string; owner: string;
  amount: string; amount_min: number | null; amount_max: number | null;
};

const TX: Record<string, string> = { P: "buy", S: "sell", "S (partial)": "sell (partial)", E: "exchange" };
const OWNER: Record<string, string> = { SP: "spouse", JT: "joint", DC: "dependent child" };
// Asset type codes: https://fd.house.gov/reference/asset-type-codes.aspx
const ASSET: Record<string, string> = { ST: "stock", OP: "option", EF: "ETF", MF: "mutual fund", CS: "corporate bond", GS: "government security",
  OT: "other", PS: "stock (not public)", CT: "crypto", AB: "asset-backed", OL: "LLC", RP: "real estate", SA: "stock appreciation right",
  PE: "private equity", HN: "hedge fund", BA: "bank account", WU: "whole life insurance" };

const AMT = String.raw`(?:Spouse\/DC\s+)?(?:\$[\d,]+(?:\.\d\d)?\s*-\s*\$[\d,]+(?:\.\d\d)?|Over\s+\$[\d,]+|\$[\d,]+(?:\.\d\d)?\s*-|\$[\d,]+(?:\.\d\d)?\s*\+?)`;
// "[SP] <asset...> <P|S|S (partial)|E> <trade date> <notification date> <amount, maybe cut at the dash>"
const ANCHOR = new RegExp(String.raw`^(?:(SP|JT|DC)\s+)?(.*?)\s*(?:^|\s)(S\s*\(partial\)|P|S|E)\s+(\d{2}\/\d{2}\/\d{4})\s+(\d{2}\/\d{2}\/\d{4})\s+(${AMT})\s*$`);
const META = /^(?:F\s+S\s*:|S\s+O\s*:|D\s*:|C\s*:|L\s*:)/;                    // filing status, sub-holding, description, comments, location
const END = /^(?:\* For the complete list|I\s+V\s+D|I\s+P\s+O|C\s+S\s*$|I CERTIFY|Digitally Signed)/;
const FURNITURE = /^(?:Filing ID #\d+|P\s+T\s+R\s*$|Clerk of the House|F\s+I\s*$|Name:|Status:|State\/District:|T\s*$|ID Owner Asset|Type Date|\$200\?|Amount Cap|Gains >)/;

const iso = (d: string) => `${d.slice(6, 10)}-${d.slice(0, 2)}-${d.slice(3, 5)}`;
const nums = (s: string) => [...s.matchAll(/\$([\d,]+(?:\.\d\d)?)/g)].map((m) => Math.round(parseFloat(m[1].replace(/,/g, ""))));

/** Lines of one electronic PTR (from pdfLines) -> its trades and the filer's header fields. */
export function parsePtr(lines: string[]): { name: string; status: string; district: string; trades: RawTrade[] } {
  const head = (k: string) => (lines.find((l) => l.startsWith(k + ":")) ?? "").slice(k.length + 1).trim();
  type Open = { owner: string; asset: string[]; tx: string; date: string; notified: string; amount: string; closed: boolean };
  const rows: Open[] = [];
  let cur: Open | null = null;
  for (const raw of lines) {
    const ln = raw.replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
    if (!ln || FURNITURE.test(ln)) continue;
    if (END.test(ln)) { cur = null; continue; }
    if (META.test(ln)) { if (cur) cur.closed = true; continue; }
    const a = ANCHOR.exec(ln);
    if (a) {
      cur = { owner: OWNER[a[1] ?? ""] ?? "self", asset: a[2] ? [a[2]] : [], tx: a[3].replace(/\s*\(/, " ("), date: a[4], notified: a[5], amount: a[6], closed: false };
      rows.push(cur);
      continue;
    }
    if (!cur || cur.closed) continue;                    // free text (a wrapped comment), not part of a row
    // A wrapped line of the same row: more of the asset name and, when the amount was cut at its dash, its end.
    let rest = ln;
    const tail = /\s*(\$[\d,]+(?:\.\d\d)?)$/.exec(ln);
    if (tail && /-\s*$/.test(cur.amount)) { cur.amount = `${cur.amount.trim()} ${tail[1]}`; rest = ln.slice(0, tail.index).trim(); }
    if (rest) cur.asset.push(rest);
  }
  const trades: RawTrade[] = [];
  for (const r of rows) {
    const text = r.asset.join(" ").replace(/\s+/g, " ").trim();
    const code = /\[([A-Z]{2})\]/.exec(text);
    if (!code) continue;                                 // not a transaction row we can stand behind
    const asset = text.slice(0, code.index).trim();
    const tick = /\(([A-Z][A-Z0-9.\-]{0,7})\)\s*$/.exec(asset) ?? /\(([A-Z][A-Z0-9.\-]{0,7})\)/.exec(asset);
    const n = nums(r.amount), over = /Over/i.test(r.amount);
    trades.push({ asset, ticker: tick ? tick[1] : null, type: ASSET[code[1]] ?? code[1], tx: TX[r.tx] ?? r.tx, date: iso(r.date), notified: iso(r.notified),
                  owner: r.owner, amount: r.amount.replace(/\s+/g, " ").trim(), amount_min: n[0] ?? null,
                  amount_max: over || n.length < 2 ? null : n[1] });
  }
  return { name: head("Name"), status: head("Status"), district: head("State/District"), trades };
}
