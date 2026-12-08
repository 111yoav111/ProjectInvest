// Phone: scan the PC's QR code(s) (PC Settings > Backup & move > Show QR code for the phone).
// The camera picture stays on the phone: each frame is read here with jsQR and dropped; nothing is saved or sent.
// A large portfolio comes as a few codes the PC shows in turn: src/qrParts.ts collects them in any order.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import jsQR from "jsqr";
import { QrCollector, type Scan } from "../qrParts";

const SIDE = 720;                          // frames are read at most this many pixels across (fast enough, sharp enough)

export function QrScan({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [scan, setScan] = useState<Scan>({ have: 0, total: 0, code: null });
  const [err, setErr] = useState<string | null>(null);
  const [other, setOther] = useState(false);
  const done = useRef(onCode);
  done.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null, raf = 0, last = 0, alive = true;
    const k = new QrCollector();
    const canvas = document.createElement("canvas");
    const g = canvas.getContext("2d", { willReadFrequently: true });
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      } catch (e) {
        const name = (e as Error).name;
        setErr(name === "NotAllowedError" ? "The camera is not allowed. Allow it for ProjectInvest in Android's settings (Apps → ProjectInvest → Permissions), then try again."
          : "The camera could not start. Use Restore from clipboard with the transfer code instead.");
        return;
      }
      if (!alive) { stream.getTracks().forEach((t) => t.stop()); return; }
      const v = video.current!;
      v.srcObject = stream;
      await v.play().catch(() => undefined);
      const tick = (now: number) => {
        if (!alive) return;
        raf = requestAnimationFrame(tick);
        if (now - last < 110 || v.readyState < 2 || !g) return;       // about 9 reads a second
        last = now;
        const s = Math.min(1, SIDE / Math.max(v.videoWidth, v.videoHeight));
        canvas.width = Math.round(v.videoWidth * s); canvas.height = Math.round(v.videoHeight * s);
        g.drawImage(v, 0, 0, canvas.width, canvas.height);
        const r = jsQR(g.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: "dontInvert" });
        if (!r) return;
        const st = k.add(r.data);
        setOther(st == null);
        if (!st) return;
        setScan(st);
        if (st.code) { alive = false; cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop()); done.current(st.code); }
      };
      raf = requestAnimationFrame(tick);
    })();
    return () => { alive = false; cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);

  return createPortal(
    <div className="qr-scan" role="dialog" aria-modal="true" aria-label="Scan the PC's QR code">
      <video ref={video} className="qr-video" playsInline muted />
      <div className="qr-frame" aria-hidden="true" />
      <div className="qr-panel">
        {err ? <p className="err" role="alert">{err}</p> : (
          <p role="status">
            {scan.total > 1 ? <>Got {scan.have} of {scan.total} codes · keep the phone on the PC's screen</>
              : other ? "That QR code is not from ProjectInvest."
              : <>On the PC: <b>Settings → Backup & move → Show QR code for the phone</b>. Point the camera at it.</>}
          </p>
        )}
        {scan.total > 1 && <div className="qr-bar" aria-hidden="true"><i style={{ width: `${(100 * scan.have) / scan.total}%` }} /></div>}
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
      </div>
    </div>,
    document.body,                       // above every card and the tab bar (a card's backdrop filter would trap a fixed box)
  );
}
