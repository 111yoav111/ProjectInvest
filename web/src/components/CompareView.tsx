// Two stocks side by side (PC): their areas lined up in one strip, each side's signal and bull / bear facts, and
// both maps below. Clicking an area moves both maps to it. Opened from a scan's report ("Compare with…").
import { useMemo, useRef } from "react";
import { PictureFrom } from "../pictures/PictureView";
import type { Report } from "../api";
import { compareAreas, leader, type Side } from "./compare";
import { ReportMap, type MapHandle } from "./ReportMap";

const GLYPH = { bull: "▲", bear: "▼", neutral: "●", none: "–" } as const;
const tk = (r: Report) => r.tickers[0] ?? r.title;

function Cell({ s, lead }: { s: Side; lead: boolean }) {
  if (!s) return <span className="cmp-cell muted">–</span>;
  return (
    <span className={`cmp-cell${lead ? " lead" : ""}`}>
      <i className={`cmp-sig s-${s.signal}`} aria-hidden>{GLYPH[s.signal]}</i>
      <span className="cmp-n">{s.bull ? <span className="up">{s.bull} bull</span> : null}{s.bear ? <span className="down">{s.bear} bear</span> : null}
        {!s.bull && !s.bear ? <span className="muted">{s.facts ? `${s.facts} neutral` : "no facts"}</span> : null}</span>
    </span>
  );
}

export function CompareView({ left, right, onClose }: { left: Report; right: Report; onClose: () => void }) {
  const rows = useMemo(() => compareAreas(left.body, right.body), [left.body, right.body]);
  const a = useRef<MapHandle>(null), b = useRef<MapHandle>(null);
  const go = (id: string) => { a.current?.focus(id); b.current?.focus(id); };
  const word = (s: Side) => (!s ? "not in this report" : `${s.signal === "none" ? "no signal" : s.signal}, ${s.bull} bullish and ${s.bear} bearish facts`);
  return (
    <div className="cmp">
      <div className="cmp-head">
        <h3><span>{tk(left)}</span> <span className="muted">vs</span> <span>{tk(right)}</span></h3>
        <button type="button" className="btn sm" onClick={onClose}>✕ Close compare</button>
      </div>
      <PictureFrom path={`/api/picture/race?tickers=${encodeURIComponent(`${tk(left)},${tk(right)}`)}`} />
      <div className="cmp-strip" role="table" aria-label={`${tk(left)} and ${tk(right)} by area`}>
        <div className="cmp-row cmp-th" role="row">
          <span role="columnheader">{tk(left)}</span><span role="columnheader">Area</span><span role="columnheader">{tk(right)}</span>
        </div>
        {rows.map((r) => {
          const l = leader(r);
          return (
            <button key={r.id} type="button" className="cmp-row" role="row" onClick={() => go(r.id)}
                    aria-label={`${r.title}: ${tk(left)} ${word(r.a)}; ${tk(right)} ${word(r.b)}. Show on both maps`}>
              <Cell s={r.a} lead={l === "a"} />
              <span className="cmp-area">{r.title}</span>
              <Cell s={r.b} lead={l === "b"} />
            </button>
          );
        })}
      </div>
      <div className="cmp-maps">
        <ReportMap key={`a${left.id}`} ref={a} report={left} />
        <ReportMap key={`b${right.id}`} ref={b} report={right} />
      </div>
      <p className="muted small">Each map shows its own report as saved: dates differ, so compare like with like. Not financial advice.</p>
    </div>
  );
}
