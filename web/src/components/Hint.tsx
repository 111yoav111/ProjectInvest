// A short explanation behind a small "i": a tap, a click or Enter opens it in a bubble (a native popover="auto", so a
// tap elsewhere or Esc closes it). Replaces hover-only `title` hints, which never show on a touch screen.
// Made of spans, so it can sit inside a heading, a table header or a tile label.
import { useId, type ReactNode, type SyntheticEvent } from "react";

// Inside a clickable row or a sortable header the tap is for the hint only.
const stop = (e: SyntheticEvent) => e.stopPropagation();

export function Hint({ children, label = "What is this?" }: { children: ReactNode; label?: string }) {
  const id = `hint-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <>
      <button type="button" className="hint-btn" popoverTarget={id} aria-label={label} onClick={stop}>i</button>
      <span id={id} popover="auto" role="tooltip" className="hint-pop" onClick={stop}>{children}</span>
    </>
  );
}
