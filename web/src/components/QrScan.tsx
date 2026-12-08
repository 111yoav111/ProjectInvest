// Read the other device's QR code(s) with the camera: the phone scans the PC's screen (Settings > Scan from PC), the PC
// scans the phone's with its webcam (Import > Scan QR code). Both apps use this file.
// The camera picture stays on this device: each frame is read here with jsQR and dropped; nothing is saved or sent.
// A large portfolio comes as a few codes the PC shows in turn: src/qrParts.ts collects them in any order.
import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { phoneUi } from "../device";
import { QrCollector, type Scan } from "../qrParts";

const SIDE = 720;                          // frames are read at most this many pixels across (fast enough, sharp enough)

export function QrScan({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDialogElement>(null);
  // its own modal <dialog>: the top layer puts it above every card, the tab bar and an open Import dialog
  useEffect(() => {
    const d = box.current;
    if (d && !d.open) { if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", ""); }
  }, []);
  const [scan, setScan] = useState<Scan>({ have: 0, total: 0, code: null });
  const [err, setErr] = useState<string | null>(null);
  const [other, setOther] = useState(false);
  const phone = phoneUi();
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
        setErr(name === "NotAllowedError"
          ? (phoneUi() ? "The camera is not allowed. Allow it for ProjectInvest in Android's settings (Apps → ProjectInvest → Permissions), then try again."
                       : "The camera is not allowed. Allow it for this page in the browser (the camera icon in the address bar), then try again.")
          : name === "NotFoundError" ? "No camera found on this device. Use the transfer code instead (Export → Copy code, then paste it here)."
          : "The camera could not start. Use the transfer code instead (Export → Copy code).");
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

  return (
    <dialog ref={box} className={`qr-scan${phone ? "" : " desk"}`} aria-label={phone ? "Scan the PC's QR code" : "Scan the phone's QR code"}
            onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <video ref={video} className="qr-video" playsInline muted />
      <div className="qr-frame" aria-hidden="true" />
      <div className="qr-panel">
        {err ? <p className="err" role="alert">{err}</p> : (
          <p role="status">
            {scan.total > 1 ? <>Got {scan.have} of {scan.total} codes · {phone ? "keep the phone on the PC's screen" : "keep the phone in front of the camera"}</>
              : other ? "That QR code is not from ProjectInvest."
              : phone ? <>On the PC: <b>Settings → Backup & move → Show QR code for the phone</b>. Point the camera at it.</>
              : <>On the phone: <b>Settings → Privacy & backup → Show QR for PC</b>. Hold it up to this computer's camera, about 20–30 cm away.</>}
          </p>
        )}
        {scan.total > 1 && <div className="qr-bar" aria-hidden="true"><i style={{ width: `${(100 * scan.have) / scan.total}%` }} /></div>}
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
      </div>
    </dialog>
  );
}
