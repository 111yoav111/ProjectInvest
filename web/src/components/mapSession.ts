// Map sessions: the advisor guides the user through a report's map (ReportMap.tsx) and grows it on request.
// - The page sends the map's state with each question, compactly (`mapContext`): each part (head, nodes, links) is
//   sent again only when it changed since the last message (like chart/session.ts `chartContext`).
// - The advisor answers in plain text plus one ```map block of short commands (`parseMapAnswer`). Every line is
//   checked against the map on screen (`parseMapCommand`): unknown or malformed lines are dropped, never guessed.
// The language is documented in the MAP brief (backend/invest/chat.py): change both together (and the tests).
import type { Report } from "../api";
import type { MapGraph } from "./reportGraph";

export type MapCmd =
  | { k: "highlight"; ids: string[] }
  | { k: "focus"; id: string }
  | { k: "add"; parent: string; signal: "bull" | "bear" | "neutral"; weight: number; label: string; text: string; url: string; date: string }
  | { k: "link"; from: string; to: string; why: string }
  | { k: "remove"; id: string };

/** What a command may name: every id on the map, the areas (an add's parent), the facts added in chat (remove). */
export type Known = { ids: ReadonlySet<string>; areas: ReadonlySet<string>; chat: ReadonlySet<string> };

export const LIMITS = { line: 700, cmds: 20, highlight: 12, add: 3, link: 4, label: 32, text: 280, why: 140, url: 500 };
const SIGS = new Set(["bull", "bear", "neutral"]);
const ID = /^[A-Za-z][\w-]{0,40}(\.\d{1,4})?$/;

/** Untrusted text (from the model, which read the web): one line, no control characters, no tags. React escapes it
 *  again on screen; this keeps it from looking like markup in the export or the next <map>. */
export const cleanText = (s: string, n: number) =>
  s.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").replace(/</g, "\u2039").replace(/>/g, "\u203a").replace(/\s+/g, " ").trim().slice(0, n);

/** Words of one line; "quoted text" is one word (an unclosed quote makes the line malformed). */
function words(line: string): string[] | null {
  if ((line.match(/"/g)?.length ?? 0) % 2) return null;
  const out: string[] = [];
  for (const m of line.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]);
  return out;
}

/** An http(s) link with a host and nothing hidden in it, else null. */
export function httpUrl(s: string | undefined): string | null {
  if (!s || s.length > LIMITS.url || /[\s"'<>\\]/.test(s) || !/^https?:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname.includes(".") && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

/** A real calendar day, YYYY-MM-DD, from 1900 to tomorrow (a source is never dated in the future). */
export function isoDay(s: string | undefined, now = Date.now()): string | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00Z`);
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== s) return null;
  return Number(s.slice(0, 4)) >= 1900 && t <= now + 2 * 86400_000 ? s : null;
}

const known = (k: Known, id: string | undefined): id is string => !!id && ID.test(id) && k.ids.has(id);

/** One command line -> a command, or null (anything unknown, malformed, too long or naming an id not on the map). */
export function parseMapCommand(line: string, k: Known, now = Date.now()): MapCmd | null {
  if (line.length > LIMITS.line) return null;
  const w = words(line.trim());
  if (!w) return null;
  const cmd = w.shift()?.toLowerCase();
  switch (cmd) {
    case "highlight": {
      if (!w.length || w.length > LIMITS.highlight || !w.every((id) => known(k, id))) return null;
      return { k: "highlight", ids: [...new Set(w)] };
    }
    case "focus": return w.length === 1 && known(k, w[0]) ? { k: "focus", id: w[0] } : null;
    case "add": {
      if (w.length !== 7) return null;
      const [parent, sig, wt, label, text, url, date] = w;
      const u = httpUrl(url), d = isoDay(date, now), lab = cleanText(label, LIMITS.label + 1), txt = cleanText(text, LIMITS.text + 1);
      if (!k.areas.has(parent) || !SIGS.has(sig) || !/^[123]$/.test(wt) || !u || !d) return null;
      if (!txt || txt.length > LIMITS.text || lab.length > LIMITS.label) return null;
      return { k: "add", parent, signal: sig as "bull" | "bear" | "neutral", weight: Number(wt), label: lab, text: txt, url: u, date: d };
    }
    case "link": {
      if (w.length < 2 || w.length > 3) return null;
      const [from, to, why = ""] = w;
      // links join areas and facts (the verdict already joins every area)
      if (!known(k, from) || !known(k, to) || from === to || from === "verdict" || to === "verdict") return null;
      const y = cleanText(why, LIMITS.why + 1);
      return y.length > LIMITS.why ? null : { k: "link", from, to, why: y };
    }
    case "remove": return w.length === 1 && known(k, w[0]) && k.chat.has(w[0]) ? { k: "remove", id: w[0] } : null;
    default: return null;
  }
}

/** An answer -> its text (without the map blocks) and its commands, in order, within the per-answer limits. */
export function parseMapAnswer(answer: string, k: Known, now = Date.now()): { text: string; cmds: MapCmd[] } {
  const cmds: MapCmd[] = [];
  const count = { add: 0, link: 0 };
  const text = answer.replace(/```map[^\n]*\n([\s\S]*?)(```|$)/g, (_, body: string) => {
    for (const line of body.split("\n")) {
      const c = line.trim() && !line.trim().startsWith("#") ? parseMapCommand(line, k, now) : null;
      if (!c || cmds.length >= LIMITS.cmds) continue;
      if (c.k === "add" || c.k === "link") { if (count[c.k] >= LIMITS[c.k]) continue; count[c.k]++; }
      cmds.push(c);
    }
    return "";
  }).replace(/\n{3,}/g, "\n\n").trim();
  return { text, cmds };
}

/** The question the user typed (the <map> block taken off). */
export const mapQuestionOf = (message: string) => message.replace(/^<map>[\s\S]*?<\/map>\s*/, "");

/** What the map holds, for the advisor: ids, signals, labels and short text (no positions, no sources). */
export type MapState = {
  title: string; verdict: string;
  nodes: { id: string; kind: string; signal: string; weight: number; label: string; text: string; added: boolean }[];
  links: { from: string; to: string; why?: string }[];
  selected: string | null;
};

export function mapState(g: MapGraph, report: Report, selected: string | null): MapState {
  const b = report.body, op = b.ai_opinion;
  return {
    title: report.title,
    verdict: [op?.stance ? `stance ${op.stance}` : "", b.summary ?? ""].filter(Boolean).join(" · "),
    nodes: g.nodes.filter((n) => n.kind === "area" || n.kind === "fact")
      .map((n) => ({ id: n.id, kind: n.kind, signal: n.kind === "area" ? n.raw ?? n.signal : n.signal, weight: n.weight, label: n.label,
                     text: n.text, added: n.status === "added" })),
    links: g.edges.filter((e) => e.kind === "link").map((e) => ({ from: e.from, to: e.to, why: e.why })),
    selected,
  };
}

export type Sent = Record<string, string>;
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The advisor's answers in a saved chat. */
export const answers = (msgs: { role: string; text: string }[]) => msgs.filter((m) => m.role === "assistant").map((m) => m.text);
/** The answers that came since the last look (`seen` of them then); none on the first look (null): old ones are not acted on again. */
export const newAnswers = (msgs: { role: string; text: string }[], seen: number | null): string[] => (seen == null ? [] : answers(msgs).slice(seen));

/** Most the nodes may take: the whole message is at most 24,000 characters on the server (the question 4,000, the links about 5,000). */
const MAX_NODES = 13000;
/** The <map> block sent with a question, and what the advisor has after it. */
export function mapContext(s: MapState, sent: Sent): { text: string; sent: Sent } {
  const next: Sent = {};
  const L: string[] = [];
  const part = (key: string, label: string, body: string) => {
    next[key] = body;
    L.push(sent[key] === body ? `${label}: unchanged` : `${label}:${body.includes("\n") ? "\n" : " "}${body}`);
  };
  part("head", "report", `${short(s.title, 120)}\nverdict: ${short(s.verdict, 400)}`);
  const nodes = (max: number) => s.nodes.map((n) =>
    `${n.kind === "area" ? "" : "  "}${n.id} [${n.signal} w${n.weight}] ${short(n.label, 40)}${max && n.text && n.text !== n.label ? `: ${short(n.text, max)}` : ""}${n.added ? " (added in chat, not fact-checked)" : ""}`).join("\n");
  // a big map: shorter facts, so that the question always fits
  const fits = [160, 100, 60, 0].map(nodes);
  part("nodes", "nodes (id [signal wN] label: text)", fits.find((x) => x.length <= MAX_NODES) ?? fits[3]);
  part("links", "links", s.links.length ? s.links.map((l) => `${l.from} → ${l.to}${l.why ? ` (${short(l.why, 80)})` : ""}`).join("; ") : "none");
  const sel = s.selected ? s.nodes.find((n) => n.id === s.selected) : undefined;
  L.push(`selected: ${sel ? `${sel.id} (${short(sel.label, 40)})` : s.selected === "verdict" ? "verdict" : "none"}`);
  // Node text comes from the web through the report: it can never close the <map> block or open a tag of its own.
  const body = L.join("\n").replace(/</g, "\u2039").replace(/>/g, "\u203a").replace(/```/g, "'''");
  return { text: `<map>\n${body}\n</map>`, sent: next };
}

/** What the map knows, for the parser. */
export function knownOf(g: MapGraph): Known {
  const ids = new Set<string>(), areas = new Set<string>(), chat = new Set<string>();
  for (const n of g.nodes) {
    if (n.kind === "source") continue;
    ids.add(n.id);
    if (n.kind === "area" && n.status !== "added") areas.add(n.id);
    if (n.kind === "fact" && n.status === "added") chat.add(n.id);
  }
  return { ids, areas, chat };
}
