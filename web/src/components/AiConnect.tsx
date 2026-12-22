// The advisor's AI (PC): pick one and connect it with one click. A ChatGPT sign-in opens the browser by itself; Claude
// Code and Gemini CLI sign in inside their own screen, so they get the one command to run; an API key gets its link and
// a box to paste it; Ollama is used as it is (running here or at another address, with a model it already has). The app
// never installs or downloads anything: a missing program gets the command to run yourself. Shown on the Advisor page while nothing is connected, and in
// Settings to switch.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { getBackend, ServerBackend } from "../api";
import { checkChatStatus } from "../chatStore";
import { extLink } from "../safe";

type Mode = "quick" | "chart" | "map" | "full";
type Prov = { id: string; name: string; via: string; ready: boolean; reason?: string; installed?: boolean; web_search: boolean; model?: string; signup?: string;
  models?: string[]; address?: string; think?: boolean; ctx?: number;      // Ollama: the models it has, where it answers, thinking on/off
  mode_models?: Record<Mode, string>; mode_defaults?: Record<Mode, string>; model_choices?: string[] };
const MODES: [Mode, string][] = [["quick", "Quick ask"], ["chart", "Chart"], ["map", "Map"], ["full", "Full scan"]];
type Conn = { state: "ready" | "running" | "done" | "failed" | "terminal" | "manual" | "key" | "none" | "pick" | "offline"; command?: string; link?: string; log?: string; then?: string | null; reason?: string };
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
  const timer = useRef<number | undefined>(undefined);
  const load = useCallback(async () => {
    const r = await srv().req<{ active: string; providers: Prov[] }>("GET", "/api/agents");
    setList(r.providers); setActive(r.active);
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
          {cur.id === "ollama" ? (
            <OllamaPanel p={cur} offline={conn?.state === "offline"} onChanged={async () => { setConn(null); await load(); checkChatStatus(); }} />
          ) : cur.ready && (!conn || conn.state === "ready" || conn.state === "done") ? (
            <span className="up">{cur.name} is connected{cur.web_search ? "" : " (no web search: data tools and pages it opens)"}.</span>
          ) : cur.reason && !conn ? (
            <span className="down">{cur.name}: {cur.reason}. <button type="button" className="link" onClick={() => connect(cur.id)}>Reconnect</button></span>
          ) : conn?.state === "running" ? (
            <span><span className="spinner" /> Connecting {cur.name}…{link && <> <a {...extLink(link)}>Open the sign-in page</a></>}</span>
          ) : conn?.state === "terminal" ? (
            <>Run this once in a terminal{conn.then ? <>, then <b>{conn.then}</b></> : ""}, and come back:<Copy text={conn.command ?? ""} /></>
          ) : conn?.state === "manual" ? (
            <>{cur.name} is not installed. The app does not install programs: if you want it, install it yourself (it needs
              Node.js, <a {...extLink(conn.link)}>{conn.link}</a>) with this command, then click {cur.name} again:{conn.command && <Copy text={conn.command} />}</>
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
          {!compact && cur.mode_models && cur.id !== "ollama" && <ModeModels key={cur.id} p={cur} onSaved={load} />}
        </div>
      )}
    </div>
  );
}

/** Which model answers each kind of question: quick asks and chart sessions on a smaller, faster one, the full scan on
 *  the big one. Picked from a list (or typed under "Other…"), saved at once, and said so: a name the server refuses shows why. */
function ModeModels({ p, onSaved }: { p: Prov; onSaved: () => Promise<unknown> }) {
  const id = useId();
  const [v, setV] = useState<Record<Mode, string>>(() => ({ quick: "", chart: "", map: "", full: "", ...(saved(p)) }));
  const [typing, setTyping] = useState<Partial<Record<Mode, string>>>({});       // "Other…": the name being typed
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = async (modes: Mode[], name: string) => {
    setMsg(null);
    try {
      const agent = { mode_models: { [p.id]: Object.fromEntries(modes.map((m) => [m, name.trim()])) },
        ...(modes.includes("full") ? { models: { [p.id]: "" } } : {}) };         // the one name saved before there was one per question
      const r = await srv().req<{ agent: { mode_models?: Record<string, Partial<Record<Mode, string>>> } }>("PATCH", "/api/settings", { agent });
      const got = r.agent.mode_models?.[p.id] ?? {};
      setV((x) => ({ ...x, ...Object.fromEntries(modes.map((m) => [m, got[m] ?? ""])) }));
      setTyping((t) => { const n = { ...t }; for (const m of modes) delete n[m]; return n; });
      const label = modes.length > 1 ? "Every question" : MODES.find(([m]) => m === modes[0])![1];
      setMsg({ ok: true, text: `Saved. ${label}: ${got[modes[0]] || p.mode_defaults?.[modes[0]] || "the default model"}, from the next question.` });
      await onSaved();
    } catch (e) { setMsg({ ok: false, text: `Not saved: ${(e as Error).message}` }); }
  };
  const choices = p.model_choices ?? [];
  return (
    <fieldset className="ai-modes">
      <legend className="small muted">Model per question</legend>
      {MODES.map(([m, label]) => {
        const cur = v[m], t = typing[m];
        return (
          <div key={m} className="ai-mode">
            <label htmlFor={`${id}-${m}`} className="small muted">{label}</label>
            <select id={`${id}-${m}`} value={t != null ? "\u0000" : cur}
                    onChange={(e) => (e.target.value === "\u0000" ? setTyping({ ...typing, [m]: cur }) : void save([m], e.target.value))}>
              <option value="">Default{p.mode_defaults?.[m] ? ` (${p.mode_defaults[m]})` : ""}</option>
              {[...new Set([...(cur ? [cur] : []), ...choices])].map((c) => <option key={c} value={c}>{c}</option>)}
              <option value={"\u0000"}>Other…</option>
            </select>
            {t != null && (
              <input aria-label={`${label}: model name`} autoFocus autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                     value={t} placeholder="Model name, then Enter" onChange={(e) => setTyping({ ...typing, [m]: e.target.value })}
                     onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save([m], t); } }}
                     onBlur={() => { if (t.trim() !== cur) void save([m], t); else setTyping((x) => { const n = { ...x }; delete n[m]; return n; }); }} />
            )}
          </div>
        );
      })}
      <div className="ai-modes-foot small">
        <button type="button" className="link" disabled={!v.full} onClick={() => void save(["quick", "chart", "map", "full"], v.full)}
                title="Bigger models answer better, but slower, and use more of your plan">Use the full scan's model for everything</button>
        <span role="status" className={msg ? (msg.ok ? "up" : "down") : "muted"}>{msg?.text ?? "Each answer shows the model that wrote it."}</span>
      </div>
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

/** Ollama, used as it is: where it answers (this PC, or another PC's address), which of its models answers, and whether
 *  the model thinks first (off = like `ollama run --think=false`). Nothing is downloaded: the list is what Ollama has. */
function OllamaPanel({ p, offline, onChanged }: { p: Prov; offline: boolean; onChanged: () => Promise<void> }) {
  const id = useId();
  const [addr, setAddr] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [think, setThink] = useState(!!p.think);             // shown at once; the saved value follows
  useEffect(() => setThink(!!p.think), [p.think]);
  const save = async (agent: Record<string, unknown>) => {
    setErr(null);
    try { await srv().req("PATCH", "/api/settings", { agent }); await onChanged(); }
    catch (e) { setErr((e as Error).message); }
  };
  const models = p.models ?? [];
  const running = !!p.installed && !offline;       // installed = Ollama answered at its address
  return (
    <div className="ai-ollama">
      {p.ready ? <span className="up">Ollama is connected: {p.model} (no web search: data tools and pages it opens).</span>
        : !running ? <span className="down">Ollama does not answer at {p.address}. Start Ollama there, or set the address of one on another PC below.</span>
        : !models.length ? <span className="down">Ollama at {p.address} has no models. Add one with Ollama yourself, then click Ollama again.</span>
        : <span>Pick one of Ollama's models (one that can use tools, e.g. qwen3, llama3.1, mistral-nemo):</span>}
      {models.length > 0 && (
        <div className="row" style={{ marginTop: 8, alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <label htmlFor={`${id}-m`} className="small muted">Model</label>
          <select id={`${id}-m`} value={p.model ?? ""} onChange={(e) => e.target.value && save({ models: { ollama: e.target.value } })} style={{ maxWidth: 360 }}>
            {!p.model && <option value="">Choose…</option>}
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <label className="check small" style={{ margin: 0 }} title="Let the model think before it answers: better on hard questions, slower. Off = like ollama run --think=false">
            <input type="checkbox" checked={think} onChange={(e) => { setThink(e.target.checked); void save({ ollama_think: e.target.checked }); }} /> Thinking</label>
          <label htmlFor={`${id}-c`} className="small muted" title="How much the model can keep in mind at once: the advisor's instructions, the chat and the data it read. More needs more graphics memory; too little and it forgets the start.">Memory</label>
          <select id={`${id}-c`} value={String(p.ctx ?? 16384)} onChange={(e) => void save({ ollama_ctx: Number(e.target.value) })}>
            {[8192, 16384, 32768, 65536].map((n) => <option key={n} value={n}>{n / 1024}k tokens</option>)}
          </select>
        </div>
      )}
      <div className="row" style={{ marginTop: 8, alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <label htmlFor={`${id}-a`} className="small muted">Address</label>
        <input id={`${id}-a`} value={addr} placeholder={p.address ?? "http://127.0.0.1:11434"} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
               inputMode="url" onChange={(e) => setAddr(e.target.value)} style={{ maxWidth: 260 }} />
        <button type="button" className="btn sm" disabled={!addr.trim()} onClick={() => save({ ollama_url: addr.trim() }).then(() => setAddr(""))}>Use</button>
        <button type="button" className="btn sm ghost" onClick={() => save({ ollama_url: "" })} title="Back to Ollama on this PC">This PC</button>
      </div>
      <p className="small muted" style={{ margin: "6px 0 0" }}>Another PC: its Ollama must listen on the network (OLLAMA_HOST=0.0.0.0) and its firewall allow port 11434 from this PC.</p>
      {err && <p className="small down" role="alert">{err}</p>}
    </div>
  );
}
