// Quick questions from any page (PC): a side panel on wide screens, a floating
// button + drawer on narrower ones. Same conversation as the Advisor tab.
import { lazy, Suspense, useEffect, useState } from "react";
import { useChat } from "../chatStore";

// The chat (and the AI connect screen it may show) loads when the panel first opens, not with the app.
const ChatBox = lazy(() => import("./ChatBox").then((m) => ({ default: m.ChatBox })));

const KEY = "pi.quickAsk";
const saved = (): boolean | null => { try { const v = localStorage.getItem(KEY); return v == null ? null : v === "1"; } catch { return null; } };

export function useWide(min = 1500): boolean {
  const q = `(min-width: ${min}px)`;
  const [wide, setWide] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const f = () => setWide(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, [q]);
  return wide;
}

/** Wide screens: the panel is open unless the user closed it (remembered).
 *  Narrower screens: a button; the drawer opens only when asked. */
export function useDockOpen(wide: boolean): [boolean, (v: boolean) => void] {
  const [pinned, setPinned] = useState<boolean>(() => saved() ?? true);
  const [drawer, setDrawer] = useState(false);
  const set = (v: boolean) => {
    if (!wide) return setDrawer(v);
    setPinned(v);
    try { localStorage.setItem(KEY, v ? "1" : "0"); } catch { /* private mode */ }
  };
  return [wide ? pinned : drawer, set];
}

export function QuickAsk({ wide, open, onToggle, ticker, sector, onOpenAdvisor, onOpenReport }: {
  wide: boolean; open: boolean; onToggle: (v: boolean) => void; ticker: string | null; sector: string | null;
  onOpenAdvisor: () => void; onOpenReport: (id: number) => void;
}) {
  const chat = useChat();
  const shown = open;
  const toggle = onToggle;

  const chips = ticker
    ? [`Is ${ticker} a buy right now?`, `Why did ${ticker} move today?`, `Main risks for ${ticker}?`, `When does ${ticker} report earnings?`]
    : sector
      ? [`What is driving ${sector} right now?`, `Am I too heavy in ${sector}?`]
      : ["What needs my attention today?", "What moved my portfolio today?", "Where am I too concentrated?", "Any earnings this week in my holdings?"];
  const context = ticker ? `the ${ticker} stock page` : sector ? `the ${sector} sector page` : undefined;

  if (!shown) {
    return (
      <button className={`ask-fab ${chat.busy ? "busy" : ""}`} onClick={() => toggle(true)} aria-label="Open quick ask">
        <span aria-hidden>✦</span> Ask{chat.busy ? "…" : ""}
      </button>
    );
  }
  return (
    <aside className={`dock ${wide ? "" : "drawer"}`} aria-label="Quick ask">
      <div className="dock-head">
        <div>
          <h2>Quick ask</h2>
          <p className="sub">Short answers with live data{ticker ? ` · about ${ticker}` : ""} · saved under Advisor → Chats</p>
        </div>
        <button className="btn sm ghost" onClick={onOpenAdvisor} title="Full scans, reports and the same chat">Advisor ↗</button>
        <button className="btn sm ghost" onClick={() => toggle(false)} aria-label="Close quick ask">✕</button>
      </div>
      <Suspense fallback={<div className="skeleton chat-sk" />}>
        <ChatBox mode="quick" compact context={context} chips={chips} onOpenReport={onOpenReport}
                 placeholder={ticker ? `Ask about ${ticker}…` : "Ask a quick question…"} />
      </Suspense>
      <p className="dock-foot muted">Runs Claude Code on this PC. For a full 8-area scan with a report, ask “full scan” or use the Advisor tab. Not financial advice.</p>
    </aside>
  );
}
