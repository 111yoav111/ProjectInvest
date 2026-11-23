// An explanation behind a small ⓘ (phone): the screen shows the numbers and pictures, the words open on a tap.
// Made of spans, so it can sit inside a heading. Elsewhere (a browser on a PC) the text shows as before.
import { useState, type ReactNode } from "react";
import { phoneUi } from "../device";

export function Info({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!phoneUi()) return <span className="sub info-pc">{children}</span>;
  return (
    <>
      <button type="button" className={`info-btn ${open ? "on" : ""}`} onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
              aria-label={open ? "Hide the explanation" : "What is this?"} aria-expanded={open}>i</button>
      {open && <span className="info-text" role="note">{children}</span>}
    </>
  );
}
