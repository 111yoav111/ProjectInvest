// The time-range buttons of a chart, plus a box to type any span ("18m", "2 years", "90 days").
import { useState } from "react";
import { normalizeRange } from "../format";

export function RangePicker({ ranges, value, onChange }: { ranges: readonly string[]; value: string; onChange: (r: string) => void }) {
  const custom = !ranges.includes(value);
  const [text, setText] = useState(custom ? value : "");
  const [bad, setBad] = useState(false);
  const apply = () => {
    const r = normalizeRange(text);
    setBad(!r);
    if (r) { onChange(r); setText(r); }
  };
  return (
    <div className="range-pick">
      <div className="seg">
        {ranges.map((r) => <button key={r} type="button" className={value === r ? "on" : ""} aria-pressed={value === r} onClick={() => { setBad(false); setText(""); onChange(r); }}>{r}</button>)}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); apply(); }} className={`range-custom${custom ? " on" : ""}${bad ? " bad" : ""}`}>
        <input value={text} enterKeyHint="go" autoComplete="off" autoCorrect="off" spellCheck={false} aria-invalid={bad} onChange={(e) => { setText(e.target.value); setBad(false); }} onBlur={() => text.trim() && apply()}
               placeholder="18m, 2y…" aria-label="Type a time range, for example 18 months, 2 years or 90 days"
               title={bad ? "Type a number and a unit: 90d, 6w, 18m, 2y (up to 50 years)" : "Any span: 90d, 6w, 18m, 2y"} />
      </form>
    </div>
  );
}
