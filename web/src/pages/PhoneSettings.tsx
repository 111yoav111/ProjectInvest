// "This phone" settings: updates, data source, lock, backup.
// Stored on this device only.
import { AppearanceStudio } from "../components/AppearanceStudio";
import { Info } from "../components/Info";
import { lazy, Suspense, useEffect, useId, useState } from "react";
import { Clipboard } from "@capacitor/clipboard";
import { ServerBackend } from "../api";
import { getDevice, initBackend, isNative, localBackend, patchDevice, secrets, type Device } from "../device";
import { installRelease, newerRelease, type Release } from "../local/updates";
import { NotificationsCard } from "../notify/NotificationsCard";
import { probe, userAgentInUse } from "../local/http";
import { setHideAmounts } from "../format";
import { decodeTransfer, encodeTransfer } from "../transfer";
import { guardRecents, lockAvailable, unlock } from "../lock";
import { checkServerAddress } from "../phoneNet";
import { pcAddress, sendToPc } from "../qrSend";
import { readExtras, writeExtras } from "../local/extras";
import type { Data } from "../local/backend";
import { store } from "../local/storage";
import { privacyChanged } from "../widget/client";

const BEFORE = "pi.before_restore", UNDO_MS = 7 * 86400000;
const QrScan = lazy(() => import("../components/QrScan").then((m) => ({ default: m.QrScan })));


/** `onSourceChanged(done?)`: reload the data; `done` is shown after it (this page is drawn anew while it reloads).
 *  `onRedraw`: draw the screens again with the same data (e.g. money amounts hidden or shown). */
export function PhoneSettings({ onSourceChanged, onRedraw }: { onSourceChanged: (done?: string) => void; onRedraw?: () => void }) {
  const id = useId();
  const [look, setLook] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [d, setD] = useState<Device | null>(null);
  const [srvToken, setSrvToken] = useState("");
  const [ghToken, setGhToken] = useState("");
  const [update, setUpdate] = useState<Release | null>(null);
  const [updating, setUpdating] = useState(false);
  const [undo, setUndo] = useState(false);
  const [picking, setPicking] = useState(false);       // "My PC server" tapped: its fields show, nothing is saved until Connect
  const [msg, setMsg] = useState<Record<string, string>>({});
  const note = (k: string, v: string) => setMsg((m) => ({ ...m, [k]: v }));

  useEffect(() => {
    (async () => {
      setD(await getDevice());
      const b = await store.getJson<{ at: number } | null>(BEFORE, null);
      if (b && Date.now() - b.at < UNDO_MS) setUndo(true); else if (b) await store.remove(BEFORE);
      setSrvToken((await secrets.serverToken()) || "");
      setGhToken((await secrets.githubToken()) || "");
    })();
  }, []);
  if (!d) return null;
  const set = async (p: Partial<Device>) => setD(await patchDevice(p));

  async function saveSource(mode: Device["mode"]) {
    const addr = checkServerAddress(d!.server_url);
    if (mode === "server") {
      const url = addr.url;
      if (addr.error) return note("src", addr.error);      // before the token is sent anywhere
      try {
        await new ServerBackend(url, srvToken.trim()).settings();
      } catch (e) {
        return note("src", `Can't reach the PC server: ${(e as Error).message}`);
      }
    }
    await secrets.setServerToken(srvToken.trim());
    setPicking(false);
    await set({ mode, server_url: d!.server_url.trim().replace(/\/+$/, "") });
    await initBackend();
    onSourceChanged();
    note("src", mode !== "server" ? "Using this phone's data."
      : addr.warn ? `Connected, but: ${addr.warn}`
      : "Connected to your PC.");
  }

  async function toggleLock(on: boolean) {
    if (on) {
      const a = await lockAvailable();
      if (!a.ok) return note("lock", a.reason);
      if (!(await unlock())) return note("lock", "Not enabled: unlock was cancelled.");
    }
    await set({ lock: on });
    await guardRecents(on);
    privacyChanged();                          // the home-screen widget hides (or shows) its amounts with it
    note("lock", on ? "The app will ask for your fingerprint or PIN when opened." : "");
  }

  async function backup() {
    const full = { ...(await (await localBackend()).exportData()), extras: await readExtras() };
    const text = await encodeTransfer(full);
    if (isNative()) await Clipboard.write({ string: text }); else await navigator.clipboard.writeText(text);
    note("bk", "Backup copied as a transfer code: the portfolio plus theses, planets, alert choices, price alerts and the weekly recap. Keep it somewhere private; it also imports on the PC (Portfolio → Import, portfolio only).");
  }
  /** What a restore or a scan replaces is kept for a week (in the app's own storage), for "Undo". */
  async function keepBefore() {
    try {
      const data = { ...(await (await localBackend()).exportData()), extras: await readExtras() };
      await store.setJson(BEFORE, { at: Date.now(), data });
    } catch { await store.remove(BEFORE); /* this phone's data could not be read: nothing to go back to */ }
  }
  async function undoRestore() {
    const b = await store.getJson<{ at: number; data: Data & { extras?: unknown } } | null>(BEFORE, null);
    if (!b) return;
    if (!confirm("Put back the portfolio this phone had before? What you added since is replaced.")) return;
    try {
      await (await localBackend()).importData(b.data);
      await writeExtras(b.data.extras);
      await store.remove(BEFORE);
      onSourceChanged("This phone's earlier portfolio is back.");
    } catch (e) { note("bk", `Undo failed: ${(e as Error).message}`); }
  }
  async function restore() {
    try {
      const text = isNative() ? (await Clipboard.read()).value : await navigator.clipboard.readText();
      // Read the backup first: a clipboard without one gets a plain message, not a question and then a JSON error.
      let d: { txs?: { ticker?: string }[]; extras?: unknown } | null = null;
      try { d = JSON.parse((await decodeTransfer(text ?? "")) ?? text ?? ""); } catch { d = null; }
      if (!d || typeof d !== "object" || !Array.isArray(d.txs)) return note("bk", "The clipboard has no ProjectInvest backup: copy one first (Copy backup, or Export on the PC).");
      const names = [...new Set(d.txs.map((t) => t.ticker).filter(Boolean))];
      const list = names.slice(0, 8).join(", ") + (names.length > 8 ? ` and ${names.length - 8} more` : "");
      if (!confirm(`Replace this phone's portfolio${d.extras ? " and its other saved choices (theses, planets, alerts, price alerts, weekly recap)" : ""} with the backup `
        + `(${d.txs.length} ${d.txs.length === 1 ? "trade" : "trades"}${list ? `: ${list}` : ""})?\n\n`
        + "You can undo it afterwards.")) return note("bk", "Nothing changed.");
      await keepBefore();
      await (await localBackend()).importData(d as Data);
      const more = await writeExtras(d?.extras);
      onSourceChanged(more.length ? `Restored: the portfolio and ${more.join(", ")}.${more.includes("alert choices") ? " Turn alerts on again in Notifications." : ""}` : "Restored.");
    } catch (e) { note("bk", `Restore failed: ${(e as Error).message}`); }
  }

  async function fromPc(code: string) {
    setScanning(false);
    if (code.startsWith("PIR1:")) return toPc(code);
    try {
      const json = await decodeTransfer(code);
      if (!json) throw new Error("This is not a ProjectInvest transfer code.");
      const d = JSON.parse(json) as { txs: { ticker?: string }[] };
      const names = [...new Set(d.txs.map((t) => t.ticker).filter(Boolean))];
      const list = names.slice(0, 8).join(", ") + (names.length > 8 ? ` and ${names.length - 8} more` : "");
      if (!confirm(`Replace this phone's portfolio with the one in the QR code (${d.txs.length} ${d.txs.length === 1 ? "trade" : "trades"}${list ? `: ${list}` : ""})?\n\n`
        + "You can undo it afterwards.")) return note("bk", "Nothing changed.");
      await keepBefore();
      await (await localBackend()).importData(JSON.parse(json));
      onSourceChanged("Done: the portfolio from the QR code is on this phone.");
    } catch (e) { note("bk", `Import failed: ${(e as Error).message}`); }
  }

  /** Phone → PC: the PC's "Import" QR code holds a one-time address on its Wi-Fi; send this phone's portfolio there. */
  async function toPc(text: string) {
    const pc = pcAddress(text);
    if (!pc) return note("bk", "That QR code is not a PC address on your home network: nothing was sent.");
    try {
      const data = await (await localBackend()).exportData();
      const n = data.txs.length;
      if (!confirm(`Send this phone's portfolio (${n} ${n === 1 ? "trade" : "trades"}, encrypted) to the PC at ${pc.host}?\n\n`
        + `Check that the PC's window shows "This PC: ${pc.host}" under the QR code. The PC shows it before importing.`)) return note("bk", "Nothing sent.");
      note("bk", "Sending…");
      await sendToPc(pc, await encodeTransfer(data));
      note("bk", "Sent: check the PC, where Import shows it.");
    } catch (e) { note("bk", `Send failed: ${(e as Error).message}`); }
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
    if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) return note("upd", 'The repository looks like "owner/ProjectInvest".');
    await secrets.setGithubToken(ghToken.trim());
    await set({ github_repo: repo });
    try {
      const r = await newerRelease();
      if (!r) return note("upd", `Up to date (${__APP_BUILD__}).`);
      note("upd", `New version ${r.version} (build ${r.build}) is ready.`);
      setUpdate(r);
    } catch (e) { note("upd", (e as Error).message); }
  }
  async function doUpdate() {
    if (!update || updating) return;
    setUpdating(true);
    try {
      const got = await installRelease(update, (p) => note("upd", p.total > 0 ? `Downloading… ${Math.round((100 * p.done) / p.total)}%` : "Downloading…"));
      note("upd", got === "allow-first" ? "Allow ProjectInvest to install updates (the switch that just opened), then come back and tap Update again."
        : "Android is asking to install it: tap Update there. Your data stays.");
    } catch (e) { note("upd", (e as Error).message); }
    finally { setUpdating(false); }
  }

  const server = d.mode === "server" || picking;
  return (
    <>
      <div className="mine-tiles">
        <a className="mine-tile widget" href="#/widget"><span className="mine-art" aria-hidden><i /><i /><i /></span>Widget</a>
        <a className="mine-tile weekly" href="#/weekly"><span className="mine-art" aria-hidden><b>+2.1%</b></span>Weekly recap</a>
        <button type="button" className="mine-tile look" onClick={() => setLook(true)}><span className="mine-art" aria-hidden><i /><i /><i /></span>Look</button>
      </div>
      {look && <AppearanceStudio onClose={() => setLook(false)} />}
      {isNative() && <NotificationsCard />}
      <div className="card">
        <h2>Privacy & backup</h2>
        <label className="check"><input type="checkbox" checked={d.lock} onChange={(e) => toggleLock(e.target.checked)} /> Lock the app with fingerprint / phone PIN</label>
        {msg.lock && <p className="small muted">{msg.lock}</p>}
        <label className="check"><input type="checkbox" checked={d.hide_amounts} onChange={async (e) => { const on = e.target.checked; await set({ hide_amounts: on }); setHideAmounts(on); privacyChanged(); (onRedraw ?? onSourceChanged)(); }} /> Hide money amounts on screen (show %)</label>
        {d.mode === "phone" && (
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn" onClick={backup}>Copy backup</button>
            <button className="btn" onClick={restore}>Restore from clipboard</button>
            {undo && <button className="btn ghost" onClick={undoRestore}>Undo last restore</button>}
          </div>
        )}
        {d.mode === "phone" && (
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn primary" onClick={() => { note("bk", ""); setScanning(true); }}>Scan from PC</button>
          </div>
        )}
        {d.mode === "phone" && <p className="small muted" style={{ margin: "6px 0 0" }}>On the PC open Settings → Backup & move → Move by QR code, then scan it here. Export brings the PC's portfolio to this phone; Import sends this phone's to the PC (same Wi-Fi).</p>}
        {scanning && <Suspense fallback={null}><QrScan onCode={fromPc} onClose={() => setScanning(false)} /></Suspense>}
        {msg.bk && <p className="small muted">{msg.bk}</p>}
      </div>

      <div className="card">
        <h2>Where your data lives <Info>Phone: your portfolio is stored only on this phone and prices come straight from Yahoo. PC: use your home ProjectInvest server instead.</Info></h2>
        <div className="seg" style={{ marginBottom: 12 }} role="group" aria-label="Where your data lives">
          <button className={!server ? "on" : ""} aria-pressed={!server} onClick={() => { setPicking(false); if (d.mode !== "phone") saveSource("phone"); }}>On this phone</button>
          <button className={server ? "on" : ""} aria-pressed={server} onClick={() => setPicking(true)}>My PC server</button>
        </div>
        {server && (
          <>
            {d.mode !== "server" && <p className="small muted" style={{ margin: "0 0 8px" }}>Nothing changes until the PC answers Connect: until then this phone's own data is used.</p>}
            <div className="field"><label htmlFor={`${id}-url`}>PC address</label>
              <input id={`${id}-url`} type="url" inputMode="url" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="next"
                value={d.server_url} placeholder="http://100.x.y.z:8765 (Tailscale)" onChange={(e) => setD({ ...d, server_url: e.target.value })} /></div>
            <div className="field"><label htmlFor={`${id}-srv`}>Access token</label>
              <input id={`${id}-srv`} type="password" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go"
                value={srvToken} onChange={(e) => setSrvToken(e.target.value)} placeholder="from: python -m invest serve --host 0.0.0.0 --token …" /></div>
            <button className="btn primary" onClick={() => saveSource("server")}>Connect</button>
          </>
        )}
        {msg.src && <p className="small muted">{msg.src}</p>}
      </div>

      <div className="card">
        <h2>Connection</h2>
        <p className="sub" style={{ margin: "0 0 10px" }}>Data: {d.mode === "phone" ? "on this phone (Yahoo)" : "my PC server"}</p>
        <button className="btn" onClick={testConnection}>Test connection to Yahoo</button>
        {msg.net && <pre className="small" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", marginTop: 10 }}>{msg.net}</pre>}
        {msg.net && msg.net.includes("✗") && <p className="small muted">Identity sent: {userAgentInUse().slice(0, 80)}</p>}
      </div>

      <div className="card">
        <h2>App version & updates <Info>New versions install over this one (your data stays) as long as they are signed with the app key. The app looks for a new
          version by itself when it opens and offers it at the top: one tap downloads it and Android asks to install it.</Info></h2>
        <p className="sub" style={{ margin: "0 0 10px" }}>{__APP_BUILD__}</p>
        <div className="row">
          {!__APP_REPO__ && <div className="field"><label htmlFor={`${id}-repo`}>Your repository</label><input id={`${id}-repo`} value={d.github_repo} placeholder="owner/ProjectInvest"
                 autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="next"
                 onChange={(e) => setD({ ...d, github_repo: e.target.value })} /></div>}
          <div className="field"><label htmlFor={`${id}-gh`}>GitHub token (read-only)</label>
            <input id={`${id}-gh`} type="password" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="done"
              value={ghToken} onChange={(e) => setGhToken(e.target.value)} placeholder="github_pat_…" /></div>
        </div>
        <div className="info-line"><Info>Only while the repository is private: a fine-grained token, only this repository, “Contents: Read-only”. Stored only on this phone. A public repository needs none.</Info></div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button className="btn" style={{ flex: "none" }} onClick={checkUpdate}>Check for updates</button>
          {update && <button className="btn primary" style={{ flex: "none" }} onClick={doUpdate} disabled={updating}>{updating ? "Downloading…" : `Update to ${update.version}`}</button>}
        </div>
        {msg.upd && <p className="small muted" style={{ marginTop: 8 }}>{msg.upd}</p>}
      </div>
    </>
  );
}
