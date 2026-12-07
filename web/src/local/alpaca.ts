// Night-session prices from Alpaca: an optional add-on, off until the user pastes their own free API key in Settings
// (the same rules as backend/invest/alpaca.py; alpaca.test.ts mirrors tests/test_alpaca.py). Yahoo has no
// night-session (21:00-04:00 New York) prices yet; Alpaca's free "overnight" feed (Blue Ocean ATS) has a last trade
// (15 minutes late on the free plan) and an indicative bid/ask. Asked only in the night session, only for US stocks
// Yahoo gave no night price for. Kept in memory only. Without a key the app works as before.
import { getJson, HttpError } from "./http";

export const URL_SNAPSHOTS = "https://data.alpaca.markets/v2/stocks/snapshots";
const MAX_SPREAD = 0.05;          // a bid/ask wider than 5% of its middle says nothing useful about the price

export type NightPrice = { price: number; time: number; estimate: boolean };
type Snap = { latestTrade?: { t?: string; p?: number }; latestQuote?: { t?: string; ap?: number; bp?: number } };
export type Keys = { id: string; secret: string };

export function keysOf(src?: { alpaca_key_id?: string; alpaca_secret?: string } | null): Keys | null {
  const id = src?.alpaca_key_id?.trim() ?? "", secret = src?.alpaca_secret?.trim() ?? "";
  return id && secret ? { id, secret } : null;
}

/** New York wall-clock hour and the epoch seconds of its midnight-relative parts, via Intl (DST-safe). */
function nyParts(t: number) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit",
                                               day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(new Date(t * 1000)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

/** Start of the current overnight window (Alpaca's feed opens at 20:00 New York), in epoch seconds. */
export function nightStart(now: number): number {
  const p = nyParts(now);
  const sinceMidnight = p.h * 3600 + p.mi * 60 + p.s;
  const midnight = now - sinceMidnight;                       // New York midnight today (a DST day is off by an hour at most)
  const start = p.h >= 20 ? midnight + 20 * 3600 : midnight - 4 * 3600;
  const q = nyParts(start);                                   // correct a DST shift: land exactly on 20:00
  let off = (q.h - 20) * 3600 + q.mi * 60 + q.s;
  if (off > 12 * 3600) off -= 86400;
  if (off < -12 * 3600) off += 86400;
  return start - off;
}

const when = (s?: string) => { const v = s ? Date.parse(s) : NaN; return Number.isFinite(v) ? Math.floor(v / 1000) : null; };

/** {alpaca symbol: price} from a snapshots answer: tonight's last trade, else the middle of tonight's bid and ask (an estimate). */
export function parse(snaps: Record<string, Snap> | null | undefined, now: number): Record<string, NightPrice> {
  const start = nightStart(now), out: Record<string, NightPrice> = {};
  for (const [sym, s] of Object.entries(snaps ?? {})) {
    if (!s || typeof s !== "object") continue;
    const tr = s.latestTrade ?? {}, qu = s.latestQuote ?? {};
    let t = when(tr.t);
    if (t != null && t >= start && typeof tr.p === "number" && tr.p > 0) { out[sym] = { price: tr.p, time: t, estimate: false }; continue; }
    t = when(qu.t);
    const ap = qu.ap, bp = qu.bp;
    if (t != null && t >= start && typeof ap === "number" && typeof bp === "number" && bp > 0 && bp <= ap) {
      const mid = (ap + bp) / 2;
      if ((ap - bp) / mid <= MAX_SPREAD) out[sym] = { price: Math.round(mid * 1e4) / 1e4, time: t, estimate: true };
    }
  }
  return out;
}

export const toAlpaca = (t: string) => t.replace(/-/g, ".");          // Yahoo's BRK-B is BRK.B there

export class AlpacaError extends Error {}

/** Night prices for Yahoo symbols, 100 per request. */
export async function fetchNight(tickers: string[], k: Keys, now = Date.now() / 1000): Promise<Record<string, NightPrice>> {
  const back = new Map(tickers.map((t) => [toAlpaca(t), t]));
  const syms = [...back.keys()], out: Record<string, NightPrice> = {};
  for (let i = 0; i < syms.length; i += 100) {
    const url = `${URL_SNAPSHOTS}?symbols=${encodeURIComponent(syms.slice(i, i + 100).join(","))}&feed=overnight`;
    let data: Record<string, Snap>;
    try {
      data = await getJson<Record<string, Snap>>(url, { "APCA-API-KEY-ID": k.id, "APCA-API-SECRET-KEY": k.secret });
    } catch (e) {
      const st = e instanceof HttpError ? e.status : 0;
      if (st === 401 || st === 403) throw new AlpacaError("Alpaca refused the key: check the key ID and secret in Settings.");
      if (st === 429) throw new AlpacaError("Alpaca is limiting requests right now; night prices pause for a few minutes.");
      if (st) throw new AlpacaError(`Alpaca answered HTTP ${st}.`);
      throw e;
    }
    for (const [sym, v] of Object.entries(parse(data, now))) { const t = back.get(sym); if (t) out[t] = v; }
  }
  return out;
}

/** The source the price cache asks: after a refused key it waits 10 minutes, after a network error 2. */
let pauseUntil = 0;
export async function night(tickers: string[], k: Keys | null, now = Date.now() / 1000): Promise<Record<string, NightPrice>> {
  if (!k || !tickers.length || Date.now() < pauseUntil) return {};
  try { return await fetchNight(tickers, k, now); }
  catch (e) { pauseUntil = Date.now() + (e instanceof AlpacaError ? 600_000 : 120_000); return {}; }
}
export function resetPause() { pauseUntil = 0; }

/** Settings' "Test" button: do these keys work? (one request for SPY). */
export async function check(k: Keys | null): Promise<{ ok: boolean; message: string }> {
  if (!k) return { ok: false, message: "Paste both the key ID and the secret first." };
  try { await fetchNight(["SPY"], k); }
  catch (e) { return { ok: false, message: e instanceof AlpacaError ? e.message : "Alpaca could not be reached. Check the internet connection." }; }
  resetPause();
  return { ok: true, message: "The key works. Night-session prices will come from Alpaca when Yahoo has none." };
}
