// One advisor conversation shared by the whole PC app: the quick-ask panel on the
// right and the Advisor tab show (and continue) the same chat.
import { useSyncExternalStore } from "react";
import { getBackend, ServerBackend } from "./api";

export type Msg = { role: "user" | "assistant" | "tool"; text: string; report?: number };
export type ChatMode = "quick" | "full";
export type ChatState = {
  msgs: Msg[]; busy: boolean; session: string | null;
  status: { available: boolean; reason?: string } | null;
  started: number | null;                     // when the running request began (for the elapsed timer)
};

let state: ChatState = { msgs: [], busy: false, session: null, status: null, started: null };
const subs = new Set<() => void>();
const reportSubs = new Set<(id: number) => void>();
let abort: AbortController | null = null;

function set(p: Partial<ChatState>) { state = { ...state, ...p }; subs.forEach((f) => f()); }
const push = (m: Msg) => set({ msgs: [...state.msgs, m] });
const server = () => (getBackend() instanceof ServerBackend ? (getBackend() as ServerBackend) : new ServerBackend(""));

export function useChat(): ChatState {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);
}
/** Called when the advisor saved a report during a chat. */
export function onChatReport(f: (id: number) => void) { reportSubs.add(f); return () => { reportSubs.delete(f); }; }

export async function checkChatStatus() {
  const srv = server();
  try {
    set({ status: await (await fetch(srv.base + "/api/chat/status", { headers: srv.headers() })).json() });
  } catch {
    set({ status: { available: false, reason: "Server not reachable" } });
  }
}

export function resetChat() { abort?.abort(); set({ msgs: [], session: null, busy: false, started: null }); }
export function stopChat() { abort?.abort(); }

/** `context` tells the advisor what the user is looking at (e.g. "the NVDA stock page"). */
export async function sendChat(text: string, mode: ChatMode, context?: string) {
  const message = text.trim();
  if (!message || state.busy) return;
  set({ busy: true, started: Date.now(), msgs: [...state.msgs, { role: "user", text: message }] });
  const ctl = new AbortController();
  abort = ctl;
  const srv = server();
  try {
    const r = await fetch(srv.base + "/api/chat", {
      method: "POST", headers: srv.headers(true), signal: ctl.signal,
      body: JSON.stringify({ message, session_id: state.session, mode, context: context || undefined }),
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
        if (ev.type === "session") set({ session: ev.session_id });
        else if (ev.type === "text") push({ role: "assistant", text: ev.text });
        else if (ev.type === "tool") push({ role: "tool", text: ev.label });
        else if (ev.type === "report") { push({ role: "tool", text: "Report saved", report: ev.id }); reportSubs.forEach((f) => f(ev.id)); }
        else if (ev.type === "error") push({ role: "assistant", text: `Error: ${ev.message}` });
      }
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") push({ role: "tool", text: "Stopped" });
    else push({ role: "assistant", text: `Error: ${(e as Error).message}` });
  } finally {
    abort = null;
    set({ busy: false, started: null });
  }
}
