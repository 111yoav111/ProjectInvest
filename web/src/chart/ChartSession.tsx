// The chart session panel: talk with the advisor about the chart on screen. The advisor answers in short text and
// draws on its own layer (chart/session.ts); "#3" in its text is drawing 3 (hover to pick it out on the chart).
// Each question carries the chart's state; each part of it is resent only when it changed, so follow-ups stay
// small. The session is a saved chat (mode "chart"), one per symbol, reopened with its drawings.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { getBackend, ServerBackend } from "../api";
import { followUps, parseAnswer, questionOf, type Layer, type Sent } from "./session";
import { byLine } from "../chatStore";

type Msg = { role: "user" | "assistant" | "tool"; text: string; by?: string | null };
const keyOf = (t: string) => `pi_chart_session_${t}`;
const load = (t: string) => { try { return localStorage.getItem(keyOf(t)); } catch { return null; } };
const save = (t: string, id: string | null) => { try { if (id) localStorage.setItem(keyOf(t), id); else localStorage.removeItem(keyOf(t)); } catch { /* private mode */ } };
class HttpError extends Error { constructor(readonly status: number, msg: string) { super(msg); } }

/** **bold**, `code` and #n (a numbered chip for drawing n). Everything else stays plain text (no HTML from the model). */
function rich(text: string, onHl: (n: number | null) => void): ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|#\d{1,2}\b)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <b key={i}>{part.slice(2, -2)}</b>
      : part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code>
      : /^#\d{1,2}$/.test(part) ? <span key={i} className="ainum hov" onMouseEnter={() => onHl(Number(part.slice(1)))} onMouseLeave={() => onHl(null)}>{part.slice(1)}</span>
      : <Fragment key={i}>{part}</Fragment>);
}

export function ChartSession(props: {
  ticker: string;
  /** The <chart> block for a question, given what the advisor already has. */
  context: (sent: Sent) => { text: string; sent: Sent };
  /** An answer arrived (or is replayed from the saved session): draw it. */
  onAnswer: (answer: string, replay: boolean) => void;
  onReset: () => void;
  layer: Layer; onStep: (step: number) => void;
  pointing: "" | "bar" | "span"; onPoint: (mode: "" | "bar" | "span") => void;
  hasPointer: boolean; hasSpan: boolean; onClearPick: () => void; hasUserDraws: boolean;
  onKeep: (n: number) => void; onHighlight: (n: number | null) => void;
  askNow: { q: string; id: number } | null;
}) {
  const { ticker, context, onAnswer, onReset, layer, onStep, pointing, onPoint, hasPointer, hasSpan, onClearPick, hasUserDraws, onKeep, onHighlight, askNow } = props;
  const server = getBackend() instanceof ServerBackend ? (getBackend() as ServerBackend) : new ServerBackend("");
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [since, setSince] = useState(0);
  const [input, setInput] = useState("");
  const [status, setStatus] = useState<{ available: boolean; reason?: string } | null>(null);
  const chatId = useRef<string | null>(load(ticker));
  const sent = useRef<Sent>({});                     // what the advisor already has (empty: send everything)
  const abort = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);

  const call = async <T,>(method: string, path: string): Promise<T> => {
    const r = await fetch(server.base + path, { method, headers: server.headers() });
    if (!r.ok) throw new HttpError(r.status, (await r.json().catch(() => ({}))).detail ?? r.statusText);
    return r.json() as Promise<T>;
  };

  useEffect(() => { call<{ available: boolean; reason?: string }>("GET", "/api/chat/status").then(setStatus).catch(() => setStatus({ available: false, reason: "Server not reachable" })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Reopen this symbol's session with its drawings; follow an answer still running (the page was reloaded meanwhile).
  useEffect(() => {
    const id = chatId.current;
    if (!id) return;
    let alive = true, timer = 0, applied = 0, misses = 0;
    onReset();                                       // the saved session is the whole layer
    const sync = (first: boolean) => call<{ status: string; messages: Msg[] }>("GET", `/api/chats/${id}`).then((c) => {
      if (!alive) return;
      misses = 0;
      setMsgs(c.messages);
      const answers = c.messages.filter((m) => m.role === "assistant");
      answers.slice(applied).forEach((m) => onAnswer(m.text, first));
      applied = answers.length;
      setBusy(c.status === "running");
      if (c.status === "running") { if (first) setSince(Date.now()); timer = window.setTimeout(() => sync(false), 2500); }
    }).catch((e) => {
      if (!alive) return;
      if (e instanceof HttpError && e.status === 404) { save(ticker, null); chatId.current = null; setBusy(false); return; }   // deleted
      if (++misses < 8) timer = window.setTimeout(() => sync(first), 2500 * misses);     // a network hiccup: try again
      else setBusy(false);
    });
    sync(true);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [ticker]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { log.current?.scrollTo(0, log.current.scrollHeight); }, [msgs, busy]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { if (askNow) send(askNow.q); }, [askNow]); // eslint-disable-line react-hooks/exhaustive-deps

  async function send(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    const ctx = context(sent.current);
    setInput(""); setBusy(true); setSince(Date.now());
    setMsgs((m) => [...m, { role: "user", text: q }]);
    const ac = new AbortController();
    abort.current = ac;
    try {
      const r = await fetch(server.base + "/api/chat", {
        method: "POST", headers: server.headers(true), signal: ac.signal,
        body: JSON.stringify({ message: `${ctx.text}\n${q}`, mode: "chart", chat_id: chatId.current ?? undefined }),
      });
      if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).detail ?? r.statusText);
      sent.current = ctx.sent;
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true }).replace(/\r\n/g, "\n");
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const p of parts) {
          if (!p.startsWith("data: ")) continue;
          const ev = JSON.parse(p.slice(6));
          if (ev.type === "chat") { chatId.current = ev.chat_id; save(ticker, ev.chat_id); }
          else if (ev.type === "text") { setMsgs((m) => [...m, { role: "assistant", text: ev.text, by: ev.by ?? null }]); onAnswer(ev.text, false); }
          else if (ev.type === "tool") setMsgs((m) => [...m, { role: "tool", text: ev.label }]);
          else if (ev.type === "error") setMsgs((m) => [...m, { role: "assistant", text: `Error: ${ev.message}` }]);
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setMsgs((m) => [...m, { role: "assistant", text: `Error: ${(e as Error).message}` }]);
      sent.current = {};                              // not sure what the advisor got: send everything next time
    } finally {
      setBusy(false);
      abort.current = null;
    }
  }
  /** Stops the run on the server too (it would otherwise keep the advisor busy). */
  const stop = () => { if (chatId.current) call("POST", `/api/chats/${chatId.current}/stop`).catch(() => undefined); abort.current?.abort(); };
  const reset = () => { stop(); save(ticker, null); chatId.current = null; setMsgs([]); sent.current = {}; onReset(); };

  const off = status !== null && !status.available;
  const lastAnswer = [...msgs].reverse().find((m) => m.role === "assistant");
  const offered = !busy && lastAnswer ? followUps(parseAnswer(lastAnswer.text).cmds) : [];
  const starters = msgs.length ? [] : [
    ...(hasSpan ? ["Explain the move I selected", "Find a similar move in the past and show it"] : []),
    ...(hasPointer ? ["What happened at the bar I pointed at?"] : []),
    ...(hasUserDraws ? ["Check my drawings: do they make sense?"] : []),
    "Walk me through this chart",
    "Where are the main support and resistance levels?",
    "What would change the current trend?",
  ].slice(0, 5);
  // tool lines ("Data: bars") only while the advisor works on the current question
  const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
  const shown = msgs.filter((m, i) => m.role !== "tool" || (busy && i > lastUser));
  const last = layer.steps.length, at = Math.max(1, layer.step);

  return (
    <div className="pro-session">
      {off && <div className="note">{status?.reason}</div>}
      <div className="pro-session-log" ref={log} aria-live="polite">
        {!msgs.length && <p className="muted small">Ask about the chart on screen. The advisor answers here and draws on the chart. Point at a bar, select a span, or draw your own lines, then ask about them. Right-click a candle (or press and hold) to explain its move.</p>}
        {shown.map((m, i) => m.role === "tool" ? <div key={i} className="msg tool">· {m.text}</div>
          : m.role === "user" ? <div key={i} className="msg user">{questionOf(m.text)}</div>
          : <Fragment key={i}><div className="msg assistant">{rich(parseAnswer(m.text).text, onHighlight)}</div>
            {(b => b && <div className="small muted" style={{ margin: "-4px 0 8px 4px" }}>{b}</div>)(byLine(shown, i))}</Fragment>)}
        {busy && <div className="msg tool working"><span className="spinner" /> thinking · <Elapsed since={since} /></div>}
        {[...starters, ...offered].length > 0 && (
          <div className="chips">{[...starters, ...offered].map((s) => <button key={s} className="chip" disabled={off || busy} onClick={() => send(s)}>{s}</button>)}</div>
        )}
      </div>
      {last > 0 && (
        <div className="pro-steps">
          <button className="btn sm" disabled={at <= 1} onClick={() => onStep(at - 1)} aria-label="Previous step">‹</button>
          <span><b>Step {at}/{last}</b> {layer.steps[at - 1]}</span>
          <button className="btn sm" disabled={layer.step >= last} onClick={() => onStep(layer.step + 1)}>Next ›</button>
        </div>
      )}
      {layer.draws.some((x) => x.step <= layer.step) && (
        <ul className="pro-ainotes">
          {layer.draws.filter((x) => x.step <= layer.step).map((x) => (
            <li key={x.n} onMouseEnter={() => onHighlight(x.n)} onMouseLeave={() => onHighlight(null)}>
              <span className={`ainum ${x.d.k === "invalid" ? "grey" : ""}`}>{x.n}</span> {x.d.label || x.d.k}
              {(x.d.k === "hline" || x.d.k === "line") && <button className="link small" onClick={() => onKeep(x.n)} title="Copy to your own drawings">keep</button>}</li>
          ))}
        </ul>
      )}
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <textarea value={input} rows={2} disabled={off}
                  placeholder={pointing === "bar" ? "Click a bar on the chart…" : pointing === "span" ? "Click where the span starts, then where it ends…" : "Ask about this chart…"}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (e.nativeEvent.isComposing || e.keyCode === 229) return; send(input); } }} />
        {busy ? <button type="button" className="btn" onClick={stop}>Stop</button>
              : <button className="btn primary" disabled={!input.trim() || off}>Ask</button>}
      </form>
      <div className="pro-session-tools">
        <button className={`link small ${pointing === "bar" ? "on" : ""}`} onClick={() => onPoint(pointing === "bar" ? "" : "bar")} title="Click a bar; your next question is about it">◎ {hasPointer ? "Point again" : "Point at a bar"}</button>
        <button className={`link small ${pointing === "span" ? "on" : ""}`} onClick={() => onPoint(pointing === "span" ? "" : "span")} title="Click two bars: the advisor gets that span's numbers">[ ] {hasSpan ? "Select again" : "Select a span"}</button>
        {(hasPointer || hasSpan) && <button className="link small muted" onClick={onClearPick}>clear</button>}
        <span className="spacer" />
        {msgs.length > 0 && <button className="link small muted" onClick={reset} title="Start over (the old session stays in the Advisor tab)">New session</button>}
      </div>
      <p className="muted small pro-session-foot">Explanations of past prices, not advice. Check anything important yourself.</p>
    </div>
  );
}

function Elapsed({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => { const id = window.setInterval(() => tick((n) => n + 1), 1000); return () => window.clearInterval(id); }, []);
  const s = Math.max(0, Math.round((Date.now() - since) / 1000));
  return <>{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`}</>;
}
