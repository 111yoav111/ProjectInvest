// The phone app updates itself: when the app opens (at most every 12 hours) it looks for a newer build on the
// repository's Releases, and this bar offers it. One tap downloads it and opens Android's installer; the app's data
// stays. Phone only.
import { App as CapApp } from "@capacitor/app";
import { useEffect, useRef, useState } from "react";
import { isNative } from "../device";
import { installRelease, newerRelease, type Release } from "../local/updates";

export function UpdateBar() {
  const [r, setR] = useState<Release | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const later = useRef("");                                  // "Later": not again while the app stays open
  useEffect(() => {
    const look = () => { newerRelease(true).then((x) => setR(x && x.tag !== later.current ? x : null)).catch(() => undefined); };
    const t = setTimeout(look, 4000);
    const h = isNative() ? CapApp.addListener("appStateChange", ({ isActive }) => { if (isActive) look(); }) : null;
    return () => { clearTimeout(t); h?.then((x) => x.remove()); };
  }, []);
  if (!r) return null;
  async function update() {
    setBusy(true); setMsg(null);
    try {
      const got = await installRelease(r!, (p) => setMsg(p.total > 0 ? `Downloading… ${Math.round((100 * p.done) / p.total)}%` : "Downloading…"));
      setMsg(got === "allow-first" ? "Allow ProjectInvest to install updates (the switch that just opened), then come back and tap Update again."
        : "Android is asking to install it: tap Update there.");
    } catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); }
  }
  return (
    <div className="note" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", margin: "8px 0" }}>
      <span style={{ flex: 1 }}>ProjectInvest {r.version} is ready{msg ? `: ${msg}` : "."}</span>
      <button className="btn primary sm" disabled={busy} onClick={update}>{busy ? "…" : "Update"}</button>
      <button className="btn ghost sm" onClick={() => { later.current = r.tag; setR(null); }} aria-label="Later">Later</button>
    </div>
  );
}
