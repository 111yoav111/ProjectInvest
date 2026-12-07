// Same defaults as backend/invest/settings.py (the phone mode has no server).
import type { Settings } from "./api";

export const DEFAULT_SETTINGS: Settings = {
  base_currency: "USD",
  refresh_seconds: 60,
  layout: { main_chart: "holdings", show_sector_chart: true, show_history: true, show_table: true,
            history_range: "1Y", history_mode: "actual", accent: "blue" },
  profile: { configured: false, risk_tolerance: null, horizon: null, styles: [], avoid_sectors: [],
             max_position_pct: null, notes: "" },
  scans: { daily_report: { enabled: false, time: "08:30", scope: "holdings" },
           alerts: { enabled: false, move_pct: 5.0, news: true }, default_universe: "sp500" },
  agent: { allow_portfolio_edits: "on_request", web_chat: true },
  sources: { senate_terms_accepted: false, sec_contact_name: "", sec_contact_email: "", alpaca_key_id: "", alpaca_secret: "" },
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Deep merge (objects merge, everything else replaces), like _merge in settings.py. */
export function mergeSettings<T>(base: T, over: Partial<T> | undefined): T {
  const out: Obj = JSON.parse(JSON.stringify(base ?? {}));   // not structuredClone: missing in older Android WebViews
  for (const [k, v] of Object.entries((over ?? {}) as Obj)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;   // never from stored/imported JSON
    out[k] = isObj(v) && isObj(out[k]) ? mergeSettings(out[k], v as Obj) : v;
  }
  return out as T;
}
