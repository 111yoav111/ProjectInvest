import { useCallback, useEffect, useState } from "react";
import { api, type Report, type ReportMeta, type Settings } from "../api";
import { onChatReport } from "../chatStore";
import { ChatBox } from "../components/ChatBox";
import { ReportView } from "../components/ReportView";

const QUICK = [
  "Analyze my portfolio: what needs my attention?",
  "What should I buy now for the long term?",
  "Find quality stocks that dipped recently",
  "Full scan: NVDA",
];

export function Advisor({ settings, initialQuestion = "", openReport = null }: { settings: Settings; initialQuestion?: string; openReport?: number | null }) {
  const [list, setList] = useState<ReportMeta[]>([]);
  const [sel, setSel] = useState<Report | null>(null);
  const [view, setView] = useState<"chat" | "report">("chat");
  const loadList = useCallback(() => api.reports().then(setList).catch(() => {}), []);
  const open = useCallback(async (id: number) => {
    try { setSel(await api.report(id)); setView("report"); } catch { /* deleted meanwhile */ }
  }, []);
  useEffect(() => { loadList(); }, [loadList]);
  useEffect(() => { if (openReport != null) open(openReport); }, [openReport, open]);
  // A report saved by the chat (here or in the quick-ask panel) shows up at once.
  useEffect(() => onChatReport((id) => { loadList(); open(id); }), [loadList, open]);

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
          !settings.agent.web_chat
            ? <div className="empty"><h2>Web chat is off</h2><p>Turn it on in Settings, or use <code>/invest</code> in Claude Code.</p></div>
            : (
              <>
                <div className="card-head">
                  <div><h2>Ask the advisor</h2><p className="sub" style={{ margin: 0 }}>Runs Claude Code on this machine with live data. Full scans take a few minutes and save a report.</p></div>
                </div>
                <ChatBox mode="full" chips={QUICK} initial={initialQuestion} onOpenReport={open} placeholder="e.g. Should I add to AMD now, or wait?" />
              </>
            )
        )}
      </div>
    </div>
  );
}

