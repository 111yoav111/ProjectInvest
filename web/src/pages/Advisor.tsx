import { useEffect, useRef, useState } from "react";
import { api, getBackend, ServerBackend, type Report, type ReportMeta, type Settings } from "../api";
import { ReportView } from "../components/ReportView";

type Msg = { role: "user" | "assistant" | "tool"; text: string };

const QUICK = [
  "Analyze my portfolio: what needs my attention?",
  "What should I buy now for the long term?",
  "Find quality stocks that dipped recently",
  "Full scan: NVDA",
];

export function Advisor({ settings, initialQuestion = "" }: { settings: Settings; initialQuestion?: string }) {
  const [list, setList] = useState<ReportMeta[]>([]);
  const [sel, setSel] = useState<Report | null>(null);
  const [view, setView] = useState<"chat" | "report">("chat");
  const loadList = () => api.reports().then(setList).catch(() => {});
  useEffect(() => { loadList(); }, []);

  async function open(id: number) {
    setSel(await api.report(id));
    setView("report");
  }

  return (
    <div className="grid" style={{ gridTemplateColumns: "minmax(220px, 300px) minmax(0, 1fr)" }}>
      <div className="card" style={{ alignSelf: "start" }}>
        <div className="card-head"><h2>Reports</h2><button className="btn sm" onClick={() => setView("chat")}>+ Ask</button></div>
        {list.length === 0 ? <p className="muted small">No reports yet. Ask the advisor here, or run <code>/invest</code> in Claude Code.</p> : (
          <div className="report-list">
            {list.map((r) => (
              <button key={r.id} className={`report-item ${sel?.id === r.id && view === "report" ? "on" : ""}`} onClick={() => open(r.id)}>
                <div className="ttl">{r.title}</div>
                <div className="meta">{new Date(r.created_at + "Z").toLocaleDateString()} · {r.kind}{r.tickers.length ? ` · ${r.tickers.slice(0, 4).join(", ")}` : ""}</div>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="card">
        {view === "report" && sel ? (
          <>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button className="btn sm ghost danger" onClick={async () => { await api.deleteReport(sel.id); setSel(null); setView("chat"); loadList(); }}>Delete</button>
            </div>
            <ReportView report={sel} />
          </>
        ) : (
          <Chat enabled={settings.agent.web_chat} initial={initialQuestion} onReport={(id) => { loadList(); open(id); }} />
        )}
      </div>
    </div>
  );
}

function Chat({ enabled, onReport, initial = "" }: { enabled: boolean; onReport: (id: number) => void; initial?: string }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<string | null>(null);
  const [status, setStatus] = useState<{ available: boolean; reason?: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const srv = getBackend() instanceof ServerBackend ? (getBackend() as ServerBackend) : new ServerBackend("");
  useEffect(() => { fetch(srv.base + "/api/chat/status", { headers: srv.headers() }).then((r) => r.json()).then(setStatus).catch(() => setStatus({ available: false, reason: "Server not reachable" })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [msgs]);

  async function send(text: string) {
    if (!text.trim() || busy) return;
    setInput("");
    setBusy(true);
    setMsgs((m) => [...m, { role: "user", text }]);
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      const r = await fetch(srv.base + "/api/chat", {
        method: "POST", headers: srv.headers(true),
        body: JSON.stringify({ message: text, session_id: session }), signal: ctl.signal,
      });
      if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).detail ?? r.statusText);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, i).replace(/^data: /, "");
          buf = buf.slice(i + 2);
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.type === "session") setSession(ev.session_id);
          else if (ev.type === "text") setMsgs((m) => [...m, { role: "assistant", text: ev.text }]);
          else if (ev.type === "tool") setMsgs((m) => [...m, { role: "tool", text: `· ${ev.label}` }]);
          else if (ev.type === "report") onReport(ev.id);
          else if (ev.type === "error") setMsgs((m) => [...m, { role: "assistant", text: `Error: ${ev.message}` }]);
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setMsgs((m) => [...m, { role: "assistant", text: `Error: ${(e as Error).message}` }]);
    } finally {
      setBusy(false);
      abort.current = null;
    }
  }

  if (!enabled) return <div className="empty"><h2>Web chat is off</h2><p>Turn it on in Settings, or use <code>/invest</code> in Claude Code.</p></div>;

  return (
    <div className="chat">
      <div className="card-head">
        <div><h2>Ask the advisor</h2><p className="sub" style={{ margin: 0 }}>Runs Claude Code on this machine. Full scans can take a few minutes.</p></div>
        {session && <button className="btn sm ghost" onClick={() => { setSession(null); setMsgs([]); }}>New chat</button>}
      </div>
      {status && !status.available && <div className="note" style={{ marginBottom: 12 }}>{status.reason}</div>}
      <div className="chat-log" ref={logRef}>
        {msgs.length === 0 && (
          <div className="chips" style={{ marginTop: 8 }}>
            {QUICK.map((q) => <button key={q} className="chip" onClick={() => send(q)}>{q}</button>)}
          </div>
        )}
        {msgs.map((m, i) => <div key={i} className={`msg ${m.role}`}>{m.text}</div>)}
        {busy && <div className="msg tool">· working…</div>}
      </div>
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <textarea value={input} placeholder="e.g. Should I add to AMD now, or wait?" onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }} />
        {busy ? <button type="button" className="btn" onClick={() => abort.current?.abort()}>Stop</button>
              : <button className="btn primary" disabled={!input.trim() || (status !== null && !status.available)}>Send</button>}
      </form>
    </div>
  );
}
