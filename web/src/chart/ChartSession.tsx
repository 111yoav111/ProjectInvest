// The chart session panel: talk with the advisor about the chart on screen. The advisor answers in short text and
// draws on its own layer (chart/session.ts). Each question carries the chart's state; the price summary is resent
// only when the chart changed, so follow-ups stay small. The session is a saved chat (mode "chart"), one per symbol,
// reopened with its drawings when the page is opened again.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { getBackend, ServerBackend } from "../api";
import { parseAnswer, questionOf, type Layer } from "./session";

type Msg = { role: "user" | "assistant" | "tool"; text: string };
const keyOf = (t: string) => `pi_chart_session_${t}`;
const load = (t: string) => { try { return localStorage.getItem(keyOf(t)); } catch { return null; } };
const save = (t: string, id: string | null) => { try { if (id) localStorage.setItem(keyOf(t), id); else localStorage.removeItem(keyOf(t)); } catch { /* private mode */ } };

/** **bold** and `code` only; everything else stays plain text (no HTML from the model). */
function rich(text: string): ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <b key={i}>{part.slice(2, -2)}</b>
      : part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code>
      : <Fragment key={i}>{part}</Fragment>);
}

export function ChartSession({ ticker, context, onAnswer, onReset, layer, onStep, pointing, onPoint, hasPointer, hasUserDraws, onKeep }: {
  ticker: string;
  /** The <chart> block for a question; `last` is the price summary the advisor already has. */
  context: (last: string | null) => { text: string; seriesKey: string };
  /** An answer arrived (or is replayed from the saved session): draw it. */
  onAnswer: (answer: string, replay: boolean) => void;
  onReset: () => void;
  layer: Layer; onStep: (step: number) => void;
  pointing: boolean; onPoint: () => void; hasPointer: boolean; hasUserDraws: boolean;
  onKeep: (n: number) => void;
}) {
  const server = getBackend() instanceof ServerBackend ? (getBackend() as ServerBackend) : new ServerBackend("");
  const [chatId, setChatId] = useState<string | null>(() => load(ticker));
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [since, setSince] = useState(0);
  const [input, setInput] = useState("");
  const [status, setStatus] = useState<{ available: boolean; reason?: string } | null>(null);
  const seriesKey = useRef<string | null>(null);     // what the advisor already has (null: send the summary)
  const abort = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);

  const call = async <T,>(method: string, path: string): Promise<T> => {
    const r = await fetch(server.base + path, { method, headers: server.headers() });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail ?? r.statusText);
    return r.json() as Promise<T>;
  };

  useEffect(() => { call<{ available: boolean; reason?: string }>("GET", "/api/chat/status").then(setStatus).catch(() => setStatus({ available: false, reason: "Server not reachable" })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Reopen this symbol's session with its drawings (all steps shown).
  useEffect(() => {
    const id = load(ticker);
    if (!id) return;
    let alive = true, timer = 0, applied = 0;
    // Draw the answers not drawn yet; while the advisor is still answering (the page was reloaded meanwhile),
    // follow the saved chat until it finishes.
    const sync = (first: boolean) => call<{ status: string; messages: Msg[] }>("GET", `/api/chats/${id}`).then((c) => {
      if (!alive) return;
      setMsgs(c.messages);
      c.messages.filter((m) => m.role === "assistant").slice(applied).forEach((m) => onAnswer(m.text, first));
      applied = c.messages.filter((m) => m.role === "assistant").length;
      setBusy(c.status === "running");
      if (c.status === "running") { if (first) setSince(Date.now()); timer = window.setTimeout(() => sync(false), 2500); }
    }).catch(() => { if (alive && first) { save(ticker, null); setChatId(null); } });
    sync(true);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [ticker]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { log.current?.scrollTo(0, log.current.scrollHeight); }, [msgs, busy]);
  useEffect(() => () => abort.current?.abort(), []);

  async function send(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    const ctx = context(seriesKey.current);
    setInput(""); setBusy(true); setSince(Date.now());
    setMsgs((m) => [...m, { role: "user", text: q }]);
    const ac = new AbortController();
    abort.current = ac;
    try {
      const r = await fetch(server.base + "/api/chat", {
        method: "POST", headers: server.headers(true), signal: ac.signal,
        body: JSON.stringify({ message: `${ctx.text}\n${q}`, mode: "chart", chat_id: chatId ?? undefined }),
      });
      if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).detail ?? r.statusText);
      seriesKey.current = ctx.seriesKey;
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const p of parts) {
          if (!p.startsWith("data: ")) continue;
          const ev = JSON.parse(p.slice(6));
          if (ev.type === "chat") { setChatId(ev.chat_id); save(ticker, ev.chat_id); }
          else if (ev.type === "text") { setMsgs((m) => [...m, { role: "assistant", text: ev.text }]); onAnswer(ev.text, false); }
          else if (ev.type === "tool") setMsgs((m) => [...m, { role: "tool", text: ev.label }]);
          else if (ev.type === "error") setMsgs((m) => [...m, { role: "assistant", text: `Error: ${ev.message}` }]);
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setMsgs((m) => [...m, { role: "assistant", text: `Error: ${(e as Error).message}` }]);
      seriesKey.current = null;                      // not sure the advisor got it: resend the summary next time
    } finally {
      setBusy(false);
      abort.current = null;
    }
  }
  const stop = () => { if (chatId) call("POST", `/api/chats/${chatId}/stop`).catch(() => undefined); abort.current?.abort(); };
  const reset = () => { abort.current?.abort(); save(ticker, null); setChatId(null); setMsgs([]); seriesKey.current = null; onReset(); };

  const off = status !== null && !status.available;
  const starters = [
    "Walk me through this chart",
    "Where are the main support and resistance levels?",
    "Teach me RSI on this chart, step by step",
    ...(hasUserDraws ? ["Check my drawings: do they make sense?"] : []),
    ...(hasPointer ? ["What happened at the bar I pointed at?"] : []),
  ];
  const last = layer.steps.length;

  return (
    <div className="pro-session">
      {off && <div className="note">{status?.reason}</div>}
      <div className="pro-session-log" ref={log} aria-live="polite">
        {!msgs.length && (
          <>
            <p className="muted small">Ask about the chart on screen. The advisor answers here and draws on the chart; you can point at a bar or draw your own lines and ask about them.</p>
            <div className="chips">{starters.map((s) => <button key={s} className="chip" disabled={off || busy} onClick={() => send(s)}>{s}</button>)}</div>
          </>
        )}
        {msgs.map((m, i) => m.role === "tool" ? <div key={i} className="msg tool">· {m.text}</div>
          : m.role === "user" ? <div key={i} className="msg user">{questionOf(m.text)}</div>
          : <div key={i} className="msg assistant">{rich(parseAnswer(m.text).text) }</div>)}
        {busy && <div className="msg tool working"><span className="spinner" /> thinking · <Elapsed since={since} /></div>}
      </div>
      {last > 0 && (
        <div className="pro-steps">
          <button className="btn sm" disabled={layer.step <= 1} onClick={() => onStep(layer.step - 1)}>‹</button>
          <span><b>Step {Math.max(1, layer.step)}/{last}</b> {layer.steps[Math.max(1, layer.step) - 1]}</span>
          <button className="btn sm" disabled={layer.step >= last} onClick={() => onStep(layer.step + 1)}>Next ›</button>
        </div>
      )}
      {layer.draws.length > 0 && (
        <ul className="pro-ainotes">
          {layer.draws.filter((x) => x.step <= layer.step).map((x) => (
            <li key={x.n}><span className="ainum">{x.n}</span> {x.d.label || x.d.k}
              {(x.d.k === "hline" || x.d.k === "line") && <button className="link small" onClick={() => onKeep(x.n)} title="Copy to your own drawings">keep</button>}</li>
          ))}
        </ul>
      )}
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <textarea value={input} rows={2} placeholder={pointing ? "Click a bar on the chart…" : "Ask about this chart…"} disabled={off}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }} />
        {busy ? <button type="button" className="btn" onClick={stop}>Stop</button>
              : <button className="btn primary" disabled={!input.trim() || off}>Ask</button>}
      </form>
      <div className="pro-session-tools">
        <button className={`link small ${pointing ? "on" : ""}`} onClick={onPoint} title="Click a bar on the chart; your next question is about it">
          {pointing ? "Click a bar…" : hasPointer ? "◎ Pointing at a bar (change)" : "◎ Point at a bar"}</button>
        {msgs.length > 0 && <button className="link small muted" onClick={reset} title="Start over (the old session stays in the Advisor tab)">New session</button>}
      </div>
    </div>
  );
}

function Elapsed({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => { const id = window.setInterval(() => tick((n) => n + 1), 1000); return () => window.clearInterval(id); }, []);
  const s = Math.max(0, Math.round((Date.now() - since) / 1000));
  return <>{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`}</>;
}
