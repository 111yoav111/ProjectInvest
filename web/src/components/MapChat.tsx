// The map chat (PC): a quick advisor beside a report's map. It answers from the map, lights the nodes it talks
// about, and, when the user asks, digs in and adds facts (with a source URL and date) that are saved into the report
// as "added in chat, not fact-checked". Each question carries the map's state (mapSession.ts `mapContext`); the
// answer's ```map block is checked line by line (`parseMapAnswer`) before anything touches the map or the report.
// The session is a saved chat (mode "map"), one per report.
import { Fragment, useEffect, useRef, useState, type RefObject } from "react";
import { errorText, getBackend, ServerBackend, type Report, type ReportBody } from "../api";
import type { MapHandle } from "./ReportMap";
import type { MapNode } from "./reportGraph";
import { answers, knownOf, mapContext, mapQuestionOf, mapState, newAnswers, parseMapAnswer, type MapCmd, type Sent } from "./mapSession";
import { byLine } from "../chatStore";
import { RichText } from "./richText";
import { useStickToBottom } from "./stickToBottom";

type Msg = { role: "user" | "assistant" | "tool"; text: string; by?: string | null; local?: boolean };     // local: a note of this page, not saved
const keyOf = (id: number) => `pi_map_session_${id}`;
const load = (id: number) => { try { return localStorage.getItem(keyOf(id)); } catch { return null; } };
const save = (id: number, v: string | null) => { try { if (v) localStorage.setItem(keyOf(id), v); else localStorage.removeItem(keyOf(id)); } catch { /* private mode */ } };
class HttpError extends Error { constructor(readonly status: number, msg: string) { super(msg); } }

const verdictWord = (b: ReportBody) => {
  const s = (b.ai_opinion?.stance ?? "").split(/[·,;:(]/)[0].trim();
  return s && s.length <= 24 ? s : "";
};

export function MapChat({ report, map, selected, askNow, onBody }: {
  report: Report; map: RefObject<MapHandle | null>; selected: MapNode | null;
  askNow: { q: string; id: number } | null;
  /** The report body after facts were added or removed (saved on the server). */
  onBody: (b: ReportBody) => void;
}) {
  const server = getBackend() instanceof ServerBackend ? (getBackend() as ServerBackend) : new ServerBackend("");
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<string[]>([]);     // ids the last answer added (offered to keep)
  const [input, setInput] = useState("");
  const [status, setStatus] = useState<{ available: boolean; reason?: string } | null>(null);
  const chatId = useRef<string | null>(load(report.id));
  const sent = useRef<Sent>({});
  const abort = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);

  const call = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await fetch(server.base + path, { method, headers: server.headers(body !== undefined), body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new HttpError(r.status, await errorText(r));
    return r.json() as Promise<T>;
  };
  const note = (text: string) => setMsgs((m) => [...m, { role: "tool", text, local: true }]);

  useEffect(() => { call<{ available: boolean; reason?: string }>("GET", "/api/chat/status").then(setStatus).catch(() => setStatus({ available: false, reason: "Server not reachable" })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Reopen this report's session (its facts are already in the report: nothing is replayed onto the map). An answer
  // still running (the page was reloaded meanwhile) is followed, and what arrives from now on acts on the map.
  useEffect(() => {
    const id = chatId.current;
    if (!id) return;
    let alive = true, timer = 0, misses = 0, seen: number | null = null;
    const sync = (): Promise<void> => call<{ status: string; messages: Msg[] }>("GET", `/api/chats/${id}`).then(async (c) => {
      if (!alive) return;
      misses = 0;
      const running = c.status === "running", fresh = newAnswers(c.messages, seen);
      seen = answers(c.messages).length;
      setMsgs((m) => [...(running ? c.messages : c.messages.filter((x) => x.role !== "tool")), ...m.filter((x) => x.local)]);
      setBusy(running);
      for (const t of fresh) if (alive && map.current) await apply(parseMapAnswer(t, knownOf(map.current.graph())).cmds);
      if (running && alive) timer = window.setTimeout(sync, 2500);
    }).catch((e) => {
      if (!alive) return;
      if (e instanceof HttpError && e.status === 404) { save(report.id, null); chatId.current = null; setBusy(false); return; }
      if (++misses < 8) timer = window.setTimeout(sync, 2500 * misses);     // a network hiccup: try again
      else setBusy(false);
    });
    sync();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [report.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useStickToBottom(log, msgs.filter((m) => m.role === "user").length, [msgs, busy]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { if (askNow) send(askNow.q); }, [askNow]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Carries out an answer's checked commands: light and move on the map, save added facts, remove chat facts. */
  async function apply(cmds: MapCmd[]) {
    const h = map.current;
    if (!h || !cmds.length) return;
    let lit: string[] = [];
    for (const c of cmds) {
      if (c.k === "highlight") { lit = c.ids; h.highlight(c.ids); }
      else if (c.k === "focus") h.focus(c.id);
    }
    const adds = cmds.filter((c): c is Extract<MapCmd, { k: "add" }> => c.k === "add");
    const links = cmds.filter((c): c is Extract<MapCmd, { k: "link" }> => c.k === "link");
    const removes = cmds.filter((c): c is Extract<MapCmd, { k: "remove" }> => c.k === "remove");
    let body: ReportBody | null = null;
    const fresh: string[] = [];
    setAdded([]);
    try {
      for (const a of adds) {
        const r = await call<{ ids: string[]; body: ReportBody }>("POST", `/api/reports/${report.id}/map`, {
          section: a.parent, points: [{ text: a.text, label: a.label, signal: a.signal, weight: a.weight, url: a.url, date: a.date }] });
        body = r.body; fresh.push(...r.ids);
      }
      if (links.length) {
        const areas = knownOf(h.graph()).areas;
        const sec = [links[0].from.split(".")[0], ...areas].find((x) => areas.has(x));
        if (sec) {
          const r = await call<{ body: ReportBody }>("POST", `/api/reports/${report.id}/map`, { section: sec, links: links.map((l) => ({ from: l.from, to: l.to, why: l.why })) });
          body = r.body;
        }
      }
      for (const x of removes) body = (await call<{ body: ReportBody }>("DELETE", `/api/reports/${report.id}/map/${encodeURIComponent(x.id)}`)).body;
    } catch (e) {
      note(`Map not changed: ${(e as Error).message}`);
    }
    if (body) {
      onBody(body);
      if (fresh.length) {
        note(`Added ${fresh.length} fact${fresh.length === 1 ? "" : "s"} to the map (not fact-checked)`);
        setAdded(fresh);
        window.setTimeout(() => { map.current?.highlight([...lit, ...fresh]); }, 80);
      }
      if (removes.length) note(`Removed ${removes.length} chat fact${removes.length === 1 ? "" : "s"}`);
    }
  }

  /** "Keep these": the facts the last answer added are kept for the stock's next scan, which checks them. */
  async function keepAdded() {
    const ids = added;
    setAdded([]);
    let body: ReportBody | null = null;
    try {
      for (const id of ids) body = (await call<{ body: ReportBody }>("PATCH", `/api/reports/${report.id}/map/${encodeURIComponent(id)}`, { keep: true })).body;
      note(`Kept ${ids.length} fact${ids.length === 1 ? "" : "s"}: the next scan checks ${ids.length === 1 ? "it" : "them"} against the source`);
    } catch (e) {
      note(`Not kept: ${(e as Error).message}`);
    }
    if (body) onBody(body);
  }

  async function send(question: string) {
    const q = question.trim();
    const h = map.current;
    if (!q || busy || !h) return;
    const ctx = mapContext(mapState(h.graph(), report, selected?.id ?? null), sent.current);
    setInput(""); setBusy(true);
    setMsgs((m) => [...m, { role: "user", text: q }]);
    const ac = new AbortController();
    abort.current = ac;
    try {
      const r = await fetch(server.base + "/api/chat", {
        method: "POST", headers: server.headers(true), signal: ac.signal,
        body: JSON.stringify({ message: `${ctx.text}\n${q}`, mode: "map", chat_id: chatId.current ?? undefined }),
      });
      if (!r.ok || !r.body) throw new Error(await errorText(r));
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
          if (ev.type === "chat") { chatId.current = ev.chat_id; save(report.id, ev.chat_id); }
          else if (ev.type === "text") {
            setMsgs((m) => [...m, { role: "assistant", text: ev.text, by: ev.by ?? null }]);
            const cur = map.current;
            if (cur) await apply(parseMapAnswer(ev.text, knownOf(cur.graph())).cmds);
          } else if (ev.type === "tool") note(ev.label);
          else if (ev.type === "error") setMsgs((m) => [...m, { role: "assistant", text: `Error: ${ev.message}` }]);
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setMsgs((m) => [...m, { role: "assistant", text: `Error: ${(e as Error).message}` }]);
      sent.current = {};
    } finally {
      setBusy(false);
      abort.current = null;
    }
  }
  const stop = () => { if (chatId.current) call("POST", `/api/chats/${chatId.current}/stop`).catch(() => undefined); abort.current?.abort(); };
  const reset = () => { stop(); save(report.id, null); chatId.current = null; setMsgs([]); sent.current = {}; map.current?.highlight([]); };

  const off = status !== null && !status.available;
  const vw = verdictWord(report.body);
  const chips = report.kind === "portfolio-map" ? [
    "What do my holdings have in common?",
    "Where is my portfolio most exposed?",
    ...(selected && selected.kind === "area" ? [`What links ${selected.label.split(" ")[0]} to the rest?`] : []),
  ] : [
    vw ? `Why is the verdict ${vw}?` : "Why this verdict?",
    "What's the biggest risk?",
    ...(selected && selected.kind !== "verdict" && selected.kind !== "source" ? [`Dig into ${selected.label}`] : []),
  ];
  const known = map.current ? knownOf(map.current.graph()) : { ids: new Set<string>(), areas: new Set<string>(), chat: new Set<string>() };
  const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
  const shown = msgs.filter((m, i) => m.role !== "tool" || i > lastUser || /^(Added|Removed|Map not|Kept|Not kept)/.test(m.text));

  return (
    <div className="mapchat">
      {off && <div className="note">{status?.reason}</div>}
      <div className="mapchat-log" ref={log} aria-live="polite">
        {!msgs.length && <p className="muted small">Ask about this map. The advisor answers from it, lights what it means, and can dig in and add sourced facts.</p>}
        {shown.map((m, i) => m.role === "tool" ? <div key={i} className="msg tool">· {m.text}</div>
          : m.role === "user" ? <div key={i} className="msg user">{mapQuestionOf(m.text)}</div>
          : <Fragment key={i}><div className="msg assistant"><RichText text={parseMapAnswer(m.text, known).text} /></div>
            {(b => b && <div className="small muted" style={{ margin: "-4px 0 8px 4px" }}>{b}</div>)(byLine(shown, i))}</Fragment>)}
        {busy && <div className="msg tool working"><span className="spinner" /> thinking</div>}
        {!busy && added.length > 0 && (
          <button type="button" className="btn sm mapchat-keep" onClick={keepAdded}
                  title="The next scan of this stock checks them against their sources; confirmed ones become normal facts">
            Keep {added.length === 1 ? "this fact" : `these ${added.length} facts`} for the next scan</button>
        )}
        {!busy && <div className="chips">{chips.map((s) => <button key={s} className="chip" disabled={off} onClick={() => send(s)}>{s}</button>)}</div>}
      </div>
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <textarea value={input} rows={2} disabled={off} maxLength={4000} aria-label="Ask about this map"
                  placeholder={selected && selected.kind !== "verdict" ? `Ask about “${selected.label}”…` : "Ask, or say what to add…"}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (e.nativeEvent.isComposing || e.keyCode === 229) return; send(input); } }} />
        {busy ? <button type="button" className="btn" onClick={stop}>Stop</button>
              : <button className="btn primary" disabled={!input.trim() || off}>Ask</button>}
      </form>
      {msgs.length > 0 && !busy && <button className="link small muted mapchat-new" onClick={reset}>New session</button>}
    </div>
  );
}
