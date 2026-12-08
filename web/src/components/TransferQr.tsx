// The portfolio's transfer code as QR codes for the other device's camera. Both apps use this file:
// PC → phone (PC Settings > Backup & move) and phone → PC (phone Settings > Show QR for PC, read by the PC's webcam).
// A small portfolio is one QR code; a larger one is a few, shown in turn (src/qrParts.ts) until the other side has them all.
// The code is made on this device and shown on screen only: nothing is uploaded.
import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { buildBackup, encodeTransfer } from "../transfer";
import { qrParts } from "../qrParts";
import { Modal } from "./Modals";
import { phoneUi } from "../device";

const STEP_MS = 450;                        // per part: long enough for a phone to read one in a pass
const STEP_WEBCAM_MS = 700;                 // a PC's webcam reads slower (focus, light, lower frame rate)

/** One QR code as an SVG path (dark modules on white, with the quiet zone a scanner needs). */
function QrSvg({ text, label }: { text: string; label: string }) {
  const { n, d } = useMemo(() => {
    const q = qrcode(0, "L");
    q.addData(text, "Byte");
    q.make();
    const n = q.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!q.isDark(r, c)) continue;
        let w = 1;
        while (c + w < n && q.isDark(r, c + w)) w++;
        d += `M${c + 4} ${r + 4}h${w}v1h-${w}z`;
        c += w - 1;
      }
    }
    return { n, d };
  }, [text]);
  return (
    <svg className="qr-svg" viewBox={`0 0 ${n + 8} ${n + 8}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={n + 8} height={n + 8} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

export function TransferQrModal({ onClose }: { onClose: () => void }) {
  const [parts, setParts] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const phone = phoneUi();                    // on the phone: shown to the PC's webcam
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const p = qrParts(await encodeTransfer(await buildBackup()));
        if (alive) setParts(p);
      } catch (e) { if (alive) setErr((e as Error).message); }
    })();
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (!parts || parts.length < 2 || paused) return;
    const t = window.setInterval(() => setI((x) => (x + 1) % parts.length), phone ? STEP_WEBCAM_MS : STEP_MS);
    return () => window.clearInterval(t);
  }, [parts, paused, phone]);

  const many = !!parts && parts.length > 1;
  return (
    <Modal title={phone ? "Move to the PC by QR code" : "Move to the phone by QR code"} onClose={onClose}>
      {err && <div className="err" role="alert">{err}</div>}
      {phone ? (
        <p className="sub" style={{ margin: "0 0 12px" }}>
          On the PC open <b>Portfolio → Import → Scan QR code</b> (or Settings → Backup & move) and hold this screen up to its
          camera, 20–30 cm away, with the brightness up. The PC shows what it read before anything is saved.
        </p>
      ) : (
        <p className="sub" style={{ margin: "0 0 12px" }}>
          On the phone open <b>Settings → Privacy & backup → Scan from PC</b> and point it at this screen.
          It replaces the phone's portfolio with this one: trades, buy prices, cash and the watchlist.
        </p>
      )}
      {!parts && !err && <div className="skeleton" style={{ height: 320 }} />}
      {parts && (
        <div className="qr-box">
          <QrSvg text={parts[i]} label={many ? `QR code part ${i + 1} of ${parts.length}` : "QR code of your portfolio"} />
          {many && (
            <div className="qr-steps small muted">
              Part {i + 1} of {parts.length}: the codes change by themselves; {phone ? "keep it in front of the PC's camera until the PC says it has them all." : "keep the phone on them until it says done."}
              <button type="button" className="btn sm ghost" onClick={() => setPaused(!paused)}>{paused ? "Play" : "Pause"}</button>
            </div>
          )}
        </div>
      )}
      <p className="small muted" style={{ margin: "10px 0 0" }}>
        The code holds your amounts and is shown on this screen only: {phone ? "show it to your own PC only." : "show it to your own phone, not to a camera or a screen share."}
      </p>
      <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
