// Bulk import: turn whatever the user pastes (a broker export, a spreadsheet,
// plain typed lines, or a ProjectInvest backup) into holdings to add.
// Pure functions, no network: the modal resolves names to symbols afterwards.
import { buildPositions, type Position, type Tx } from "./local/portfolio";
import { parseJsonSafe } from "./safe";

export type ImportRow = {
  kind: "holding" | "cash" | "watch";
  ticker: string;                 // symbol, or "" when only a company name is known (see `query`)
  query?: string;                 // company name to look up when no symbol was given
  shares?: number;
  avg_cost?: number | null;       // per share, in the stock's currency
  amount?: number;                // money mode ("AAPL $5000") or the cash amount
  currency?: string;              // for cash
  date?: string | null;
  line: number;
  label?: string;                 // company name from a backup
  txs?: Tx[];                     // backup / transfer code: this stock's whole trade history (imported trade by trade)
};
export type Parsed = {
  format: "backup" | "table" | "text" | "empty";
  rows: ImportRow[];
  skipped: { line: number; text: string; why: string }[];
};

const SYMBOL = /^[A-Z0-9][A-Z0-9.\-=^]{0,14}$/;
const CUR_SYMBOL: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "₪": "ILS" };
const NOISE = new Set(["shares", "share", "sh", "shs", "at", "x", "of", "bought", "buy", "stock", "stocks", "units", "unit", "for", "each",
  "price", "avg", "average", "cost", "per", "on", "and", "the", "i", "have", "own", "in", "worth", "pcs", "qty", "quantity"]);

/** "1,234.56" · "1.234,56" · "$1 234" · "(12.5)" · "12'000" -> number (NaN if not one).
 *  `comma`: the file/line is known to use a decimal comma (European), so "1.000" is a thousand. */
export function parseNumber(raw: string, comma = false): number {
  // a currency around the number: "US$300.50", "USD 180.00", "150.00 USD"
  let s = raw.trim().replace(/(US|CA|C|AU|A|HK)(?=\$)/i, "").replace(/^([-+(]?)(USD|EUR|GBP|GBX|ILS|ILA|CAD|AUD|CHF|JPY|HKD|SEK|NOK|DKK)(?=[\s\d.,(-])|(USD|EUR|GBP|GBX|ILS|ILA|CAD|AUD|CHF|JPY|HKD|SEK|NOK|DKK)$/gi, "$1")
    .replace(/[$€£₪\s']/g, "");
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith("-")) { neg = !neg; s = s.slice(1); } else if (s.startsWith("+")) s = s.slice(1);
  if (!/^\d[\d.,]*$/.test(s)) return NaN;
  const lastDot = s.lastIndexOf("."), lastComma = s.lastIndexOf(",");
  if (comma && lastComma < 0) {
    s = s.replace(/\./g, "");                                      // 1.000 = one thousand
  } else if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? "." : ",";                 // the later one is the decimal mark
    s = s.split(dec === "." ? "," : ".").join("").replace(dec, ".");
  } else if (comma && lastComma >= 0) {
    s = s.replace(",", ".");                                      // known decimal comma: 0,500 is a half, not 500
  } else if (lastComma >= 0) {
    s = /^[1-9]\d{0,2}(,\d{3})+$/.test(s)               // a thousands group never starts with 0: "0,125" is an eighth
      ? s.replace(/,/g, "") : s.replace(",", ".");
  } else if ((s.match(/\./g) || []).length > 1) {
    s = s.replace(/\./g, "");                                      // 1.234.567
  }
  const v = Number(s);
  return neg ? -v : v;
}

/** "NASDAQ:AAPL" · "AAPL US" · "aapl" (in a symbol column) -> "AAPL" */
export function cleanSymbol(raw: string): string {
  let s = raw.trim().toUpperCase();
  if (s.includes(":")) s = s.split(":").pop()!.trim();
  s = s.replace(/\s+(US|UW|UN|UQ|EQUITY)$/, "");
  return SYMBOL.test(s) ? s : "";
}

/** Does this text write decimals with a comma (European)? "120,50" / "72,5" say so; "1,500" alone does not. */
const DEC_COMMA = /(^|[^\d.,])\d+,\d{1,2}(?![\d.,])/;
const DOT_GROUPS = /(^|[^\d.,])\d{1,3}(\.\d{3})+,\d{1,2}(?![\d.,])/;        // 45.000,00
const usesDecimalComma = (text: string) => (DEC_COMMA.test(text) || DOT_GROUPS.test(text)) && !/\d\.\d{1,2}(?![\d.,])/.test(text.replace(/\d{4}-\d{1,2}-\d{1,2}/g, ""));

function splitCsv(line: string, delim: string): string[] {
  if (delim === "  ") return line.trim().split(/\s{2,}|\t/);
  const out: string[] = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

/** Line breaks inside a quoted cell (a broker's long description) become spaces: each row is one line. */
function joinQuoted(src: string): string {
  if (((src.match(/"/g) ?? []).length) % 2) return src;                  // an odd quote is text, not a quoted cell
  let out = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"') {
      if (q && src[i + 1] === '"') { out += '""'; i++; continue; }        // a quote inside a quoted cell
      if (q) q = false;
      else if (i === 0 || /[,;\t\n]/.test(src[i - 1])) q = true;
    }
    out += q && ch === "\n" ? " " : ch;
  }
  return out;
}

type Cols = { ticker?: number; name?: number; shares?: number; avg?: number; total?: number; date?: number; action?: number; price?: number; fee?: number };
function mapHeader(cells: string[]): Cols | null {
  const c: Cols = {};
  cells.forEach((raw, i) => {
    const h = raw.toLowerCase().replace(/[^a-z %/]/g, " ").replace(/\s+/g, " ").trim();
    if (!h) return;
    const free = (k: keyof Cols) => c[k] === undefined;
    if (free("ticker") && /^(symbol|ticker|instrument|code|stock symbol|ticker symbol|security id)$/.test(h)) c.ticker = i;
    else if (free("shares") && /(^| )(shares|quantity|qty|units|position|no of shares|holding|holdings)( |$)/.test(h) && !/value|price|cost/.test(h)) c.shares = i;
    else if (free("avg") && /(avg|average|purchase|buy|paid|open|unit|cost) ?(price|cost)|cost ?\/ ?share|cost per share|price paid|avg cost|average cost|cost basis per/.test(h) && !/total|current|market|last/.test(h)) c.avg = i;
    else if (free("total") && /^(cost basis|total cost|book value|book cost|cost|invested|amount invested|cost basis total)$/.test(h)) c.total = i;
    else if (free("date") && /date/.test(h)) c.date = i;
    else if (free("action") && /^(action|side|type|transaction|transaction type|trans code|transaction code|buy sell|buy\/sell|activity|trade type)$/.test(h)) c.action = i;
    else if (free("price") && /^(price|t price|trade price|execution price|fill price|price per share|price ?\/ ?share)$/.test(h)) c.price = i;
    else if (free("fee") && /^(fees?|commissions?|comm)( (and )?(fees?|commissions?|comm))?$/.test(h.replace(/\//g, " ").replace(/\s+/g, " "))) c.fee = i;
    else if (free("name") && /(name|description|company|security|asset|stock)/.test(h)) c.name = i;
  });
  if (c.date === undefined) { const at = cells.findIndex((x) => /^time$/i.test(x.trim())); if (at >= 0) c.date = at; }
  return (c.ticker !== undefined || c.name !== undefined) && c.shares !== undefined ? c : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SLASH = /(?<!\d)(\d{1,2})[/](\d{1,2})[/](\d{4}|\d{2})(?!\d)/;
/** Do this file's slash dates put the day first? One row whose first part is above 12 decides for every row of the file. */
function dayFirst(cells: string[], european: boolean): boolean {
  const m = cells.map((c) => c.match(SLASH)).filter((x): x is RegExpMatchArray => !!x);
  return m.some((x) => +x[1] > 12) || (european && !m.some((x) => +x[2] > 12));
}
/** A real calendar date as YYYY-MM-DD, or null. Slash dates are month/day/year (US brokers) unless the file (`dmy`) or the
 *  first part (25/03/2024) says the day comes first; dots are always day.month.year (European). */
const isoDate = (s: string | undefined, dmy = false): string | null => {
  if (!s) return null;
  const ok = (y: number, mo: number, d: number) => {
    const t = new Date(Date.UTC(y, mo - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d
      ? `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
  };
  const m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return ok(+m[1], +m[2], +m[3]);
  const sl = s.match(SLASH);
  if (sl) { const y = +sl[3] < 100 ? 2000 + +sl[3] : +sl[3]; return dmy || +sl[1] > 12 ? ok(y, +sl[2], +sl[1]) : ok(y, +sl[1], +sl[2]); }
  const named = s.match(/(?<!\d)(\d{1,2})[- ]([A-Za-z]{3})[A-Za-z]*[-, ]+(\d{4}|\d{2})(?!\d)/) ?? s.match(/([A-Za-z]{3})[A-Za-z]*\.? (\d{1,2}),? (\d{4})/);
  if (named) {                                                    // 10-Mar-2024, 10 March 2024, Mar 10, 2024
    const [d, mon] = /^\d/.test(named[1]) ? [named[1], named[2]] : [named[2], named[1]];
    const mo = MONTHS.indexOf(mon.toLowerCase());
    if (mo >= 0) return ok(+named[3] < 100 ? 2000 + +named[3] : +named[3], mo + 1, +d);
  }
  const dot = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  return dot ? ok(+dot[3], +dot[2], +dot[1]) : null;
};

/** Trades in the order they happened. Broker files are often newest first: then rows of the same day are
 *  reversed too, and on one day buys go before sells (a same-day buy and sell must not read as selling
 *  shares not yet bought). Ids are renumbered in that order (buildPositions breaks date ties by id). */
export function orderTrades(txs: Tx[]): Tx[] {
  const dated = txs.filter((t) => t.date !== "1970-01-01");
  const desc = dated.length > 1 && dated[0].date > dated[dated.length - 1].date;
  return txs.map((t, i) => ({ t, i: desc ? -i : i }))
    .sort((a, b) => (a.t.date < b.t.date ? -1 : a.t.date > b.t.date ? 1 : a.t.side !== b.t.side ? (a.t.side === "buy" ? -1 : 1) : a.i - b.i))
    .map(({ t }, k) => ({ ...t, id: k + 1 }));
}

function byTicker(txs: Tx[]): Map<string, Tx[]> {
  const m = new Map<string, Tx[]>();
  for (const t of txs) { const l = m.get(t.ticker); if (l) l.push(t); else m.set(t.ticker, [t]); }
  return m;
}

function parseTable(lines: string[], headerAt: number, delim: string, cols: Cols, out: Parsed) {
  const body = lines.slice(headerAt + 1);
  const comma = delim === ";" || usesDecimalComma(body.join("\n"));
  const num = (cell: string | undefined) => parseNumber(cell ?? "", comma);
  // A trade history (Buy/Sell rows) is replayed into positions with the average-cost method, not added up.
  const rows = body.filter((l) => l.trim()).map((l) => splitCsv(l, delim));
  const cellsOf = (k: number | undefined) => (k === undefined ? [] : rows.map((r) => r[k] ?? ""));
  // "Type: Cash / Margin" in a list of positions is the account's kind, not what was done.
  if (cols.action !== undefined && cols.date === undefined && !cellsOf(cols.action).some((c) => /\b(buy|bought|purchase|reinvest|sell|sold|sale)/i.test(c))) delete cols.action;
  // No action column, but dates and some negative quantities: signed trades (-4 is a sale of 4).
  const signed = cols.action === undefined && cols.date !== undefined && cellsOf(cols.shares).some((c) => num(c) < 0) && cellsOf(cols.shares).some((c) => num(c) > 0);
  const history = cols.action !== undefined || signed;
  const dmy = dayFirst(cellsOf(cols.date), comma);
  const undated = new Map<string, string>();                    // stocks with a trade whose date could not be read
  const txs: Tx[] = [];
  const names = new Map<string, string>();
  for (let i = headerAt + 1; i < lines.length; i++) {
    const text = lines[i];
    if (!text.trim()) continue;
    const cells = splitCsv(text, delim);
    const rawT = cols.ticker !== undefined ? cells[cols.ticker] ?? "" : "";
    const name = cols.name !== undefined ? cells[cols.name] ?? "" : "";
    const shares = num(cells[cols.shares!]);
    if (/^(total|totals|cash|account total|pending)/i.test(rawT || name) || cells.some((c) => /^(sub)?total$/i.test(c))) { out.skipped.push({ line: i + 1, text, why: "summary row" }); continue; }
    if (history) {
      const act = signed ? (shares < 0 ? "sell" : "buy") : (cells[cols.action!] ?? "").toLowerCase();
      // "Sell Short" / "Buy to Cover" open and close a short position: not owned shares, so not a sell or a buy here.
      if (/\bshort\b|\bcover/.test(act)) { out.skipped.push({ line: i + 1, text, why: `a short sale or cover ("${act}"): the app tracks shares you own` }); continue; }
      // A broker's "Stock Split" row adds the new shares: a buy at no cost keeps the position's total cost.
      const split = /\bsplit/.test(act) && shares > 0;
      const side = split || /\b(buy|bought|purchase|reinvest)/.test(act) ? "buy" : /\b(sell|sold|sale)/.test(act) ? "sell" : null;
      if (!side) { out.skipped.push({ line: i + 1, text, why: `not a buy or sell ("${act || "blank"}")` }); continue; }
      const qty = Math.abs(shares);
      const ticker = cleanSymbol(rawT);
      if (!(qty > 0)) { out.skipped.push({ line: i + 1, text, why: "no share count" }); continue; }
      if (!ticker) { out.skipped.push({ line: i + 1, text, why: "no symbol" }); continue; }
      const px = split ? 0 : Math.abs(cols.price !== undefined ? num(cells[cols.price]) : cols.avg !== undefined ? num(cells[cols.avg]) : NaN);
      const when = cols.date !== undefined ? isoDate(cells[cols.date], dmy) : null;
      if (cols.date !== undefined && !when) undated.set(ticker, cells[cols.date] ?? "");
      const fee = cols.fee !== undefined ? Math.abs(num(cells[cols.fee])) : 0;
      txs.push({ id: i, ticker, side, shares: qty, price: isFinite(px) ? px : 0, fee: isFinite(fee) ? fee : 0, date: when || "1970-01-01",
                 cost_known: isFinite(px) ? 1 : 0, source: "trade", note: null });
      if (name) names.set(ticker, name);
      continue;
    }
    if (shares < 0) { out.skipped.push({ line: i + 1, text, why: "negative amount (a short position or a sale?)" }); continue; }
    if (!(shares > 0)) { out.skipped.push({ line: i + 1, text, why: "no share count" }); continue; }
    const ticker = cleanSymbol(rawT);
    if (!ticker && !name.trim()) { out.skipped.push({ line: i + 1, text, why: "no symbol" }); continue; }
    let avg: number | null = cols.avg !== undefined ? num(cells[cols.avg]) : NaN;
    if (!(avg >= 0) && cols.total !== undefined) {
      const total = num(cells[cols.total]);
      avg = total > 0 ? total / shares : NaN;
    }
    out.rows.push({ kind: "holding", ticker, query: ticker ? undefined : name.trim(), shares, avg_cost: avg >= 0 ? avg : null,
                    date: cols.date !== undefined ? isoDate(cells[cols.date], dmy) : null, line: i + 1 });
  }
  if (history && txs.length) {
    for (const [ticker, list] of byTicker(orderTrades(txs))) {
      let p: Position;
      // The order of the trades decides the average cost: with an unread date it would only be a guess.
      if (undated.has(ticker) && list.some((t) => t.side === "sell")) {
        out.skipped.push({ line: 0, text: ticker, why: `a trade's date could not be read ("${undated.get(ticker)}")` });
        continue;
      }
      // One stock that does not add up (a missing buy, an older file) is reported; the other stocks still import.
      try { p = buildPositions(list).get(ticker)!; } catch (e) {
        out.skipped.push({ line: 0, text: ticker, why: `trade history does not add up: ${(e as Error).message}` });
        continue;
      }
      // One holding per stock, set in one step (a failed lookup never leaves a stock half imported); fees are in its cost.
      if (p.shares <= 1e-9) { out.skipped.push({ line: 0, text: p.ticker, why: "sold out: no shares left" }); continue; }
      out.rows.push({ kind: "holding", ticker: p.ticker, shares: +p.shares.toFixed(8), avg_cost: p.cost_known ? p.cost / p.shares : null,
                      date: p.first_date === "1970-01-01" ? null : p.first_date, line: 0 });
    }
  }
}

function parseLine(text: string, line: number, out: Parsed) {
  let s = text.trim();
  if (!s || /^(#|\/\/)/.test(s)) return;
  const date = isoDate(s);
  s = s.replace(/\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}\/\d{4}|\d{1,2}\.\d{1,2}\.\d{4}/, " ");
  const comma = usesDecimalComma(s);
  const nums: { v: number; money: boolean }[] = [];
  // Symbols may contain digits/dots (BRK.B, 0700.HK, BTC-USD): take word tokens first, numbers from the rest.
  const words: string[] = [];
  for (const tok of s.replace(/[,;:|\t]+(?=\s|$)|[:|\t]/g, " ").replace(/@/g, " @ ").split(/\s+/).filter(Boolean)) {
    const bare = tok.replace(/^[($€£₪]+|[)]+$/g, "").replace(/^[-+]/, "").replace(/^[$€£₪]+/, "");
    const n = parseNumber(tok, comma);
    if (/^[\d.,']+$/.test(bare) && isFinite(n)) nums.push({ v: n, money: /[$€£₪]/.test(tok) });
    else if (tok !== "@" && tok !== "×" && tok !== "*") words.push(tok.replace(/^[^\w^]+|[^\w]+$/g, ""));
  }
  // "AAPL x10" / "10x AAPL" / "10sh"
  const kept: string[] = [];
  for (const w of words) {
    const m = w.match(/^x?(\d[\d.,]*)(x|sh|shares)?$/i);
    if (m && (w.toLowerCase().startsWith("x") || m[2])) { nums.unshift({ v: parseNumber(m[1]), money: false }); continue; }
    if (w && !NOISE.has(w.toLowerCase())) kept.push(w);
  }
  if (!kept.length && !nums.length) return;
  if (kept.some((w) => /^cash$/i.test(w))) {
    const cur = kept.find((w) => /^[A-Za-z]{3}$/.test(w) && !/^cash$/i.test(w))?.toUpperCase()
      ?? Object.entries(CUR_SYMBOL).find(([sym]) => text.includes(sym))?.[1];
    if (nums.length) out.rows.push({ kind: "cash", ticker: "", amount: nums[0].v, currency: cur, line });
    else out.skipped.push({ line, text, why: "cash line without an amount" });
    return;
  }
  if (!nums.length) { out.skipped.push({ line, text, why: "no share count" }); return; }
  if (!kept.length) { out.skipped.push({ line, text, why: "no symbol" }); return; }
  // One token written like a symbol (AAPL, VOD.L, BTC-USD) is the ticker; anything else is a company name to look up.
  const one = kept.length === 1 ? kept[0] : "";
  const looksSymbol = one && SYMBOL.test(one.toUpperCase()) && (one === one.toUpperCase() || /[.\-=^\d]/.test(one));
  const row: ImportRow = { kind: "holding", ticker: looksSymbol ? one.toUpperCase() : "", line, date };
  if (!looksSymbol) row.query = kept.join(" ");
  if (nums.some((n) => n.v < 0)) { out.skipped.push({ line, text, why: "negative amount (a short position or a sale?)" }); return; }
  if (nums.length === 1 && nums[0].money) row.amount = nums[0].v;           // "AAPL $5000": money mode
  else {
    // Shares = the first number without a currency sign; price = a number with one, else the next number.
    const qty = nums.find((n) => !n.money) ?? nums[0];
    const px = nums.find((n) => n !== qty && n.money) ?? nums.find((n) => n !== qty);
    row.shares = qty.v; row.avg_cost = px ? px.v : null;
  }
  if ((row.shares ?? row.amount ?? 0) <= 0) { out.skipped.push({ line, text, why: "amount must be above zero" }); return; }
  out.rows.push(row);
}

const num = (v: unknown, min = 0) => typeof v === "number" && Number.isFinite(v) && v >= min;
/** A trade from a backup file has the shape the math expects (strings where strings go, finite numbers). */
export function validTx(t: unknown): t is Tx {
  if (!t || typeof t !== "object") return false;
  const x = t as Partial<Tx>;
  return typeof x.ticker === "string" && x.ticker.length > 0 && x.ticker.length <= 32
    && (x.side === "buy" || x.side === "sell") && num(x.id) && num(x.shares) && (x.shares as number) > 0
    && num(x.price) && (x.fee == null || num(x.fee)) && typeof x.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(x.date)
    && (x.note == null || typeof x.note === "string");
}

function parseBackup(text: string): Parsed | null {
  let d: { v?: number; txs?: Tx[]; cash?: Record<string, number>; watchlist?: { ticker: string }[]; assets?: Record<string, { name?: string }> };
  try { d = parseJsonSafe(text); } catch { return null; }
  if (!d || typeof d !== "object" || d.v !== 1 || !Array.isArray(d.txs)) return null;
  const out: Parsed = { format: "backup", rows: [], skipped: [] };
  let n = 0;
  // A backup is a file from outside: trades with a missing or odd field are listed as skipped, never imported.
  const good = d.txs.filter((t, i) => {
    const ok = validTx(t);
    if (!ok) out.skipped.push({ line: i + 1, text: String((t as Partial<Tx> | null)?.ticker ?? "?").slice(0, 40), why: "not a valid trade in this backup" });
    return ok;
  });
  // One row per stock, carrying all its trades (sold-out stocks too: their realized P/L is part of the history).
  const sorted = [...good].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  for (const [ticker, txs] of byTicker(sorted)) {
    n++;
    let p: Position;
    // The preview counts in today's shares (`split_factor`: the stock split since then, when the sender knew it).
    try { p = buildPositions(todayUnits(txs)).get(ticker)!; } catch (e) {
      if (txs[0].side === "buy" && !txs.some((t) => t.split_factor)) {      // maybe only a split this file does not mention: the import itself checks
        out.rows.push({ kind: "holding", ticker, date: txs[0].date, line: n, label: d.assets?.[ticker]?.name, txs });
        continue;
      }
      out.skipped.push({ line: n, text: ticker, why: `trade history does not add up: ${(e as Error).message}` });
      continue;
    }
    const open = p.shares > 1e-9;
    out.rows.push({ kind: "holding", ticker, shares: open ? +p.shares.toFixed(8) : 0, avg_cost: open && p.cost_known ? p.cost / p.shares : null,
                    date: p.first_date, line: n, label: d.assets?.[ticker]?.name, txs });
  }
  const cash = d.cash && typeof d.cash === "object" ? d.cash : {};
  for (const [currency, amount] of Object.entries(cash)) if (typeof amount === "number" && Number.isFinite(amount) && amount && /^[A-Z]{3}$/.test(currency)) out.rows.push({ kind: "cash", ticker: "", amount, currency, line: ++n });
  for (const w of Array.isArray(d.watchlist) ? d.watchlist : []) if (typeof w?.ticker === "string" && w.ticker.length <= 32) out.rows.push({ kind: "watch", ticker: String(w.ticker).toUpperCase(), line: ++n });
  return out;
}

/** Trades of a backup in today's share units, where it says a stock split came after them. */
export const todayUnits = (txs: Tx[]): Tx[] => txs.map((t) => {
  const f = t.split_factor;
  return typeof f === "number" && Number.isFinite(f) && f > 0 && f !== 1 ? { ...t, shares: t.shares * f, price: t.price / f } : t;
});

/** What importTrades needs from the backend (api on the PC server or the phone). */
export type TradeSink = { replaceTrades(ticker: string, txs: Tx[]): Promise<unknown> };

/** One stock from a backup, with its whole history: replaces that stock's trades in one step, or changes nothing. Trades go
 *  in as entered; a typed holding ("I own N") stays one, true on the day it was typed (that decides which splits count). */
export async function importTrades(b: TradeSink, ticker: string, txs: Tx[]): Promise<void> {
  const list = [...txs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  if (!list.length) return;
  try { await b.replaceTrades(ticker, list); }
  catch (e) { throw new Error(`${(e as Error).message} (${ticker} was not imported; what you had is unchanged)`, { cause: e }); }
}

/** Same stock on several lines (several accounts / lots): one position, weighted average cost. */
function merge(rows: ImportRow[]): ImportRow[] {
  const out: ImportRow[] = [];
  const seen = new Map<string, ImportRow>();
  for (const r of rows) {
    const key = r.kind === "cash" ? `cash:${r.currency ?? ""}` : r.ticker ? `t:${r.ticker}` : `q:${(r.query ?? "").toLowerCase()}`;
    const prev = seen.get(key);
    if (!prev || (r.kind === "holding" && (r.amount != null || prev.amount != null))) { seen.set(key, r); out.push(r); continue; }
    if (r.kind === "cash") { prev.amount = (prev.amount ?? 0) + (r.amount ?? 0); continue; }
    const a = prev.shares ?? 0, b = r.shares ?? 0;
    prev.avg_cost = prev.avg_cost != null && r.avg_cost != null ? (prev.avg_cost * a + r.avg_cost * b) / (a + b) : null;
    prev.shares = a + b;
    if (r.date && (!prev.date || r.date < prev.date)) prev.date = r.date;
  }
  return out;
}

export function parseImport(text: string): Parsed {
  const src = joinQuoted(text.replace(/^﻿/, "").replace(/\r\n?/g, "\n"));
  if (!src.trim()) return { format: "empty", rows: [], skipped: [] };
  if (src.trim().startsWith("{")) {
    const b = parseBackup(src);
    if (b) return b;
  }
  const lines = src.split("\n");
  // A table: some line in the first few is a header we understand (broker files often start with a title).
  for (let i = 0; i < Math.min(lines.length, 12); i++) {
    for (const delim of ["\t", ";", ",", "  "]) {
      if (delim !== "  " && !lines[i].includes(delim)) continue;
      const cols = mapHeader(splitCsv(lines[i], delim));
      if (cols) {
        const out: Parsed = { format: "table", rows: [], skipped: [] };
        parseTable(lines, i, delim, cols, out);
        return { ...out, rows: merge(out.rows) };
      }
    }
  }
  const out: Parsed = { format: "text", rows: [], skipped: [] };
  lines.forEach((l, i) => parseLine(l, i + 1, out));
  return { ...out, rows: merge(out.rows) };
}
