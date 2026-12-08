// Export: a transfer code to paste into Import on the other device (PC <-> phone),
// plus a backup file and a CSV of the holdings.
import { useEffect, useState } from "react";
import { Clipboard } from "@capacitor/clipboard";
import { isNative, phoneUi } from "../device";
import type { Data } from "../local/backend";
import { buildBackup, downloadText, encodeTransfer, holdingsCsv } from "../transfer";
import { Modal } from "./Modals";
import { localDay } from "../format";

/** `onQr`: the PC's "QR code…" button (Move by QR code); the phone has no such button. */
export function ExportModal({ onClose, onQr }: { onClose: () => void; onQr?: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const phone = phoneUi();

  useEffect(() => {
    (async () => {
      try {
        const d = await buildBackup();
        setData(d);
        setCode(await encodeTransfer(d));
      } catch (e) { setErr((e as Error).message); }
    })();
  }, []);

  async function copy() {
    try {
      if (isNative()) await Clipboard.write({ string: code }); else await navigator.clipboard.writeText(code);
      setMsg("Copied. Send it to yourself (a note, chat or email only you can see), then paste it into Import on the other device.");
    } catch { setMsg("Copy was blocked: select the code above and copy it by hand."); }
  }
  async function share() {
    try { await navigator.share({ title: "ProjectInvest portfolio", text: code }); } catch { /* cancelled */ }
  }
  const positions = data ? new Set(data.txs.map((t) => t.ticker)).size : 0;
  const date = localDay();            // the user's own day, not the UTC one

  return (
    <Modal title="Export portfolio" onClose={onClose}>
      {err && <div className="err" role="alert">{err}</div>}
      <p className="sub" style={{ margin: "0 0 10px" }}>
        Move your portfolio to the {phone ? "PC" : "phone"} (or any other device): copy this code, then on the other device open
        <b> Portfolio → Import</b> and paste it. Trades, buy prices, cash and the watchlist all come along.
      </p>
      {!data ? <div className="skeleton" style={{ height: 120 }} /> : (
        <>
          <textarea className="import-text transfer-code" readOnly value={code} onFocus={(e) => e.currentTarget.select()} aria-label="Transfer code" />
          <p className="small muted" style={{ margin: "6px 0 0" }}>
            {positions} {positions === 1 ? "stock" : "stocks"} · {data.txs.length} {data.txs.length === 1 ? "trade" : "trades"} · {Object.keys(data.cash).length ? "cash" : "no cash"} · {data.watchlist.length} on the watchlist · {code.length.toLocaleString()} characters.
            {" "}It holds your amounts: share it only with yourself.
          </p>
          <div className="import-bar" style={{ marginTop: 10 }}>
            <button className="btn primary sm" onClick={copy}>Copy code</button>
            {phone && typeof navigator.share === "function" && <button className="btn sm" onClick={share}>Share…</button>}
            {!phone && <button className="btn sm" onClick={() => downloadText(`projectinvest-${date}.json`, JSON.stringify(data, null, 1), "application/json")}>Download backup file</button>}
            {!phone && <button className="btn sm ghost" onClick={() => downloadText(`projectinvest-holdings-${date}.csv`, holdingsCsv(data), "text/csv")}>Holdings as CSV</button>}
            {onQr && <button className="btn sm ghost" onClick={onQr}>QR code for the phone…</button>}
          </div>
          <div role="status">{msg && <p className="small muted" style={{ margin: "8px 0 0" }}>{msg}</p>}</div>
        </>
      )}
      <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
