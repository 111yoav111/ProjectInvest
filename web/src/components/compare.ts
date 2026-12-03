// Two reports' areas lined up for the compare view (CompareView.tsx, PC): one row per area id, in the first report's
// order then the second's extras, each side with its signal and how many bull and bear facts it holds. Pure.
import type { ReportBody } from "../api";
import { deriveGraph, type Sig } from "./reportGraph";

export type Side = { signal: Sig; bull: number; bear: number; facts: number } | null;
export type AreaRow = { id: string; title: string; a: Side; b: Side };

function sides(body: ReportBody): Map<string, { title: string; side: Side }> {
  const g = deriveGraph(body);
  const out = new Map<string, { title: string; side: Side }>();
  for (const n of g.nodes) if (n.kind === "area") out.set(n.id, { title: n.sectionTitle ?? n.label, side: { signal: n.signal, bull: 0, bear: 0, facts: 0 } });
  for (const n of g.nodes) {
    if (n.kind !== "fact" || n.status === "removed" || !n.section) continue;
    const s = out.get(n.section)?.side;
    if (!s) continue;
    s.facts++;
    if (n.signal === "bull") s.bull++;
    if (n.signal === "bear") s.bear++;
  }
  return out;
}

export function compareAreas(a: ReportBody, b: ReportBody): AreaRow[] {
  const A = sides(a), B = sides(b);
  const ids = [...A.keys(), ...[...B.keys()].filter((k) => !A.has(k))];
  return ids.map((id) => ({ id, title: (A.get(id) ?? B.get(id))!.title, a: A.get(id)?.side ?? null, b: B.get(id)?.side ?? null }));
}

/** Which side an area favours: the one whose signal ranks higher (bull > neutral > bear), else none. */
export function leader(r: AreaRow): "a" | "b" | null {
  const rank = (s: Side) => (!s || s.signal === "none" ? null : s.signal === "bull" ? 2 : s.signal === "neutral" ? 1 : 0);
  const x = rank(r.a), y = rank(r.b);
  return x == null || y == null || x === y ? null : x > y ? "a" : "b";
}
