// The advisor's AI (PC): pick one and connect it with one click. A ChatGPT sign-in opens the browser by itself and an
// Ollama model downloads; Claude Code and Gemini CLI sign in inside their own screen, so they get the one command to
// run; an API key gets its link and a box to paste it. Shown on the Advisor page while nothing is connected, and in
// Settings to switch.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { getBackend, ServerBackend } from "../api";
import { checkChatStatus } from "../chatStore";
import { extLink } from "../safe";

type Mode = "quick" | "chart" | "map" | "full";
type Prov = { id: string; name: string; via: string; ready: boolean; reason?: string; installed?: boolean; web_search: boolean; model?: string; signup?: string;
  models?: string[];                 // Ollama: the models already on this PC
  mode_models?: Record<Mode, string>; mode_defaults?: Record<Mode, string> };
const MODES: [Mode, string][] = [["quick", "Quick ask"], ["chart", "Chart"], ["map", "Map"], ["full", "Full scan"]];
type Conn = { state: "ready" | "running" | "done" | "failed" | "terminal" | "manual" | "key" | "none"; command?: string; link?: string; log?: string; then?: string | null };
const srv = () => getBackend() as ServerBackend;

function Copy({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="ai-cmd">
      <code>{text}</code>
      <button type="button" className="btn sm" onClick={() => navigator.clipboard.writeText(text).then(() => { setOk(true); setTimeout(() => setOk(false), 1200); })}>
        {ok ? "Copied" : "Copy"}</button>
    </div>
  );
}

export function AiConnect({ compact = false }: { compact?: boolean }) {
  const [list, setList] = useState<Prov[] | null>(null);
  const [active, setActive] = useState("claude");
  const [conn, setConn] = useState<Conn | null>(null);
  const [key, setKey] = useState("");
  const [model, setModel] = useState("");
  const timer = useRef<number | undefined>(undefined);
  const modelId = useId();
  const load = useCallback(async () => {
    const r = await srv().req<{ active: string; providers: Prov[] }>("GET", "/api/agents");
    setList(r.providers); setActive(r.active);
    const me = r.providers.find((p) => p.id === r.active);
    setModel(me?.model ?? "");
    return r;
  }, []);
  useEffect(() => { load().catch(() => undefined); return () => window.clearTimeout(timer.current); }, [load]);

  // Asks how the connection is going until it ends. A check that gets no answer (the server busy for a moment) is
  // asked again, not the end of it: one missed answer used to leave "Connecting…" spinning for good.
  const poll = useCallback((pid: string, missed = 0) => {
    timer.current = window.setTimeout(async () => {
      const j = await srv().req<Conn>("GET", `/api/agents/${pid}/connect`).catch(() => null);
      if (!j) {
        if (missed < 40) return poll(pid, missed + 1);
        setConn({ state: "failed", log: "The app's server stopped answering. Restart it (start.py) and connect again." });
        return;
      }
      if (j.state === "none") { setConn(null); await load(); return; }      // the server restarted: show the plain state again
      setConn(j);
      if (j.state === "running") poll(pid);
      else { await load(); checkChatStatus(); }
    }, missed ? 3000 : 1500);
  }, [load]);
  const pickModel = async (m: string) => {
    window.clearTimeout(timer.current);
    await srv().req("PATCH", "/api/settings", { agent: { models: { [active]: m } } });
    setConn(null); setModel(m);
    await load(); checkChatStatus();
  };

  const connect = async (pid: string) => {
    window.clearTimeout(timer.current);
    setConn(null); setKey("");
    const r = await srv().req<Conn>("POST", `/api/agents/${pid}/connect`);
    setActive(pid); setConn(r);
    if (r.state === "running") poll(pid);
    await load(); checkChatStatus();
  };
  const saveKey = async () => {
    if (!key.trim()) return;
    await srv().req("PATCH", "/api/settings", { agent: { keys: { [active]: key.trim() } } });
    setKey(""); setConn({ state: "ready" });
    await load(); checkChatStatus();
  };
  const saveModel = async () => {
    await srv().req("PATCH", "/api/settings", { agent: { models: { [active]: model.trim() } } });
    await load(); checkChatStatus();
  };
  if (!list) return null;
  const cur = list.find((p) => p.id === active);
  const link = conn?.log?.match(/https:\/\/\S+/)?.[0];
  // The last line the command printed (Ollama: "pulling 5a6f…: 42% … 2.1 GB/5.2 GB"), as progress while it runs.
  const progress = conn?.state === "running" ? (conn.log ?? "").split(/[\r\n]+/).map((l) => l.trim()).filter((l) => l && !l.startsWith("$ ")).pop()?.replace(/[▕▏█▉▊▋▌▍▎ ]{4,}/g, " ").slice(0, 110) : undefined;
  const own = cur?.id === "ollama" && !cur.ready ? (cur.models ?? []) : [];

  return (
    <div className={`ai-connect ${compact ? "compact" : ""}`}>
      <div className="ai-grid">
        {list.map((p) => (
          <button key={p.id} type="button" className={`ai-tile ${p.id === active ? "on" : ""}`} onClick={() => connect(p.id)}
                  aria-pressed={p.id === active} title={p.via}>
            <span className={`ai-dot ${p.ready ? "ok" : ""}`} aria-hidden />
            <b>{p.name}</b>
            <span className="muted small">{p.via}</span>
          </button>
        ))}
      </div>
      {cur && (
        <div className="ai-state" aria-live="polite">
          {cur.ready && (!conn || conn.state === "ready" || conn.state === "done") ? (
            <span className="up">{cur.name} is connected{cur.web_search ? "" : " (no web search: data tools and pages it opens)"}.</span>
          ) : cur.reason && !conn ? (
            <span className="down">{cur.name}: {cur.reason}. <button type="button" className="link" onClick={() => connect(cur.id)}>Reconnect</button></span>
          ) : conn?.state === "running" ? (
            <span><span className="spinner" /> {cur.id === "ollama" ? `Downloading ${cur.model || "the model"} (several GB: this can take a while)…` : `Connecting ${cur.name}…`}
              {link && <> <a {...extLink(link)}>Open the sign-in page</a></>}
              {progress && <span className="small muted" style={{ display: "block", marginTop: 4, fontFamily: "ui-monospace, monospace", overflowWrap: "anywhere" }}>{progress}</span>}</span>
          ) : conn?.state === "terminal" ? (
            <>Run this once in a terminal{conn.then ? <>, then <b>{conn.then}</b></> : ""}, and come back:<Copy text={conn.command ?? ""} /></>
          ) : conn?.state === "manual" ? (
            <>Install it: <a {...extLink(conn.link)}>{conn.link}</a>{conn.command && <Copy text={conn.command} />}</>
          ) : conn?.state === "key" || (!cur.ready && cur.id.endsWith("_api")) ? (
            <div className="ai-keyrow">
              <a className="btn sm" {...extLink(conn?.link ?? cur.signup)}>Get a key ↗</a>
              <input type="password" value={key} placeholder="Paste the key" aria-label={`${cur.name} API key`} autoComplete="off" spellCheck={false}
                     onChange={(e) => setKey(e.target.value)} />
              <button type="button" className="btn sm primary" disabled={!key.trim()} onClick={saveKey}>Save</button>
            </div>
          ) : conn?.state === "failed" ? (
            <span className="down">Did not finish. <button type="button" className="link" onClick={() => connect(cur.id)}>Try again</button>
              {conn.log && <pre className="small ai-log">{conn.log.slice(-600)}</pre>}</span>
          ) : (
            <button type="button" className="btn primary" onClick={() => connect(cur.id)}>Connect {cur.name}</button>
          )}
          {own.length > 0 && (
            <div className="small" style={{ marginTop: 8 }}>
              <span className="muted">Or use a model already on this PC (it needs tool use, e.g. qwen3, llama3.1, mistral-nemo):</span>
              <div className="chips" style={{ marginTop: 6 }}>{own.slice(0, 12).map((m) => (
                <button key={m} type="button" className="chip" onClick={() => pickModel(m)}>{m}</button>))}</div>
            </div>
          )}
          {!compact && cur.mode_models && <ModeModels key={cur.id} p={cur} onSaved={load} />}
          {cur.model != null && cur.model !== "" && !compact && (
            <div className="row" style={{ marginTop: 8 }}>
              <label htmlFor={modelId} className="small muted" style={{ alignSelf: "center" }}>Model</label>
              <input id={modelId} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={model} onChange={(e) => setModel(e.target.value)} onBlur={saveModel} style={{ maxWidth: 220 }} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Which model answers each kind of question: quick asks and chart sessions on a smaller, faster one, the full scan on
 *  the big one. Empty = the default shown in the box. Saved when a box loses focus. */
function ModeModels({ p, onSaved }: { p: Prov; onSaved: () => Promise<unknown> }) {
  const id = useId();
  const [v, setV] = useState<Record<Mode, string>>(() => ({ quick: "", chart: "", map: "", full: "", ...(saved(p)) }));
  const save = async (m: Mode) => {
    await srv().req("PATCH", "/api/settings", { agent: { mode_models: { [p.id]: { [m]: v[m].trim() } } } });
    await onSaved();
  };
  return (
    <fieldset className="ai-modes">
      <legend className="small muted">Model per question</legend>
      {MODES.map(([m, label]) => (
        <div key={m} className="ai-mode">
          <label htmlFor={`${id}-${m}`} className="small muted">{label}</label>
          <input id={`${id}-${m}`} name={`model-${m}`} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                 value={v[m]} placeholder={p.mode_defaults?.[m] || (p.id === "ollama" ? (p.model ?? "") : "default")}
                 onChange={(e) => setV({ ...v, [m]: e.target.value })} onBlur={() => save(m)} />
        </div>
      ))}
    </fieldset>
  );
}

/** The user's own choices only (the boxes show the defaults as placeholders). */
function saved(p: Prov): Partial<Record<Mode, string>> {
  const out: Partial<Record<Mode, string>> = {};
  for (const [m] of MODES) {
    const cur = p.mode_models?.[m] ?? "";
    if (cur && cur !== (p.mode_defaults?.[m] ?? "")) out[m] = cur;
  }
  return out;
}
