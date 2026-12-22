import { useCallback, useEffect, useRef, useState } from "react";
import { api, getBackend, type Report, type ReportMeta, type Settings } from "../api";
import { deleteChat, loadChats, newChat, onChatReport, openChat, useChat } from "../chatStore";
import { ChatBox } from "../components/ChatBox";
import { ReportView } from "../components/ReportView";
import { sqlTime } from "../format";

const QUICK = [
  "Analyze my portfolio: what needs my attention?",
  "Which is better: NVDA or AMD?",
  "Find quality stocks that dipped recently",
  "What moved my portfolio today, and why?",
  "Am I too concentrated?",
  "How does AAPL make its money?",
  "Is this a good price for MSFT?",
  "How is the market doing today?",
  "Full scan: NVDA",
];

export function Advisor({ settings, initialQuestion = "", openReport = null }: { settings: Settings; initialQuestion?: string; openReport?: number | null }) {
  const [list, setList] = useState<ReportMeta[]>([]);
  const [sel, setSel] = useState<Report | null>(null);
  const [view, setView] = useState<"chat" | "report">("chat");
  const chat = useChat();
  useEffect(() => { loadChats(); }, []);
  const when = (t: string) => {
    const d = sqlTime(t), now = new Date();
    if (!d) return t;
    return d.toDateString() === now.toDateString() ? d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };
  const [building, setBuilding] = useState(false);
  const [mapErr, setMapErr] = useState<string | null>(null);
  const loadList = useCallback(() => api.reports().then(setList).catch(() => {}), []);
  const opening = useRef(0);                   // the last report asked for: a slower earlier answer never replaces it
  const open = useCallback(async (id: number) => {
    const my = ++opening.current;
    try { const r = await api.report(id); if (my === opening.current) { setSel(r); setView("report"); } } catch { /* deleted meanwhile */ }
  }, []);
  useEffect(() => { loadList(); }, [loadList]);
  const portfolioMap = async () => {
    setBuilding(true); setMapErr(null);
    try { const { id } = await api.portfolioMap!(); await loadList(); await open(id); }
    catch (e) { setMapErr(String((e as Error).message || e)); }
    finally { setBuilding(false); }
  };
  useEffect(() => { if (openReport != null) open(openReport); }, [openReport, open]);
  // A report saved by the chat (here or in the quick-ask panel) shows up at once.
  useEffect(() => onChatReport((id) => { loadList(); open(id); }), [loadList, open]);

  return (
    <div className="grid" style={{ gridTemplateColumns: "minmax(220px, 300px) minmax(0, 1fr)" }}>
      <div className="stack" style={{ alignSelf: "start" }}>
        <div className="card">
          <div className="card-head"><h2>Chats</h2><button className="btn sm" onClick={() => { newChat(); setView("chat"); }}>+ New chat</button></div>
          {chat.chats.length === 0 ? <p className="muted small">Your questions appear here as soon as you send them, so you can come back to any of them.</p> : (
            <div className="report-list chat-list">
              {chat.chats.map((c) => (
                <div key={c.id} className={`report-item chat-item ${chat.chatId === c.id && view === "chat" ? "on" : ""}`}>
                  <button className="chat-open" onClick={() => { openChat(c.id); setView("chat"); }}>
                    <div className="ttl">{c.title}</div>
                    <div className="meta">
                      {c.status === "running" ? <span className="working-tag"><span className="spinner" /> working…</span> : when(c.updated_at)}
                      {c.mode === "quick" ? " · quick" : ""}{c.messages > 1 ? ` · ${c.messages} messages` : c.status !== "running" && !c.preview ? " · no answer yet" : ""}
                    </div>
                  </button>
                  <button className="btn sm ghost danger" aria-label={`Delete chat: ${c.title}`} title="Delete this chat"
                          onClick={() => { if (confirm("Delete this chat?")) deleteChat(c.id); }}>✕</button>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="card">
          <div className="card-head"><h2>Reports</h2>
            {getBackend().portfolioMap && <button className="btn sm" onClick={portfolioMap} disabled={building}
              title="Your holdings and their latest scans as one map (no AI run)">{building ? "Building…" : "Portfolio map"}</button>}</div>
          {mapErr && <p className="err small">{mapErr}</p>}
          {list.length === 0 ? <p className="muted small">No reports yet. Ask for a full scan here, or run <code>/invest</code> in Claude Code.</p> : (
            <div className="report-list reports-scroll" tabIndex={0} aria-label="Reports">
              {list.map((r) => (
                <button key={r.id} className={`report-item ${sel?.id === r.id && view === "report" ? "on" : ""}`} onClick={() => open(r.id)}>
                  <div className="ttl">{r.title}</div>
                  <div className="meta">{sqlTime(r.created_at)?.toLocaleDateString() ?? r.created_at} · {r.kind === "preopen" ? "pre-open" : r.kind === "portfolio-map" ? "map" : r.kind}{r.tickers.length ? ` · ${r.tickers.slice(0, 4).join(", ")}` : ""}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="card">
        {view === "report" && sel ? (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <button className="btn sm" onClick={() => setView("chat")}>← Back to the chat</button>
              <button className="btn sm ghost danger" onClick={async () => { await api.deleteReport(sel.id); setSel(null); setView("chat"); loadList(); }}>Delete</button>
            </div>
            <ReportView report={sel} />
          </>
        ) : (
          !settings.agent.web_chat
            ? <div className="empty"><h2>Web chat is off</h2><p>Turn it on in Settings, or use <code>/invest</code> in Claude Code.</p></div>
            : (
              <>
                <div className="card-head">
                  <div><h2>{chat.chatId ? chat.chats.find((c) => c.id === chat.chatId)?.title ?? "Chat" : "Ask the advisor"}</h2><p className="sub" style={{ margin: 0 }}>Runs {chat.status?.provider_name ?? "Claude"} on this machine with live data. Full scans take a few minutes and save a report.</p></div>
                </div>
                <ChatBox mode="full" chips={QUICK} initial={initialQuestion} onOpenReport={open} placeholder="e.g. Should I add to AMD now, or wait?" />
              </>
            )
        )}
      </div>
    </div>
  );
}

