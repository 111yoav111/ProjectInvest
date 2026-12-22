// One picture of the advisor: the question, the answer in one line, the drawing, and a line that explains whatever is
// touched. Used in chat answers (by its saved id) and at the top of reports.
import { useEffect, useMemo, useRef, useState } from "react";
import { getBackend, ServerBackend } from "../api";
import { extLink, hostOf, safeUrl } from "../safe";
import { DRAW } from "./drawings";
import { asScene, type Scene } from "./scene";
import "./pictures.css";

const HINT: Record<Scene["kind"], string> = {
  race: "Touch a lane to see how it was decided.", hill: "Touch a flag to see what it means.", push: "Touch a push to see what it is.",
  money: "Touch a stream to see where it goes.", deals: "Touch a dot to see why it is there.", tug: "Touch a rope to see its pull.",
  market: "Touch a rope to see its pull.", hundred: "Touch a coin to see what it is.", insiders: "Touch a side of the scale.", clock: "Touch an hour.",
};

export function PictureView({ scene: s }: { scene: Scene }) {
  const [say, setSay] = useState<{ id: string; text: string } | null>(null);
  const [w, setW] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => setSay(null), [s]);
  const Draw = DRAW[s.kind] as (p: { s: Scene; w: number; sel: string | null; pick: (id: string, text: string) => void }) => React.ReactNode;
  const pick = useMemo(() => (id: string, text: string) => setSay({ id, text }), []);
  const src = s.sources.filter((u, i, all) => safeUrl(u) && all.findIndex((x) => hostOf(x) === hostOf(u)) === i);
  return (
    <figure className={`pic pic-${s.kind}`}>
      <figcaption><span className="pic-q">{s.title}</span><strong className="pic-a">{s.answer}</strong></figcaption>
      <div className="pic-stage" ref={box}>{w > 0 && <Draw s={s} w={w} sel={say?.id ?? null} pick={pick} />}</div>
      <p className={`pic-say${say ? " on" : ""}`} aria-live="polite">{say?.text ?? HINT[s.kind]}</p>
      <div className="pic-foot">
        {s.notes.length > 0 && <details><summary>Good to know</summary><ul>{s.notes.map((n, i) => <li key={i}>{n}</li>)}</ul></details>}
        <span>{s.as_of ? `Data: ${s.as_of}` : ""}{src.slice(0, 2).map((u) => <a key={u} {...extLink(u)}> · {hostOf(u)} ↗</a>)}</span>
      </div>
    </figure>
  );
}

const seen = new Map<string, Scene>();
/** A picture by its address on the server (a saved one, or a comparison drawn now). */
export function PictureFrom({ path }: { path: string }) {
  const [s, setS] = useState<Scene | null>(seen.get(path) ?? null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    setErr(null);
    const hit = seen.get(path) ?? null;
    setS(hit);
    if (hit) return;
    const b = getBackend();
    (b instanceof ServerBackend ? b : new ServerBackend("")).req<unknown>("GET", path).then((x) => {
      const got = asScene(x);
      if (got && path.startsWith("/api/pictures/")) seen.set(path, got);       // a saved picture never changes
      if (on) { if (got) setS(got); else setErr("This picture cannot be shown."); }
    }).catch((e) => on && setErr(String((e as Error).message || e)));
    return () => { on = false; };
  }, [path]);
  if (err) return <p className="muted small pic-err">Picture: {err}</p>;
  return s ? <PictureView scene={s} /> : <div className="skeleton pic-sk" aria-label="Loading the picture" />;
}
export const SavedPicture = ({ id }: { id: number }) => <PictureFrom path={`/api/pictures/${id}`} />;
