import { AiConnect } from "../components/AiConnect";
import { lazy, Suspense, useCallback, useId, useState } from "react";
import { api, type Settings, type Snapshot } from "../api";
import { AppearanceStudio } from "../components/AppearanceStudio";
import { ExportModal } from "../components/ExportModal";
const TransferQrModal = lazy(() => import("../components/TransferQr").then((m) => ({ default: m.TransferQrModal })));
const ImportModal = lazy(() => import("../components/ImportModal").then((m) => ({ default: m.ImportModal })));
import { phoneUi } from "../device";
import { NightPrices } from "../components/NightPrices";
import { settingNumber } from "../settingNumber";

const STYLES = [
  ["long_term", "Long-term hold"], ["buy_the_dip", "Buy the dip"], ["growth", "Growth"],
  ["value", "Value"], ["dividend", "Dividend / income"], ["swing", "Swing trading"],
] as const;
const SECTORS = ["Technology", "Healthcare", "Financial Services", "Energy", "Industrials", "Consumer Cyclical",
  "Consumer Defensive", "Communication Services", "Utilities", "Real Estate", "Basic Materials", "Crypto"];

export function SettingsPage({ settings, onSave }: { settings: Settings; onSave: (p: Record<string, unknown>) => Promise<void> }) {
  const [s, setRaw] = useState<Settings>(settings);
  // The fields below save with "Save settings" (the look saves at once): say when some are not saved yet.
  const [dirty, setDirty] = useState(false);
  const setS = (n: Settings) => { setRaw(n); setDirty(true); };
  // Number boxes keep the text as typed ("2." on the way to 2.5) and are read when saved.
  const [nums, setNums] = useState({ max: String(settings.profile.max_position_pct ?? ""), move: String(settings.scans.alerts.move_pct), refresh: String(settings.refresh_seconds) });
  const setNum = (p: Partial<typeof nums>) => { setNums({ ...nums, ...p }); setDirty(true); };
  const [look, setLook] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const P = s.profile;
  const setP = (p: Partial<Settings["profile"]>) => setS({ ...s, profile: { ...P, ...p } });
  const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const src = s.sources ?? { senate_terms_accepted: false, sec_contact_name: "", sec_contact_email: "" };
  const setSrc = (p: Partial<NonNullable<Settings["sources"]>>) => setS({ ...s, sources: { ...src, ...p } });
  const pc = !phoneUi();      // profile, scans and advisor options belong to the PC advisor
  const f = useId();          // ids that tie each visible label to its control

  async function save() {
    setErr(null); setMsg(null);
    try {
      const profile = { ...P, max_position_pct: settingNumber(nums.max, "Max single position", true), configured: !!(P.risk_tolerance && P.horizon) };
      const scans = { ...s.scans, alerts: { ...s.scans.alerts, move_pct: settingNumber(nums.move, "Alert when a holding moves")! } };
      await onSave({ base_currency: s.base_currency, refresh_seconds: settingNumber(nums.refresh, "Refresh")!, layout: s.layout,
                     profile, scans,
                     // only this form's own fields: the AI, its models and keys save by themselves (AiConnect),
                     // and sending the copy from when the page opened would undo them
                     agent: { allow_portfolio_edits: s.agent.allow_portfolio_edits, web_chat: s.agent.web_chat },
                     ...(pc ? { sources: src } : {}) });
      setDirty(false);
      setMsg("Saved.");
      setTimeout(() => setMsg(null), 2000);
    } catch (e) { setErr((e as Error).message); }
  }

  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      {err && <div className="err" role="alert">{err}</div>}

      {pc && <>
      <div className="card">
        <h2>Investor profile</h2>
        <p className="sub">You decide this; the advisor never fills it in for you. It uses it to filter and frame results, not to decide for you.</p>
        {!settings.profile.configured && <div className="note" style={{ marginBottom: 14 }}>Not set yet. Until you set risk and horizon, the advisor gives neutral, profile-free answers.</div>}
        <div className="row">
          <div className="field"><label htmlFor={`${f}-risk`}>Risk tolerance</label>
            <select id={`${f}-risk`} value={P.risk_tolerance ?? ""} onChange={(e) => setP({ risk_tolerance: e.target.value || null })}>
              <option value="">Choose…</option><option value="low">Low: protect capital</option>
              <option value="medium">Medium: balanced</option><option value="high">High: accept big swings</option>
            </select></div>
          <div className="field"><label htmlFor={`${f}-hor`}>Time horizon</label>
            <select id={`${f}-hor`} value={P.horizon ?? ""} onChange={(e) => setP({ horizon: e.target.value || null })}>
              <option value="">Choose…</option><option value="short">Short (&lt; 1 year)</option>
              <option value="medium">Medium (1–5 years)</option><option value="long">Long (5+ years)</option>
            </select></div>
        </div>
        <div className="field"><label id={`${f}-styles`}>Style (any)</label>
          <div className="chips" role="group" aria-labelledby={`${f}-styles`}>{STYLES.map(([k, l]) => (
            <button key={k} type="button" className={`chip ${P.styles.includes(k) ? "on" : ""}`} aria-pressed={P.styles.includes(k)} onClick={() => setP({ styles: toggle(P.styles, k) })}>{l}</button>
          ))}</div></div>
        <div className="field"><label id={`${f}-avoid`}>Sectors to avoid</label>
          <div className="chips" role="group" aria-labelledby={`${f}-avoid`}>{SECTORS.map((x) => (
            <button key={x} type="button" className={`chip ${P.avoid_sectors.includes(x) ? "on" : ""}`} aria-pressed={P.avoid_sectors.includes(x)} onClick={() => setP({ avoid_sectors: toggle(P.avoid_sectors, x) })}>{x}</button>
          ))}</div></div>
        <div className="row">
          <div className="field"><label htmlFor={`${f}-maxpos`}>Max single position (% of portfolio, optional)</label>
            <input id={`${f}-maxpos`} inputMode="decimal" value={nums.max} onChange={(e) => setNum({ max: e.target.value })} /></div>
          <div className="field" />
        </div>
        <div className="field"><label htmlFor={`${f}-notes`}>Notes for the advisor</label>
          <textarea id={`${f}-notes`} rows={3} value={P.notes} onChange={(e) => setP({ notes: e.target.value })} placeholder="e.g. I already have a pension heavy in US index funds" /></div>
      </div>

      <div className="card">
        <h2>Scans & alerts</h2>
        <p className="sub">Off by default. The advisor only runs when you ask, unless you turn these on.</p>
        <label className="check"><input type="checkbox" checked={s.scans.daily_report.enabled}
          onChange={(e) => setS({ ...s, scans: { ...s.scans, daily_report: { ...s.scans.daily_report, enabled: e.target.checked } } })} /> Daily report</label>
        <div className="row">
          <div className="field"><label htmlFor={`${f}-time`}>Time</label><input id={`${f}-time`} type="time" value={s.scans.daily_report.time}
            onChange={(e) => setS({ ...s, scans: { ...s.scans, daily_report: { ...s.scans.daily_report, time: e.target.value } } })} /></div>
          <div className="field"><label htmlFor={`${f}-scope`}>Scope</label>
            <select id={`${f}-scope`} value={s.scans.daily_report.scope} onChange={(e) => setS({ ...s, scans: { ...s.scans, daily_report: { ...s.scans.daily_report, scope: e.target.value } } })}>
              <option value="holdings">My holdings</option><option value="holdings+watchlist">Holdings + watchlist</option><option value="market">Market-wide ideas</option>
            </select></div>
        </div>
        <label className="check"><input type="checkbox" checked={!!s.scans.preopen?.enabled}
          onChange={(e) => setS({ ...s, scans: { ...s.scans, preopen: { time: "08:45", ...s.scans.preopen, enabled: e.target.checked } } })} /> <span>Pre-open brief <span className="muted">(weekdays, 8:45 New York time: what changed overnight)</span></span></label>
        <label className="check"><input type="checkbox" checked={s.scans.alerts.enabled}
          onChange={(e) => setS({ ...s, scans: { ...s.scans, alerts: { ...s.scans.alerts, enabled: e.target.checked } } })} /> Alerts on holdings</label>
        <div className="row">
          <div className="field"><label htmlFor={`${f}-move`}>Alert when a holding moves more than (%)</label><input id={`${f}-move`} inputMode="decimal" value={nums.move}
            onChange={(e) => setNum({ move: e.target.value })} /></div>
          <div className="field"><label htmlFor={`${f}-univ`}>Default scan universe</label>
            <select id={`${f}-univ`} value={s.scans.default_universe} onChange={(e) => setS({ ...s, scans: { ...s.scans, default_universe: e.target.value } })}>
              <option value="sp500">S&amp;P 500</option><option value="nasdaq100">Nasdaq-100</option><option value="us_all">All US stocks</option><option value="watchlist">Watchlist + holdings</option>
            </select></div>
        </div>
      </div>

      <div className="card">
        <h2>Advisor</h2>
        <div className="field"><label htmlFor={`${f}-edits`}>Portfolio edits by the AI</label>
          <select id={`${f}-edits`} value={s.agent.allow_portfolio_edits} onChange={(e) => setS({ ...s, agent: { ...s.agent, allow_portfolio_edits: e.target.value as "never" | "on_request" } })}>
            <option value="on_request">Only when I explicitly ask (“add 10 NVDA”)</option><option value="never">Never (read-only)</option>
          </select></div>
        <label className="check"><input type="checkbox" checked={s.agent.web_chat} onChange={(e) => setS({ ...s, agent: { ...s.agent, web_chat: e.target.checked } })} /> Enable chat box in the web app (runs the AI below on this machine)</label>
        {!phoneUi() && <div style={{ marginTop: 12 }}><div className="small muted" style={{ marginBottom: 6 }}>The advisor's AI</div><AiConnect /></div>}
      </div>

      <div className="card">
        <h2>Data sources (Insiders tab)</h2>
        <p className="muted">Saved only in this app's local settings, never sent anywhere except to the SEC as the request's contact.</p>
        <div className="row">
          <div className="field"><label htmlFor={`${f}-secname`}>SEC contact name</label>
            <input id={`${f}-secname`} value={src.sec_contact_name} placeholder="e.g. ProjectInvest" autoComplete="organization" onChange={(e) => setSrc({ sec_contact_name: e.target.value })} /></div>
          <div className="field"><label htmlFor={`${f}-secmail`}>SEC contact email</label>
            <input id={`${f}-secmail`} type="email" inputMode="email" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={src.sec_contact_email} placeholder="a mailbox you set up for this" onChange={(e) => setSrc({ sec_contact_email: e.target.value })} /></div>
        </div>
        <p className="muted">The SEC asks automated tools to name a contact. With one set, company insiders come from the official Form 4 filings (complete, with 10b5-1 plan flags); without it, from Yahoo's shorter list.</p>
        <label className="check"><input type="checkbox" checked={src.senate_terms_accepted} onChange={(e) => setSrc({ senate_terms_accepted: e.target.checked })} /> I accept the Senate disclosure site's terms: I won't use Senate reports for any unlawful or commercial purpose, credit rating, or soliciting money (personal use only).</label>
      </div>

      <NightPrices src={src} setSrc={setSrc} save={save} />

      </>}

      <div className="card">
        <h2>Display</h2>
        <div className="row">
          <div className="field"><label htmlFor={`${f}-cur`}>Base currency</label>
            <select id={`${f}-cur`} value={s.base_currency} onChange={(e) => setS({ ...s, base_currency: e.target.value })}>
              {["USD", "ILS", "EUR", "GBP", "CAD", "JPY", "CHF", "AUD"].map((c) => <option key={c}>{c}</option>)}
            </select></div>
          <div className="field"><label htmlFor={`${f}-refresh`}>Refresh (seconds, min 15)</label>
            <input id={`${f}-refresh`} inputMode="numeric" value={nums.refresh} onChange={(e) => setNum({ refresh: e.target.value })} /></div>
        </div>
        {!phoneUi() && <div className="field"><label>Appearance</label>      {/* the phone opens it from its Look tile */}
          <button type="button" className="btn" style={{ alignSelf: "flex-start" }} onClick={() => setLook(true)}>Customize the look…</button></div>}
        {look && <AppearanceStudio onClose={() => setLook(false)} />}
        <label className="check"><input type="checkbox" checked={s.layout.show_sector_chart} onChange={(e) => setS({ ...s, layout: { ...s.layout, show_sector_chart: e.target.checked } })} /> Second allocation chart</label>
        <label className="check"><input type="checkbox" checked={s.layout.show_history} onChange={(e) => setS({ ...s, layout: { ...s.layout, show_history: e.target.checked } })} /> Value over time</label>
        <label className="check"><input type="checkbox" checked={s.layout.show_table} onChange={(e) => setS({ ...s, layout: { ...s.layout, show_table: e.target.checked } })} /> Holdings table</label>
      </div>

      {!phoneUi() && <BackupCard />}

      <div className="row" style={{ alignItems: "center" }}>
        <button type="button" className="btn primary" style={{ flex: "none" }} onClick={save}>Save settings</button>
        <span className={msg ? "muted" : "warn-text small"} role="status">{msg ?? (err ? `Not saved. ${err}` : dirty ? "Unsaved changes" : "")}</span>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        ProjectInvest is free, open-source software under the AGPL-3.0 license.{" "}
        <a href="/third-party-licenses.txt" target={phoneUi() ? undefined : "_blank"} rel="noreferrer">Licenses of the parts it uses</a>.
      </p>
    </div>
  );
}

/** Backup & move: the same Export as on the Portfolio page, and Move by QR code (both ways; the phone scans). */
function BackupCard() {
  const [open, setOpen] = useState(false);
  const [qr, setQr] = useState(false);
  const [got, setGot] = useState<{ code: string; snap: Snapshot } | null>(null);     // the phone sent its portfolio
  const [err, setErr] = useState("");
  const fromPhone = useCallback((code: string) => {
    setQr(false); setErr("");
    api.portfolio().then((snap) => setGot({ code, snap })).catch((e) => setErr((e as Error).message));
  }, []);
  return (
    <div className="card">
      <h2>Backup & move</h2>
      <p className="sub">Export gives a transfer code (paste it into Portfolio → Import on the phone or another PC), a backup file and a CSV of your holdings.
        Or move it by QR code: the PC shows the code, the phone app scans it (either way).</p>
      <div className="row">
        <button className="btn" onClick={() => setOpen(true)}>Export portfolio…</button>
        <button className="btn" onClick={() => setQr(true)}>Move by QR code…</button>
      </div>
      {open && <ExportModal onClose={() => setOpen(false)} onQr={() => { setOpen(false); setQr(true); }} />}
      {err && <div className="err" role="alert">{err}</div>}
      {qr && <Suspense fallback={null}><TransferQrModal onCode={fromPhone} onClose={() => setQr(false)} /></Suspense>}
      {got && <Suspense fallback={null}><ImportModal snap={got.snap} initialText={got.code} onSaved={() => undefined} onClose={() => setGot(null)} /></Suspense>}
    </div>
  );
}
