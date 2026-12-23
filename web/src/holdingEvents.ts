import { useEffect, useMemo, useState } from "react";
import { api, type Holding, type StockCalendar } from "./api";

// Each holding's calendar (earnings, dividend dates) is kept in memory for 6 hours, like the PC server does,
// so the Portfolio's "This week" card and the Calendar page don't ask Yahoo again on every visit. Never on disk.
const TTL = 6 * 3600e3;
const kept = new Map<string, { at: number; cal: StockCalendar }>();

/** The holdings' calendars, read three at a time; a stock whose calendar can't be read is left out. */
export function useHoldingCalendars(holdings: Holding[]): { cals: Record<string, StockCalendar>; done: boolean; failed: number } {
  const tickers = useMemo(() => holdings.filter((h) => h.kind !== "crypto").map((h) => h.ticker).sort().join(","), [holdings]);
  const [state, setState] = useState<{ key: string; cals: Record<string, StockCalendar>; done: boolean; failed: number }>({ key: "", cals: {}, done: false, failed: 0 });
  useEffect(() => {
    let live = true;
    const list = tickers ? tickers.split(",") : [];
    const now = Date.now();
    const start: Record<string, StockCalendar> = {};
    for (const t of list) { const k = kept.get(t); if (k && now - k.at < TTL) start[t] = k.cal; }
    const todo = list.filter((t) => !start[t]);
    setState({ key: tickers, cals: start, done: !todo.length, failed: 0 });
    let i = 0;
    const worker = async () => {
      while (live && i < todo.length) {
        const t = todo[i++];
        try {
          const c = await api.stockCalendar(t);
          kept.set(t, { at: Date.now(), cal: c });
          if (live) setState((p) => ({ ...p, cals: { ...p.cals, [t]: c } }));
        } catch { if (live) setState((p) => ({ ...p, failed: p.failed + 1 })); }   // left out: not confirmed
      }
    };
    void Promise.all([worker(), worker(), worker()]).then(() => { if (live) setState((p) => ({ ...p, done: true })); });
    return () => { live = false; };
  }, [tickers]);
  return state.key === tickers ? { cals: state.cals, done: state.done, failed: state.failed } : { cals: {}, done: false, failed: 0 };
}

export type DateEvent = { date: string; kind: "earnings" | "exdiv" | "pay"; ticker: string; detail: string; past: boolean };

/** Every date the holdings' calendars give (earnings, ex-dividend and dividend pay days), for the Calendar page. */
export function holdingDates(cals: Record<string, StockCalendar>, today: string): DateEvent[] {
  const out: DateEvent[] = [];
  const add = (date: string | null | undefined, kind: DateEvent["kind"], ticker: string, due: string, done = due) => {
    if (date) out.push({ date, kind, ticker, detail: date < today ? done : due, past: date < today });
  };
  for (const [t, c] of Object.entries(cals)) {
    for (const d of [c.earnings.next, c.earnings.last]) add(d, "earnings", t, "Earnings due", "Earnings reported");
    add(c.dividends?.ex_date, "exdiv", t, "Ex-dividend day");
    add(c.dividends?.pay_date, "pay", t, "Dividend is paid", "Dividend was paid");
  }
  return out;
}

export type WeekEvent = { date: string; ticker: string; kind: "earnings" | "exdiv" | "pay"; amount: number | null; currency: string; shares: number };

const plusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** Earnings, ex-dividend and dividend pay days of the holdings from `today` through the next 6 days, by date.
 *  `amount` is the last dividend per share (Yahoo's), only on dividend days: an estimate of the next one. */
export function weekAhead(cals: Record<string, StockCalendar>, holdings: Holding[], today: string, days = 7): WeekEvent[] {
  const end = plusDays(today, days - 1);
  const inWeek = (d: string | null | undefined): d is string => !!d && d >= today && d <= end;
  const out: WeekEvent[] = [];
  for (const h of holdings) {
    const c = cals[h.ticker];
    if (!c) continue;
    const base = { ticker: h.ticker, currency: h.currency, shares: h.shares };
    if (inWeek(c.earnings.next)) out.push({ ...base, date: c.earnings.next, kind: "earnings", amount: null });
    const per = c.dividends?.last?.amount ?? null;
    if (inWeek(c.dividends?.ex_date)) out.push({ ...base, date: c.dividends!.ex_date!, kind: "exdiv", amount: per });
    if (inWeek(c.dividends?.pay_date)) out.push({ ...base, date: c.dividends!.pay_date!, kind: "pay", amount: per });
  }
  const order = { earnings: 0, exdiv: 1, pay: 2 };
  return out.sort((a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind] || a.ticker.localeCompare(b.ticker));
}
