// "Tell me under / over a price" for one stock (stock page and Watchlist). The PC's alert check sends each level once,
// as an alert (Settings > Alerts must be on); a phone on its own shows a level as reached here, with no notification.
import { useState } from "react";
import { api, getBackend, type PriceAlert } from "../api";
import { price as fmt } from "../format";

/** Is a level reached: sent by the PC's alert check, or crossed by the price on screen now. */
export function reached(a: PriceAlert | null | undefined, now: number | null | undefined): { below: boolean; above: boolean } {
  return {
    below: !!a?.below && (!!a.below_hit || (now != null && now <= a.below)),
    above: !!a?.above && (!!a.above_hit || (now != null && now >= a.above)),
  };
}

/** The levels in a few characters: "≤ 90 · ≥ 150", a reached one marked. */
export function LevelsText({ a, now, currency }: { a: PriceAlert | null | undefined; now: number | null | undefined; currency: string }) {
  if (!a || (a.below == null && a.above == null)) return null;
  const r = reached(a, now);
  return (
    <span className="levels small">
      {a.below != null && <span className={r.below ? "lv-hit" : "muted"} title={r.below ? "Reached" : "Alert at or under this price"}>≤ {fmt(a.below, currency)}{r.below ? " ✓" : ""}</span>}
      {a.below != null && a.above != null && <span className="muted"> · </span>}
      {a.above != null && <span className={r.above ? "lv-hit" : "muted"} title={r.above ? "Reached" : "Alert at or over this price"}>≥ {fmt(a.above, currency)}{r.above ? " ✓" : ""}</span>}
    </span>
  );
}

const num = (s: string): number | null | "bad" => {
  const t = s.trim().replace(/,/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : "bad";
};

/** The editor: two prices (either may be empty) and, for a watchlist item, its note. */
export function LevelsForm({ ticker, a, currency, note, onSaved, onClose }: {
  ticker: string; a: PriceAlert | null | undefined; currency: string; note?: string | null;
  onSaved: (a: PriceAlert | null, note?: string | null) => void; onClose: () => void;
}) {
  const [below, setBelow] = useState(a?.below != null ? String(a.below) : "");
  const [above, setAbove] = useState(a?.above != null ? String(a.above) : "");
  const [text, setText] = useState(note ?? "");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pc = getBackend().kind === "server";
  async function save() {
    const b = num(below), o = num(above);
    if (b === "bad" || o === "bad") return setErr("Prices must be numbers above 0.");
    if (b != null && o != null && b >= o) return setErr("The 'under' price must be below the 'over' price.");
    setBusy(true); setErr(null);
    try {
      const got = await api.setPriceAlert!(ticker, b, o);
      if (note !== undefined && text.trim() !== (note ?? "")) await api.watchNote!(ticker, text.trim());
      window.dispatchEvent(new Event("pi:levels"));                       // the phone's background check follows
      onSaved(got.below == null && got.above == null ? null : got, note !== undefined ? (text.trim() || null) : undefined);
      onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <form className="levels-form" onSubmit={(e) => { e.preventDefault(); save(); }} onClick={(e) => e.stopPropagation()}>
      <label>Under <input inputMode="decimal" value={below} onChange={(e) => setBelow(e.target.value)} placeholder="—" aria-label={`Alert when ${ticker} is at or under (${currency})`} /></label>
      <label>Over <input inputMode="decimal" value={above} onChange={(e) => setAbove(e.target.value)} placeholder="—" aria-label={`Alert when ${ticker} is at or over (${currency})`} /></label>
      <span className="muted small">{currency}</span>
      {note !== undefined && <label className="levels-note">Note <input value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder="Why you watch it" /></label>}
      <button className="btn sm primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      <button type="button" className="btn sm ghost" onClick={onClose}>Cancel</button>
      {err && <div className="err small" role="alert">{err}</div>}
      <p className="muted small levels-how">{pc ? "Sent once as an alert when reached (Settings › Alerts must be on). Change a price to be told again."
        : "Shown here as reached (✓) when the price gets there, and told once if your stocks' alerts are on (Settings › Notifications). Change a price to be told again."}</p>
    </form>
  );
}
