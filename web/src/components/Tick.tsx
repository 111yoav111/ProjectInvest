// A price that a refresh just changed tints for 600 ms: green tint when it went up, red when down
// (background only, no movement; none with reduced motion). The first value shown never tints.
import { useState, type ReactNode } from "react";

export function Tick({ value, children }: { value: number | null | undefined; children: ReactNode }) {
  const [prev, setPrev] = useState(value);
  const [flash, setFlash] = useState<{ dir: "up" | "down" | null; n: number }>({ dir: null, n: 0 });
  if (value !== prev) {                       // React's "value from the previous render" pattern: no effect, no extra paint
    setPrev(value);
    if (value != null && prev != null) setFlash((f) => ({ dir: value > prev ? "up" : "down", n: f.n + 1 }));
  }
  return <span key={flash.n} className={flash.dir ? `tick tick-${flash.dir}` : undefined}>{children}</span>;
}
