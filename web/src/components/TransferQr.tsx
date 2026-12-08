// PC → phone by QR code (PC only): the portfolio's transfer code as QR codes for the phone's camera.
// A small portfolio is one QR code; a larger one is a few, shown in turn (src/qrParts.ts) until the phone has them all.
// The code is made here, on this PC, and shown on screen only: nothing is uploaded.
import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { buildBackup, encodeTransfer } from "../transfer";
import { qrParts } from "../qrParts";
import { Modal } from "./Modals";

const STEP_MS = 450;                        // per part: long enough for a phone to read one in a pass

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
    const t = window.setInterval(() => setI((x) => (x + 1) % parts.length), STEP_MS);
    return () => window.clearInterval(t);
  }, [parts, paused]);

  const many = !!parts && parts.length > 1;
  return (
    <Modal title="Move to the phone by QR code" onClose={onClose}>
      {err && <div className="err" role="alert">{err}</div>}
      <p className="sub" style={{ margin: "0 0 12px" }}>
        On the phone open <b>Settings → Privacy & backup → Scan from PC</b> and point it at this screen.
        It replaces the phone's portfolio with this one: trades, buy prices, cash and the watchlist.
      </p>
      {!parts && !err && <div className="skeleton" style={{ height: 320 }} />}
      {parts && (
        <div className="qr-box">
          <QrSvg text={parts[i]} label={many ? `QR code part ${i + 1} of ${parts.length}` : "QR code of your portfolio"} />
          {many && (
            <div className="qr-steps small muted">
              Part {i + 1} of {parts.length}: the codes change by themselves; keep the phone on them until it says done.
              <button type="button" className="btn sm ghost" onClick={() => setPaused(!paused)}>{paused ? "Play" : "Pause"}</button>
            </div>
          )}
        </div>
      )}
      <p className="small muted" style={{ margin: "10px 0 0" }}>
        The code holds your amounts and is shown on this screen only: show it to your own phone, not to a camera or a screen share.
      </p>
      <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
