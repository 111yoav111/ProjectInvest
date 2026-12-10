// The advisor conversation shown in the Advisor tab and in the quick-ask panel.
// Chats live on the PC server: one is saved the moment you send a message, the
// run continues if the page is closed, and any chat can be reopened and continued.
import { useSyncExternalStore } from "react";
import { getBackend, ServerBackend } from "./api";
import { sqlTime } from "./format";

export type Msg = { role: "user" | "assistant" | "tool"; text: string; report?: number | null; by?: string | null };

/** Which AI wrote answer i ("Ollama · qwen3:14b"), shown once under the last answer of a run of answers by the same AI. */
export function byLine(msgs: { role: string; by?: string | null }[], i: number): string | null {
  const m = msgs[i];
  if (m?.role !== "assistant" || !m.by) return null;
  const next = msgs.slice(i + 1).find((x) => x.role !== "tool");
  return next?.role === "assistant" && next.by === m.by ? null : m.by;
}
export type ChatMode = "quick" | "full";
export type ChatMeta = { id: string; title: string; mode: ChatMode; status: "idle" | "running"; created_at: string; updated_at: string; messages: number; preview: string | null };
export type ChatState = {
  chatId: string | null;                      // null = a new chat that has no message yet
  msgs: Msg[]; busy: boolean;
  status: { available: boolean; reason?: string; provider?: string; provider_name?: string } | null;
  started: number | null;                     // when the running request began (for the elapsed timer)
  chats: ChatMeta[];                          // saved chats, newest first
};

const KEY = "pi.chat.current";
let state: ChatState = { chatId: null, msgs: [], busy: false, status: null, started: null, chats: [] };
const subs = new Set<() => void>();
const reportSubs = new Set<(id: number) => void>();
let poll = 0;
let live = 0;            // bumps whenever the shown chat changes, so a stale stream stops writing into it

function set(p: Partial<ChatState>) { state = { ...state, ...p }; subs.forEach((f) => f()); }
const push = (m: Msg) => set({ msgs: [...state.msgs, m] });
const server = () => (getBackend() instanceof ServerBackend ? (getBackend() as ServerBackend) : new ServerBackend(""));
async function call<T>(method: string, path: string): Promise<T> {
  const srv = server();
  const r = await fetch(srv.base + path, { method, headers: srv.headers() });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail ?? r.statusText);
  return r.json() as Promise<T>;
}
const remember = (id: string | null) => { try { if (id) localStorage.setItem(KEY, id); else localStorage.removeItem(KEY); } catch { /* private mode */ } };

export function useChat(): ChatState {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);
}
/** Called when the advisor saved a report during a chat. */
export function onChatReport(f: (id: number) => void) { reportSubs.add(f); return () => { reportSubs.delete(f); }; }

export async function checkChatStatus() {
  try { set({ status: await call("GET", "/api/chat/status") }); } catch { set({ status: { available: false, reason: "Server not reachable" } }); }
}
export async function loadChats() {
  try { set({ chats: await call<ChatMeta[]>("GET", "/api/chats") }); } catch { /* keep the old list */ }
}

/** Open a saved chat. If the advisor is still working on it (started earlier, page closed since), follow it until it finishes. */
export async function openChat(id: string) {
  window.clearInterval(poll);
  const my = ++live;
  try {
    const c = await call<{ status: string; messages: Msg[]; updated_at: string }>("GET", `/api/chats/${id}`);
    if (my !== live) return;
    const running = c.status === "running";
    set({ chatId: id, msgs: c.messages, busy: running, started: running ? sqlTime(c.updated_at)?.getTime() ?? Date.now() : null });
    remember(id);
    if (running) {
      poll = window.setInterval(async () => {
        try {
          const n = await call<{ status: string; messages: Msg[] }>("GET", `/api/chats/${id}`);
          if (my !== live) return window.clearInterval(poll);
          const seen = new Set(state.msgs.map((m) => m.report).filter((x) => x != null));
          n.messages.forEach((m) => { if (m.report != null && !seen.has(m.report)) reportSubs.forEach((f) => f(m.report!)); });
          set({ msgs: n.messages, busy: n.status === "running", started: n.status === "running" ? state.started : null });
          if (n.status !== "running") { window.clearInterval(poll); loadChats(); }
        } catch { /* try again on the next tick */ }
      }, 2000);
    }
  } catch {
    if (my === live) newChat();           // deleted meanwhile
  }
}

/** Start with an empty chat (the old one stays in the list). */
export function newChat() {
  window.clearInterval(poll);
  live++;
  set({ chatId: null, msgs: [], busy: false, started: null });
  remember(null);
}
export async function deleteChat(id: string) {
  await call("DELETE", `/api/chats/${id}`).catch(() => undefined);
  if (state.chatId === id) newChat();
  await loadChats();
}
export function stopChat() {
  if (state.chatId) call("POST", `/api/chats/${state.chatId}/stop`).catch(() => undefined);
}

/** First load: the chat list, and the chat that was open last time. */
let booted = false;
export async function bootChats() {
  if (booted) return;
  booted = true;
  await loadChats();
  let last: string | null = null;
  try { last = localStorage.getItem(KEY); } catch { /* private mode */ }
  if (last && state.chatId == null && !state.msgs.length && state.chats.some((c) => c.id === last)) await openChat(last);
}

/** `context` tells the advisor what the user is looking at (e.g. "the NVDA stock page"). */
export async function sendChat(text: string, mode: ChatMode, context?: string) {
  const message = text.trim();
  if (!message || state.busy) return;
  window.clearInterval(poll);
  const my = ++live;
  const mine = () => my === live;
  set({ busy: true, started: Date.now(), msgs: [...state.msgs, { role: "user", text: message }] });
  const srv = server();
  let finished = false;
  try {
    const r = await fetch(srv.base + "/api/chat", {
      method: "POST", headers: srv.headers(true),
      body: JSON.stringify({ message, chat_id: state.chatId, mode, context: context || undefined }),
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
        if (ev.type === "report") reportSubs.forEach((f) => f(ev.id));
        if (ev.type === "done") finished = true;
        if (!mine()) continue;                    // the user opened another chat: this one keeps running on the server
        if (ev.type === "chat") { set({ chatId: ev.chat_id }); remember(ev.chat_id); loadChats(); }
        else if (ev.type === "text") push({ role: "assistant", text: ev.text, by: ev.by ?? null });
        else if (ev.type === "tool") push({ role: "tool", text: ev.label });
        else if (ev.type === "report") push({ role: "tool", text: "Report saved", report: ev.id });
        else if (ev.type === "error") { push({ role: "assistant", text: `Error: ${ev.message}` }); if (ev.auth) void checkChatStatus(); }   // a sign-in that expired: the Connect card
      }
    }
  } catch (e) {
    if (mine()) push({ role: "assistant", text: `Error: ${(e as Error).message}` });
    finished = true;
  } finally {
    if (mine()) {
      // The connection dropped mid-answer: the run is still going on the server, so follow the saved chat.
      if (!finished && state.chatId) openChat(state.chatId);
      else set({ busy: false, started: null });
    }
    loadChats();
  }
}
