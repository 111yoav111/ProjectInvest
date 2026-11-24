import { AiConnect } from "../components/AiConnect";
import { useState } from "react";
import type { Settings } from "../api";
import { AppearanceStudio } from "../components/AppearanceStudio";
import { ExportModal } from "../components/ExportModal";
import { phoneUi } from "../device";

const STYLES = [
  ["long_term", "Long-term hold"], ["buy_the_dip", "Buy the dip"], ["growth", "Growth"],
  ["value", "Value"], ["dividend", "Dividend / income"], ["swing", "Swing trading"],
] as const;
const SECTORS = ["Technology", "Healthcare", "Financial Services", "Energy", "Industrials", "Consumer Cyclical",
  "Consumer Defensive", "Communication Services", "Utilities", "Real Estate", "Basic Materials", "Crypto"];

export function SettingsPage({ settings, onSave }: { settings: Settings; onSave: (p: Record<string, unknown>) => Promise<void> }) {
  const [s, setS] = useState<Settings>(settings);
  const [look, setLook] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const P = s.profile;
  const setP = (p: Partial<Settings["profile"]>) => setS({ ...s, profile: { ...P, ...p } });
  const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const src = s.sources ?? { senate_terms_accepted: false, sec_contact_name: "", sec_contact_email: "" };
  const setSrc = (p: Partial<NonNullable<Settings["sources"]>>) => setS({ ...s, sources: { ...src, ...p } });
  const pc = !phoneUi();      // profile, scans and advisor options belong to the PC advisor

  async function save() {
    setErr(null);
    try {
      const profile = { ...P, configured: !!(P.risk_tolerance && P.horizon) };
      await onSave({ base_currency: s.base_currency, refresh_seconds: Number(s.refresh_seconds), layout: s.layout,
                     profile, scans: s.scans, agent: s.agent, ...(pc ? { sources: src } : {}) });
      setMsg("Saved.");
      setTimeout(() => setMsg(null), 2000);
    } catch (e) { setErr((e as Error).message); }
  }

  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      {err && <div className="err">{err}</div>}

      {pc && <>
      <div className="card">
        <h2>Investor profile</h2>
        <p className="sub">You decide this — the advisor never fills it in for you. It uses it to filter and frame results, not to decide for you.</p>
        {!settings.profile.configured && <div className="note" style={{ marginBottom: 14 }}>Not set yet. Until you set risk and horizon, the advisor gives neutral, profile-free answers.</div>}
        <div className="row">
          <div className="field"><label>Risk tolerance</label>
            <select value={P.risk_tolerance ?? ""} onChange={(e) => setP({ risk_tolerance: e.target.value || null })}>
              <option value="">— choose —</option><option value="low">Low: protect capital</option>
              <option value="medium">Medium: balanced</option><option value="high">High: accept big swings</option>
            </select></div>
          <div className="field"><label>Time horizon</label>
            <select value={P.horizon ?? ""} onChange={(e) => setP({ horizon: e.target.value || null })}>
              <option value="">— choose —</option><option value="short">Short (&lt; 1 year)</option>
              <option value="medium">Medium (1–5 years)</option><option value="long">Long (5+ years)</option>
            </select></div>
        </div>
        <div className="field"><label>Style (any)</label>
          <div className="chips">{STYLES.map(([k, l]) => (
            <button key={k} type="button" className={`chip ${P.styles.includes(k) ? "on" : ""}`} onClick={() => setP({ styles: toggle(P.styles, k) })}>{l}</button>
          ))}</div></div>
        <div className="field"><label>Sectors to avoid</label>
          <div className="chips">{SECTORS.map((x) => (
            <button key={x} type="button" className={`chip ${P.avoid_sectors.includes(x) ? "on" : ""}`} onClick={() => setP({ avoid_sectors: toggle(P.avoid_sectors, x) })}>{x}</button>
          ))}</div></div>
        <div className="row">
          <div className="field"><label>Max single position (% of portfolio, optional)</label>
            <input inputMode="decimal" value={P.max_position_pct ?? ""} onChange={(e) => setP({ max_position_pct: e.target.value === "" ? null : Number(e.target.value) })} /></div>
          <div className="field" />
        </div>
        <div className="field"><label>Notes for the advisor</label>
          <textarea rows={3} value={P.notes} onChange={(e) => setP({ notes: e.target.value })} placeholder="e.g. I already have a pension heavy in US index funds" /></div>
      </div>

      <div className="card">
        <h2>Scans & alerts</h2>
        <p className="sub">Off by default. The advisor only runs when you ask, unless you turn these on.</p>
        <label className="check"><input type="checkbox" checked={s.scans.daily_report.enabled}
          onChange={(e) => setS({ ...s, scans: { ...s.scans, daily_report: { ...s.scans.daily_report, enabled: e.target.checked } } })} /> Daily report</label>
        <div className="row">
          <div className="field"><label>Time</label><input type="time" value={s.scans.daily_report.time}
            onChange={(e) => setS({ ...s, scans: { ...s.scans, daily_report: { ...s.scans.daily_report, time: e.target.value } } })} /></div>
          <div className="field"><label>Scope</label>
            <select value={s.scans.daily_report.scope} onChange={(e) => setS({ ...s, scans: { ...s.scans, daily_report: { ...s.scans.daily_report, scope: e.target.value } } })}>
              <option value="holdings">My holdings</option><option value="holdings+watchlist">Holdings + watchlist</option><option value="market">Market-wide ideas</option>
            </select></div>
        </div>
        <label className="check"><input type="checkbox" checked={s.scans.alerts.enabled}
          onChange={(e) => setS({ ...s, scans: { ...s.scans, alerts: { ...s.scans.alerts, enabled: e.target.checked } } })} /> Alerts on holdings</label>
        <div className="row">
          <div className="field"><label>Alert when a holding moves more than (%)</label><input inputMode="decimal" value={s.scans.alerts.move_pct}
            onChange={(e) => setS({ ...s, scans: { ...s.scans, alerts: { ...s.scans.alerts, move_pct: Number(e.target.value) } } })} /></div>
          <div className="field"><label>Default scan universe</label>
            <select value={s.scans.default_universe} onChange={(e) => setS({ ...s, scans: { ...s.scans, default_universe: e.target.value } })}>
              <option value="sp500">S&amp;P 500</option><option value="nasdaq100">Nasdaq-100</option><option value="us_all">All US stocks</option><option value="watchlist">Watchlist + holdings</option>
            </select></div>
        </div>
      </div>

      <div className="card">
        <h2>Advisor</h2>
        <div className="field"><label>Portfolio edits by the AI</label>
          <select value={s.agent.allow_portfolio_edits} onChange={(e) => setS({ ...s, agent: { ...s.agent, allow_portfolio_edits: e.target.value as "never" | "on_request" } })}>
            <option value="on_request">Only when I explicitly ask (“add 10 NVDA”)</option><option value="never">Never — read-only</option>
          </select></div>
        <label className="check"><input type="checkbox" checked={s.agent.web_chat} onChange={(e) => setS({ ...s, agent: { ...s.agent, web_chat: e.target.checked } })} /> Enable chat box in the web app (runs the AI below on this machine)</label>
        {!phoneUi() && <div style={{ marginTop: 12 }}><div className="small muted" style={{ marginBottom: 6 }}>The advisor's AI</div><AiConnect /></div>}
      </div>

      <div className="card">
        <h2>Data sources (Insiders tab)</h2>
        <p className="muted">Saved only in this app's local settings, never sent anywhere except to the SEC as the request's contact.</p>
        <div className="row">
          <div className="field"><label>SEC contact name</label>
            <input value={src.sec_contact_name} placeholder="e.g. ProjectInvest" onChange={(e) => setSrc({ sec_contact_name: e.target.value })} /></div>
          <div className="field"><label>SEC contact email</label>
            <input type="email" value={src.sec_contact_email} placeholder="a mailbox you set up for this" onChange={(e) => setSrc({ sec_contact_email: e.target.value })} /></div>
        </div>
        <p className="muted">The SEC asks automated tools to name a contact. With one set, company insiders come from the official Form 4 filings (complete, with 10b5-1 plan flags); without it, from Yahoo's shorter list.</p>
        <label className="check"><input type="checkbox" checked={src.senate_terms_accepted} onChange={(e) => setSrc({ senate_terms_accepted: e.target.checked })} /> I accept the Senate disclosure site's terms: I won't use Senate reports for any unlawful or commercial purpose, credit rating, or soliciting money (personal use only).</label>
      </div>

      </>}

      <div className="card">
        <h2>Display</h2>
        <div className="row">
          <div className="field"><label>Base currency</label>
            <select value={s.base_currency} onChange={(e) => setS({ ...s, base_currency: e.target.value })}>
              {["USD", "ILS", "EUR", "GBP", "CAD", "JPY", "CHF", "AUD"].map((c) => <option key={c}>{c}</option>)}
            </select></div>
          <div className="field"><label>Price refresh (seconds, min 15)</label>
            <input inputMode="numeric" value={s.refresh_seconds} onChange={(e) => setS({ ...s, refresh_seconds: Number(e.target.value) })} /></div>
        </div>
        <div className="field"><label>Accent color</label>
          <div className="chips">
            {([["blue", "Blue", "#3987e5"], ["emerald", "Emerald", "#1fae7a"], ["violet", "Violet", "#8f7cf0"]] as const).map(([k, l, c]) => (
              <button key={k} type="button" className={`chip ${(s.layout.accent ?? "blue") === k ? "on" : ""}`}
                      onClick={() => { setS({ ...s, layout: { ...s.layout, accent: k } }); document.documentElement.dataset.accent = k; onSave({ layout: { accent: k } }).catch(() => undefined); }}>
                <span className="swatch" style={{ background: c }} />{l}</button>
            ))}
          </div></div>
        <div className="field"><label>Appearance</label>
          <button type="button" className="btn" style={{ alignSelf: "flex-start" }} onClick={() => setLook(true)}>Customize the look…</button></div>
        {look && <AppearanceStudio onClose={() => setLook(false)} />}
        <label className="check"><input type="checkbox" checked={s.layout.show_sector_chart} onChange={(e) => setS({ ...s, layout: { ...s.layout, show_sector_chart: e.target.checked } })} /> Second allocation chart</label>
        <label className="check"><input type="checkbox" checked={s.layout.show_history} onChange={(e) => setS({ ...s, layout: { ...s.layout, show_history: e.target.checked } })} /> Value over time</label>
        <label className="check"><input type="checkbox" checked={s.layout.show_table} onChange={(e) => setS({ ...s, layout: { ...s.layout, show_table: e.target.checked } })} /> Holdings table</label>
      </div>

      {!phoneUi() && <BackupCard />}

      <div className="row" style={{ alignItems: "center" }}>
        <button className="btn primary" style={{ flex: "none" }} onClick={save}>Save settings</button>
        <span className="muted">{msg}</span>
      </div>
    </div>
  );
}

/** Backup & move: the same Export as on the Portfolio page. */
function BackupCard() {
  const [open, setOpen] = useState(false);
  return (
    <div className="card">
      <h2>Backup & move</h2>
      <p className="sub">Export gives a transfer code (paste it into Portfolio → Import on the phone or another PC), a backup file and a CSV of your holdings.</p>
      <button className="btn" onClick={() => setOpen(true)}>Export portfolio…</button>
      {open && <ExportModal onClose={() => setOpen(false)} />}
    </div>
  );
}
