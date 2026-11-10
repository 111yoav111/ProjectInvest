// "This phone" settings: data source, AI sharing, report sync, lock, backup.
// Stored on this device only.
import { useEffect, useState } from "react";
import { Clipboard } from "@capacitor/clipboard";
import { ServerBackend } from "../api";
import { getDevice, initBackend, isNative, localBackend, patchDevice, secrets, type Device } from "../device";
import { latestPhoneRelease, listRemoteReports } from "../local/advisor";
import { Browser } from "@capacitor/browser";
import { probe, userAgentInUse } from "../local/http";
import { setHideAmounts } from "../format";
import { lockAvailable, unlock } from "../lock";

export function PhoneSettings({ onSourceChanged }: { onSourceChanged: () => void }) {
  const [d, setD] = useState<Device | null>(null);
  const [srvToken, setSrvToken] = useState("");
  const [ghToken, setGhToken] = useState("");
  const [updateUrl, setUpdateUrl] = useState<string | null>(null);
  const [msg, setMsg] = useState<Record<string, string>>({});
  const note = (k: string, v: string) => setMsg((m) => ({ ...m, [k]: v }));

  useEffect(() => {
    (async () => {
      setD(await getDevice());
      setSrvToken((await secrets.serverToken()) || "");
      setGhToken((await secrets.githubToken()) || "");
    })();
  }, []);
  if (!d) return null;
  const set = async (p: Partial<Device>) => setD(await patchDevice(p));

  async function saveSource(mode: Device["mode"]) {
    if (mode === "server") {
      const url = d!.server_url.trim().replace(/\/+$/, "");
      if (!/^https?:\/\/[^/]+$/.test(url)) return note("src", "Enter your PC's address, e.g. http://100.101.102.103:8765");
      try {
        await new ServerBackend(url, srvToken.trim()).settings();
      } catch (e) {
        return note("src", `Can't reach the PC server: ${(e as Error).message}`);
      }
    }
    await secrets.setServerToken(srvToken.trim());
    await set({ mode, server_url: d!.server_url.trim().replace(/\/+$/, "") });
    await initBackend();
    onSourceChanged();
    note("src", mode === "server" ? "Connected to your PC." : "Using this phone's data.");
  }

  async function testGithub() {
    await secrets.setGithubToken(ghToken.trim());
    try {
      const n = (await listRemoteReports({ repo: d!.github_repo.trim(), branch: d!.github_branch.trim() || "phone-reports", token: ghToken.trim() })).length;
      await set({ github_repo: d!.github_repo.trim(), reports_via: "github" });
      note("gh", `Works. ${n} report${n === 1 ? "" : "s"} on the branch so far.`);
    } catch (e) { note("gh", (e as Error).message); }
  }

  async function toggleLock(on: boolean) {
    if (on) {
      const a = await lockAvailable();
      if (!a.ok) return note("lock", a.reason);
      if (!(await unlock())) return note("lock", "Not enabled: unlock was cancelled.");
    }
    await set({ lock: on });
    note("lock", on ? "The app will ask for your fingerprint or PIN when opened." : "");
  }

  async function backup() {
    const text = JSON.stringify(await localBackend.exportData());
    if (isNative()) await Clipboard.write({ string: text }); else await navigator.clipboard.writeText(text);
    note("bk", "Backup copied. Paste it somewhere private (e.g. a note only you can see).");
  }
  async function restore() {
    try {
      const text = isNative() ? (await Clipboard.read()).value : await navigator.clipboard.readText();
      if (!confirm("Replace this phone's portfolio with the backup from the clipboard?")) return;
      await localBackend.importData(JSON.parse(text));
      onSourceChanged();
      note("bk", "Restored.");
    } catch (e) { note("bk", `Restore failed: ${(e as Error).message}`); }
  }

  async function testConnection() {
    note("net", "Testing…");
    const tests: [string, string][] = [
      ["Prices (server 1)", "https://query1.finance.yahoo.com/v8/finance/chart/AAPL?range=1d&interval=5m&includePrePost=true"],
      ["Prices (server 2)", "https://query2.finance.yahoo.com/v8/finance/chart/AAPL?range=1d&interval=5m&includePrePost=true"],
      ["Search", "https://query2.finance.yahoo.com/v1/finance/search?q=apple&quotesCount=1&newsCount=0"],
    ];
    const lines: string[] = [];
    for (const [name, url] of tests) {
      const r = await probe(url);
      lines.push(`${r.ok ? "✓" : "✗"} ${name}: ${r.status || "no connection"} in ${r.ms} ms${r.ok ? "" : ` · ${r.note}`}`);
    }
    note("net", lines.join("\n"));
  }

  async function checkUpdate() {
    note("upd", "Checking…");
    const repo = d!.github_repo.trim();
    if (!repo) return note("upd", "Set your repository (owner/name) under AI advisor → Automatic via GitHub, or open the Releases page on GitHub.");
    try {
      const r = await latestPhoneRelease(repo, (await secrets.githubToken()) || "");
      if (!r) return note("upd", "No phone releases found yet.");
      const mine = __APP_BUILD_NUM__;
      if (mine && r.build <= mine) return note("upd", `Up to date (build ${mine}).`);
      note("upd", `New version ${r.version} (build ${r.build}) is available.`);
      setUpdateUrl(r.url);
    } catch (e) { note("upd", (e as Error).message); }
  }

  return (
    <>
      <div className="card">
        <h2>This phone · version & updates</h2>
        <p className="sub" style={{ margin: "0 0 10px" }}>Installed: ProjectInvest {__APP_BUILD__}. New versions install over this one (your data stays) as long as they are signed with the app key.</p>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button className="btn" style={{ flex: "none" }} onClick={checkUpdate}>Check for updates</button>
          {updateUrl && <button className="btn primary" style={{ flex: "none" }} onClick={() => Browser.open({ url: updateUrl })}>Download update</button>}
        </div>
        {msg.upd && <p className="small muted" style={{ marginTop: 8 }}>{msg.upd}</p>}
      </div>

      <div className="card">
        <h2>This phone · connection</h2>
        <p className="sub" style={{ margin: "0 0 10px" }}>Data: {d.mode === "phone" ? "on this phone (Yahoo)" : "my PC server"}</p>
        <button className="btn" onClick={testConnection}>Test connection to Yahoo</button>
        {msg.net && <pre className="small" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", marginTop: 10 }}>{msg.net}</pre>}
        {msg.net && msg.net.includes("✗") && <p className="small muted">Identity sent: {userAgentInUse().slice(0, 80)}</p>}
      </div>

      <div className="card">
        <h2>This phone · data source</h2>
        <p className="sub">Phone: your portfolio is stored only on this phone and prices come straight from Yahoo. PC: use your home ProjectInvest server instead.</p>
        <div className="seg" style={{ marginBottom: 12 }}>
          <button className={d.mode === "phone" ? "on" : ""} onClick={() => saveSource("phone")}>On this phone</button>
          <button className={d.mode === "server" ? "on" : ""} onClick={() => set({ mode: "server" })}>My PC server</button>
        </div>
        {d.mode === "server" && (
          <>
            <div className="field"><label>PC address</label>
              <input value={d.server_url} placeholder="http://100.x.y.z:8765 (Tailscale)" onChange={(e) => setD({ ...d, server_url: e.target.value })} /></div>
            <div className="field"><label>Access token</label>
              <input type="password" value={srvToken} onChange={(e) => setSrvToken(e.target.value)} placeholder="from: python -m invest serve --host 0.0.0.0 --token …" /></div>
            <button className="btn primary" onClick={() => saveSource("server")}>Connect</button>
          </>
        )}
        {msg.src && <p className="small muted">{msg.src}</p>}
      </div>

      <div className="card">
        <h2>This phone · AI advisor</h2>
        <div className="field"><label>Default for what the AI sees</label>
          <select value={d.share} onChange={(e) => set({ share: e.target.value as Device["share"] })}>
            <option value="weights">Percentages only (no money amounts)</option>
            <option value="full">Full details (shares, prices, amounts)</option>
          </select><span className="hint">You can still switch it for each question.</span></div>
        <div className="field"><label>How reports come back</label>
          <select value={d.reports_via} onChange={(e) => set({ reports_via: e.target.value as Device["reports_via"] })}>
            <option value="code">Paste a code (no setup)</option>
            <option value="github">Automatic via my private GitHub repo</option>
          </select></div>
        {d.reports_via === "github" && (
          <>
            <div className="row">
              <div className="field"><label>Private repo</label><input value={d.github_repo} placeholder="owner/ProjectInvest" onChange={(e) => setD({ ...d, github_repo: e.target.value })} /></div>
              <div className="field" style={{ flex: "0 0 40%" }}><label>Branch</label><input value={d.github_branch} onChange={(e) => setD({ ...d, github_branch: e.target.value })} /></div>
            </div>
            <div className="field"><label>GitHub token (read-only)</label>
              <input type="password" value={ghToken} onChange={(e) => setGhToken(e.target.value)} placeholder="github_pat_…" />
              <span className="hint">Create a fine-grained token: only this repository, permission “Contents: Read-only”. Stored only on this phone.</span></div>
            <button className="btn" onClick={testGithub}>Save & test</button>
            {msg.gh && <p className="small muted">{msg.gh}</p>}
          </>
        )}
      </div>

      <div className="card">
        <h2>This phone · security</h2>
        <label className="check"><input type="checkbox" checked={d.lock} onChange={(e) => toggleLock(e.target.checked)} /> Lock the app with fingerprint / phone PIN</label>
        {msg.lock && <p className="small muted">{msg.lock}</p>}
        <label className="check"><input type="checkbox" checked={d.hide_amounts} onChange={async (e) => { const on = e.target.checked; await set({ hide_amounts: on }); setHideAmounts(on); onSourceChanged(); }} /> Hide money amounts on screen (show %)</label>
        {d.mode === "phone" && (
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn" onClick={backup}>Copy backup</button>
            <button className="btn" onClick={restore}>Restore from clipboard</button>
          </div>
        )}
        {msg.bk && <p className="small muted">{msg.bk}</p>}
      </div>
    </>
  );
}
