// Settings card for the optional night-session prices (local/alpaca.ts, backend/invest/alpaca.py). Off until the
// user pastes their own free Alpaca key; the app works the same without it.
import { useId, useState } from "react";
import { api } from "../api";

type Src = { alpaca_key_id?: string; alpaca_secret?: string };

export function NightPrices({ src, setSrc, save }: { src: Src; setSrc: (p: Src) => void; save: () => Promise<void> }) {
  const f = useId();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function test() {
    setBusy(true); setMsg(null);
    try { await save(); const r = await api.alpacaCheck!(); setMsg({ ok: r.ok, text: r.message }); }   // always set on the `api` forwarder
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    finally { setBusy(false); }
  }
  const on = !!(src.alpaca_key_id?.trim() && src.alpaca_secret?.trim());
  return (
    <div className="card">
      <h2>Night prices (optional)</h2>
      <p className="muted">Nasdaq and NYSE Arca now trade 21:00–04:00 New York. Yahoo has no prices for that yet. With a free
        Alpaca key, the app shows night-session prices from Alpaca when Yahoo has none. Without it, everything works as before.</p>
      <p className="muted small">Make a free paper-trading account at alpaca.markets with an email you can read, then copy the
        key ID and secret from its API keys page. Night trades there can be up to 15 minutes late; when there is no trade, the
        middle of the bid and ask is shown, marked as an estimate. The key stays in this app's settings and goes only to Alpaca.</p>
      <div className="row">
        <div className="field"><label htmlFor={`${f}-id`}>Alpaca key ID</label>
          <input id={`${f}-id`} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={src.alpaca_key_id ?? ""}
                 onChange={(e) => setSrc({ alpaca_key_id: e.target.value.trim() })} /></div>
        <div className="field"><label htmlFor={`${f}-sec`}>Alpaca secret</label>
          <input id={`${f}-sec`} type="password" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={src.alpaca_secret ?? ""}
                 onChange={(e) => setSrc({ alpaca_secret: e.target.value.trim() })} /></div>
      </div>
      <div className="row" style={{ alignItems: "center", gap: 8 }}>
        <button className="btn" disabled={busy || !on} onClick={test}>{busy ? "Testing…" : "Save and test"}</button>
        {on && <button className="btn ghost" disabled={busy} onClick={() => { setSrc({ alpaca_key_id: "", alpaca_secret: "" }); setMsg(null); }}>Remove key</button>}
        {msg && <span className={msg.ok ? "pos small" : "neg small"} role="status">{msg.text}</span>}
      </div>
    </div>
  );
}
