import { useState } from "react";
import { api, type Settings } from "../api";
import { phoneUi } from "../device";

const STYLES = [
  ["long_term", "Long-term hold"], ["buy_the_dip", "Buy the dip"], ["growth", "Growth"],
  ["value", "Value"], ["dividend", "Dividend / income"], ["swing", "Swing trading"],
] as const;
const SECTORS = ["Technology", "Healthcare", "Financial Services", "Energy", "Industrials", "Consumer Cyclical",
  "Consumer Defensive", "Communication Services", "Utilities", "Real Estate", "Basic Materials", "Crypto"];

export function SettingsPage({ settings, onSave }: { settings: Settings; onSave: (p: Record<string, unknown>) => Promise<void> }) {
  const [s, setS] = useState<Settings>(settings);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const P = s.profile;
  const setP = (p: Partial<Settings["profile"]>) => setS({ ...s, profile: { ...P, ...p } });
  const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const pc = !phoneUi();      // profile, scans and advisor options belong to the PC advisor

  async function save() {
    setErr(null);
    try {
      const profile = { ...P, configured: !!(P.risk_tolerance && P.horizon) };
      await onSave({ base_currency: s.base_currency, refresh_seconds: Number(s.refresh_seconds), layout: s.layout,
                     profile, scans: s.scans, agent: s.agent });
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
        <label className="check"><input type="checkbox" checked={s.agent.web_chat} onChange={(e) => setS({ ...s, agent: { ...s.agent, web_chat: e.target.checked } })} /> Enable chat box in the web app (runs Claude Code on this machine)</label>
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
                      onClick={() => { setS({ ...s, layout: { ...s.layout, accent: k } }); document.documentElement.dataset.accent = k; }}>
                <span className="swatch" style={{ background: c }} />{l}</button>
            ))}
          </div></div>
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

/** PC: take the portfolio out as a file. The backup also restores in the phone app
 *  (Settings → Restore from clipboard) and in Import on any ProjectInvest. */
function BackupCard() {
  const [msg, setMsg] = useState("");
  async function build() {
    const [txs, snap, watch] = await Promise.all([api.trades(), api.portfolio(), api.watchlist()]);
    return { txs, snap, watch };
  }
  function download(name: string, text: string, type: string) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  async function backup(copy: boolean) {
    try {
      const { txs, snap, watch } = await build();
      const assets = Object.fromEntries(snap.holdings.map((h) => [h.ticker, { ticker: h.ticker, name: h.name ?? h.ticker, kind: h.kind ?? "stock",
        currency: h.currency, exchange: null, sector: h.sector ?? null, industry: null, country: null }]));
      const data = { v: 1, next_id: Math.max(0, ...txs.map((t) => t.id)) + 1, txs, cash: Object.fromEntries(snap.cash.map((c) => [c.currency, c.amount])),
        assets, watchlist: watch.map((w) => ({ ticker: w.ticker, note: w.note, added_at: w.added_at })), settings: {} };
      const text = JSON.stringify(data);
      if (copy) { await navigator.clipboard.writeText(text); setMsg("Backup copied. In the phone app: Settings → Restore from clipboard."); }
      else { download("projectinvest-backup.json", text, "application/json"); setMsg("Backup saved. Keep it private: it holds your portfolio."); }
    } catch (e) { setMsg((e as Error).message); }
  }
  async function csv() {
    try {
      const { snap } = await build();
      const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const rows = [["Symbol", "Name", "Shares", "Average cost", "Currency", "First bought"],
        ...snap.holdings.map((h) => [h.ticker, h.name ?? "", h.shares, h.avg_cost ?? "", h.currency, h.first_date ?? ""])];
      download("projectinvest-holdings.csv", rows.map((r) => r.map(q).join(",")).join("\n"), "text/csv");
      setMsg("CSV saved.");
    } catch (e) { setMsg((e as Error).message); }
  }
  return (
    <div className="card">
      <h2>Backup & move</h2>
      <p className="sub">Your portfolio as a file. Bring it back with Portfolio → Import, on this PC or the phone app.</p>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <button className="btn" style={{ flex: "none" }} onClick={() => backup(false)}>Download backup</button>
        <button className="btn" style={{ flex: "none" }} onClick={() => backup(true)}>Copy backup for the phone</button>
        <button className="btn" style={{ flex: "none" }} onClick={csv}>Download holdings (CSV)</button>
      </div>
      {msg && <p className="small muted" style={{ marginTop: 8 }}>{msg}</p>}
    </div>
  );
}
