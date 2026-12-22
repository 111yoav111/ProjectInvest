// The advisor conversation (shared state in chatStore): used full-size in the
// Advisor tab and compact in the quick-ask panel.
import { AiConnect } from "./AiConnect";
import { Fragment, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { bootChats, byLine, checkChatStatus, newChat, sendChat, stopChat, useChat, type ChatMode } from "../chatStore";
import { parseAnswer, questionOf } from "../chart/session";
import { splitAnswer } from "../pictures/scene";

const SavedPicture = lazy(() => import("../pictures/PictureView").then((m) => ({ default: m.SavedPicture })));

/** Minimal formatting for replies: **bold** and `code`. Everything else stays plain text. */
function rich(text: string): ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <b key={i}>{part.slice(2, -2)}</b>
      : part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code>
      : <Fragment key={i}>{part}</Fragment>);
}

function Elapsed({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => { const id = window.setInterval(() => tick((n) => n + 1), 1000); return () => window.clearInterval(id); }, []);
  const s = Math.max(0, Math.round((Date.now() - since) / 1000));
  return <>{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`}</>;
}

export function ChatBox({ mode, context, chips, initial = "", placeholder, compact = false, onOpenReport }: {
  mode: ChatMode; context?: string; chips: string[]; initial?: string; placeholder: string; compact?: boolean;
  onOpenReport?: (id: number) => void;
}) {
  const chat = useChat();
  const [input, setInput] = useState(initial);
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!chat.status) checkChatStatus(); }, [chat.status]);
  useEffect(() => { bootChats(); }, []);
  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [chat.msgs, chat.busy]);
  useEffect(() => { setInput(initial); }, [initial]);

  // While the advisor is still answering, keep what was typed (it used to vanish unsent).
  const send = (text: string) => { if (chat.busy || !text.trim()) return; setInput(""); sendChat(text, mode, context); };
  const off = chat.status !== null && !chat.status.available;
  // A quick answer that offers the full scan gets a one-tap way to ask for it (it runs on the full scan's model).
  const last = chat.msgs[chat.msgs.length - 1];
  const offerFull = mode === "quick" && !chat.busy && last?.role === "assistant" && /full scan/i.test(last.text);

  return (
    <div className={`chat ${compact ? "compact" : ""}`}>
      {off && (chat.status?.provider
        ? <div className="card ai-card"><h2>Connect the advisor's AI</h2><AiConnect compact /></div>   /* one click, no guide to read */
        : <div className="note" style={{ marginBottom: 10 }}>{chat.status?.reason}</div>)}
      <div className="chat-log" ref={logRef} role="log" aria-label="Conversation">
        {chat.msgs.length === 0 && (
          <div className="chips" style={{ marginTop: 4 }}>
            {chips.map((q) => <button key={q} className="chip" disabled={off} onClick={() => send(q)}>{q}</button>)}
          </div>
        )}
        {chat.msgs.map((m, i) => m.role === "tool" ? (
          <div key={i} className="msg tool">
            {m.report != null && onOpenReport
              ? <button className="link" onClick={() => onOpenReport(m.report!)}>▸ Report saved: open it</button>
              : <>· {m.text}</>}
          </div>
        ) : <Fragment key={i}>{m.role !== "assistant" ? <div className="msg user">{questionOf(m.text)}</div>
          : splitAnswer(parseAnswer(m.text).text || m.text).map((p, j) => typeof p === "number"
            ? <Suspense key={j} fallback={<div className="skeleton" style={{ height: 320, alignSelf: "stretch" }} />}><SavedPicture id={p} /></Suspense>
            : <div key={j} className="msg assistant">{rich(p)}</div>)}
          {(b => b && <div className="small muted" style={{ margin: "-4px 0 8px 4px" }}>{b}</div>)(byLine(chat.msgs, i))}</Fragment>)}
        {offerFull && <div className="chips"><button type="button" className="chip" disabled={off} onClick={() => send("full scan")}>Full scan</button></div>}
        {chat.busy && <div className="msg tool working"><span className="spinner" /> working{chat.started && <span aria-hidden> · <Elapsed since={chat.started} /></span>}</div>}
      </div>
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <textarea value={input} placeholder={placeholder} rows={1} aria-label="Your question" enterKeyHint="send" onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (e.nativeEvent.isComposing || e.keyCode === 229) return; send(input); } }} />
        {chat.busy ? <button type="button" className="btn" onClick={stopChat}>Stop</button>
                   : <button className="btn primary" disabled={!input.trim() || off}>Send</button>}
      </form>
      {chat.msgs.length > 0 && !chat.busy && (
        <button className="link small muted" style={{ alignSelf: "flex-start", marginTop: 6 }} onClick={newChat}>Start a new chat <span className="muted">(this one stays saved)</span></button>
      )}
    </div>
  );
}
