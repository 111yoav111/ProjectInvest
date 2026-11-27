// The advisor's AI (PC): pick one and connect it with one click. A ChatGPT sign-in opens the browser by itself and an
// Ollama model downloads; Claude Code and Gemini CLI sign in inside their own screen, so they get the one command to
// run; an API key gets its link and a box to paste it. Shown on the Advisor page while nothing is connected, and in
// Settings to switch.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { getBackend, ServerBackend } from "../api";
import { checkChatStatus } from "../chatStore";
import { extLink } from "../safe";

type Prov = { id: string; name: string; via: string; ready: boolean; reason?: string; installed?: boolean; web_search: boolean; model?: string; signup?: string };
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

  const poll = useCallback((pid: string) => {
    timer.current = window.setTimeout(async () => {
      const j = await srv().req<Conn>("GET", `/api/agents/${pid}/connect`).catch(() => null);
      if (!j) return;
      setConn(j);
      if (j.state === "running") poll(pid);
      else { await load(); checkChatStatus(); }
    }, 1500);
  }, [load]);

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
            <span><span className="spinner" /> Connecting {cur.name}…{link && <> <a {...extLink(link)}>Open the sign-in page</a></>}</span>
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
