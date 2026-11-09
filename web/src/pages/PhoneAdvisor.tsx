// Advisor on the phone: the AI runs in Claude Code (Claude app, cloud session on
// your repo). This screen prepares the question, shows exactly what will be shared,
// and brings the finished reports back (GitHub sync or a pasted code).
import { useEffect, useState } from "react";
import { AppLauncher } from "@capacitor/app-launcher";
import { Browser } from "@capacitor/browser";
import { Clipboard } from "@capacitor/clipboard";
import { api, type Report, type ReportMeta, type Settings } from "../api";
import { Modal } from "../components/Modals";
import { ReportView } from "../components/ReportView";
import { getDevice, isNative, localBackend, patchDevice, secrets, type Device } from "../device";
import { buildPrompt, decodeReport, fetchRemoteReport, listRemoteReports, type Share } from "../local/advisor";

const QUICK = [
  "Analyze my portfolio: what needs my attention?",
  "What should I buy now for the long term?",
  "Find quality stocks that dipped recently",
  "Full scan: NVDA",
];

async function copy(text: string) {
  if (isNative()) await Clipboard.write({ string: text });
  else await navigator.clipboard.writeText(text);
}

async function openClaude() {
  if (isNative()) {
    try {
      const r = await AppLauncher.openUrl({ url: "com.anthropic.claude" });
      if (r.completed) return;
    } catch { /* not installed: fall back to the web */ }
    await Browser.open({ url: "https://claude.ai/code" });
  } else {
    window.open("https://claude.ai/code", "_blank", "noopener");
  }
}

export function PhoneAdvisor({ settings, initialQuestion = "" }: { settings: Settings; initialQuestion?: string }) {
  const [dev, setDev] = useState<Device | null>(null);
  const [q, setQ] = useState(initialQuestion);
  const [share, setShare] = useState<Share>("weights");
  const [preview, setPreview] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [list, setList] = useState<ReportMeta[]>([]);
  const [sel, setSel] = useState<Report | null>(null);
  const [importing, setImporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadList = () => api.reports().then(setList).catch((e) => setErr(e.message));
  useEffect(() => { getDevice().then((d) => { setDev(d); setShare(d.share); }); loadList(); }, []);

  async function makePrompt(question: string) {
    const [snap, wl] = await Promise.all([api.portfolio(), api.watchlist()]);
    return buildPrompt({ question, snap, settings, watchlist: wl.map((w) => w.ticker), share,
                         reportsVia: dev?.reports_via === "github" && dev.github_repo ? "github" : "code" });
  }

  async function ask(question: string) {
    if (!question.trim()) return;
    setErr(null); setBusy(true);
    try {
      const p = await makePrompt(question);
      setPreview(p);
      await copy(p);
      setSent(true);
      await openClaude();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  async function sync() {
    if (!dev) return;
    setErr(null); setMsg(null); setBusy(true);
    try {
      const token = (await secrets.githubToken()) || "";
      const cfg = { repo: dev.github_repo, branch: dev.github_branch, token };
      const entries = await listRemoteReports(cfg);
      const fresh = entries.filter((e) => !dev.synced.includes(e.sha));
      let added = 0;
      for (const e of fresh) {
        const p = await fetchRemoteReport(cfg, e);
        if ((await localBackend.addReport(p, e.sha)) != null) added++;
      }
      setDev(await patchDevice({ synced: [...dev.synced, ...fresh.map((e) => e.sha)].slice(-500) }));
      setMsg(added ? `${added} new report${added > 1 ? "s" : ""}.` : "No new reports.");
      await loadList();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  async function open(id: number) { setSel(await api.report(id)); }

  if (sel) {
    return (
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
          <button className="btn sm" onClick={() => setSel(null)}>← Back</button>
          <button className="btn sm ghost danger" onClick={async () => { await api.deleteReport(sel.id); setSel(null); loadList(); }}>Delete</button>
        </div>
        <ReportView report={sel} />
      </div>
    );
  }

  const github = dev?.reports_via === "github" && !!dev.github_repo;
  return (
    <div className="stack">
      <div className="card">
        <h2>Ask the advisor</h2>
        <p className="sub">Runs in Claude Code from the Claude app, so the scan uses your Claude plan, not this phone.</p>
        {err && <div className="err">{err}</div>}
        <textarea rows={3} value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Should I add to AMD now, or wait?" />
        <div className="chips" style={{ margin: "10px 0" }}>
          {QUICK.map((x) => <button key={x} className="chip" onClick={() => setQ(x)}>{x}</button>)}
        </div>
        <div className="row" style={{ alignItems: "center", flexWrap: "wrap" }}>
          <div className="seg" style={{ flex: "none" }}>
            <button className={share === "weights" ? "on" : ""} onClick={() => setShare("weights")}>Share % only</button>
            <button className={share === "full" ? "on" : ""} onClick={() => setShare("full")}>Share amounts</button>
          </div>
          <button className="btn primary" style={{ flex: "none" }} disabled={!q.trim() || busy} onClick={() => ask(q)}>
            {busy ? "Preparing…" : "Copy & open Claude"}
          </button>
        </div>
        {sent && (
          <div className="note" style={{ marginTop: 12 }}>
            Copied. In Claude: <b>Code</b> → pick your <b>ProjectInvest</b> repo → paste → send.
            {github ? " When it's done, tap Sync below." : " When it's done, copy the PIR1: code it gives you and tap Import code."}
          </div>
        )}
        {preview && (
          <details style={{ marginTop: 10 }}>
            <summary className="muted small">Exactly what was shared ({preview.length} characters)</summary>
            <pre className="small" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{preview}</pre>
          </details>
        )}
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Reports</h2>
          <div className="row" style={{ flex: "none", gap: 6 }}>
            {github && <button className="btn sm" disabled={busy} onClick={sync}>↻ Sync</button>}
            <button className="btn sm" onClick={() => setImporting(true)}>Import code</button>
          </div>
        </div>
        {msg && <p className="muted small">{msg}</p>}
        {list.length === 0 ? <p className="muted small">No reports yet.</p> : (
          <div className="report-list">
            {list.map((r) => (
              <button key={r.id} className="report-item" onClick={() => open(r.id)}>
                <div className="ttl">{r.title}</div>
                <div className="meta">{r.created_at.slice(0, 10)} · {r.kind}{r.tickers.length ? ` · ${r.tickers.slice(0, 4).join(", ")}` : ""}</div>
              </button>
            ))}
          </div>
        )}
      </div>
      {importing && <ImportCode onClose={() => setImporting(false)} onDone={(id) => { setImporting(false); loadList(); open(id); }} />}
    </div>
  );
}

function ImportCode({ onClose, onDone }: { onClose: () => void; onDone: (id: number) => void }) {
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  async function paste() {
    try { setCode(isNative() ? (await Clipboard.read()).value : await navigator.clipboard.readText()); }
    catch { setErr("Couldn't read the clipboard; long-press the box and paste."); }
  }
  async function go() {
    setErr(null);
    try {
      const p = await decodeReport(code);
      const id = await localBackend.addReport(p);
      if (id != null) onDone(id);
    } catch (e) { setErr((e as Error).message); }
  }
  return (
    <Modal title="Import report code" onClose={onClose}>
      {err && <div className="err">{err}</div>}
      <textarea rows={5} value={code} onChange={(e) => setCode(e.target.value)} placeholder="PIR1:…" />
      <div className="modal-foot">
        <button className="btn" onClick={paste}>Paste</button>
        <button className="btn primary" disabled={!code.includes("PIR1:")} onClick={go}>Import</button>
      </div>
    </Modal>
  );
}
