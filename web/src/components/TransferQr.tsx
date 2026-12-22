// Move by QR code (PC only). The PC shows the codes; only the phone uses a camera.
// - Export (PC → phone): the portfolio's transfer code as QR codes. A small portfolio is one code; a larger one is a few,
//   shown in turn (src/qrParts.ts) until the phone has them all. Made on this PC and shown on screen only.
// - Import (phone → PC): one QR code with a one-time address on this PC's Wi-Fi (backend: qr_receive.py) and a key made
//   in this page (src/qrCrypt.ts). The phone sends its portfolio there, encrypted; this page decrypts it and the usual
//   Import preview shows it before anything is saved.
import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { getBackend } from "../api";
import { buildBackup, encodeTransfer } from "../transfer";
import { qrParts } from "../qrParts";
import { newKey, unseal } from "../qrCrypt";
import { Modal } from "./Modals";

const STEP_MS = 450;                        // per part: long enough for a phone to read one in a pass
type Mode = "export" | "import";
type Qr = { n: number; d: string };

/** One QR code as an SVG path (dark modules on white, with the quiet zone a scanner needs). */
function qrPath(text: string): Qr {
  const q = qrcode(0, "L");
  q.addData(text, "Byte");
  q.make();
  const n = q.getModuleCount();
  const d: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!q.isDark(r, c)) continue;
      let w = 1;
      while (c + w < n && q.isDark(r, c + w)) w++;
      d.push(`M${c + 4} ${r + 4}h${w}v1h-${w}z`);
      c += w - 1;
    }
  }
  return { n, d: d.join("") };
}

function QrSvg({ qr, label }: { qr: Qr; label: string }) {
  const s = qr.n + 8;
  return (
    <svg className="qr-svg" viewBox={`0 0 ${s} ${s}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={s} height={s} fill="#fff" />
      <path d={qr.d} fill="#000" />
    </svg>
  );
}

function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const b = getBackend() as unknown as { req?: <R>(m: string, u: string, body?: unknown) => Promise<R> };
  if (!b.req) return Promise.reject(new Error("Not available here"));
  return b.req<T>(method, path, method === "POST" ? body ?? {} : undefined);
}

/** PC → phone: the portfolio as QR codes. Every part is drawn once up front, so stepping through them is instant. */
function ExportQr() {
  const [qrs, setQrs] = useState<Qr[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const parts = qrParts(await encodeTransfer(await buildBackup()));
        if (alive) setQrs(parts.map(qrPath));
      } catch (e) { if (alive) setErr((e as Error).message); }
    })();
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (!qrs || qrs.length < 2 || paused) return;
    const t = window.setInterval(() => setI((x) => (x + 1) % qrs.length), STEP_MS);
    return () => window.clearInterval(t);
  }, [qrs, paused]);
  const many = !!qrs && qrs.length > 1;
  return (
    <>
      <p className="sub" style={{ margin: "0 0 12px" }}>
        On the phone open <b>Settings → Privacy & backup → Scan from PC</b> and point it at this screen.
        It replaces the phone's portfolio with this one: trades, buy prices, cash and the watchlist.
      </p>
      {err && <div className="err" role="alert">{err}</div>}
      {!qrs && !err && <div className="skeleton" style={{ height: 320 }} />}
      {qrs && (
        <div className="qr-box">
          <QrSvg qr={qrs[i]} label={many ? `QR code part ${i + 1} of ${qrs.length}` : "QR code of your portfolio"} />
          {many && (
            <div className="qr-steps small muted">
              Part {i + 1} of {qrs.length}: the codes change by themselves; keep the phone on them until it says done.
              <button type="button" className="btn sm ghost" onClick={() => setPaused(!paused)}>{paused ? "Play" : "Pause"}</button>
            </div>
          )}
        </div>
      )}
      <p className="small muted" style={{ margin: "10px 0 0" }}>
        The code holds your amounts and is shown on this screen only: show it to your own phone, not to a camera or a screen share.
      </p>
    </>
  );
}

type Receive = { id: string; url: string; host: string; port: number; configured: number; fixed: boolean; hosts?: string[]; firewall?: string | null };
type ImportState = "starting" | "waiting" | "expired" | "closed" | "error";

const HINT_MS = 30_000;                    // nothing reached this PC by then: say what usually blocks it

/** How to let the phone through this PC's firewall: the port, and a ready ufw line (Linux). `open`: shown unfolded when
 *  this PC's firewall is on, or when nothing has reached the PC for a while. */
function FirewallHelp({ rx, open, quiet }: { rx: Receive; open: boolean; quiet: boolean }) {
  // a /24 is what almost every home router uses
  const net = rx.host.replace(/\.\d+$/, ".0/24");
  const ufw = rx.firewall === "ufw";
  return (
    <details className="small muted" style={{ marginTop: 10 }} open={open || undefined}>
      <summary>{quiet ? <b>Nothing has reached this PC yet. Scanned it already? Then allow port {rx.port}:</b>
        : ufw ? <b>This PC's firewall (ufw) is on: allow port {rx.port} once, then scan</b>
        : <>The phone says it can't reach the PC? Allow port {rx.port} in this PC's firewall</>}</summary>
      {rx.fixed ? <>
        <p style={{ margin: "6px 0" }}>The phone reaches this PC on TCP port <b>{rx.port}</b>. Allow it once, from your home network only.</p>
        <p style={{ margin: "6px 0" }}>Linux (ufw), in a terminal (running it again does no harm):</p>
        <code className="qr-cmd">sudo ufw allow from {net} to any port {rx.port} proto tcp</code>
      </> : (
        <p style={{ margin: "6px 0" }}>
          Port {rx.configured || "(none set)"} is in use by another program, so this code uses port {rx.port}, which changes
          every time and can't be allowed once. Close the program using port {rx.configured}, or start ProjectInvest with
          another fixed port (INVEST_QR_PORT), then make a new code.
        </p>
      )}
      <p style={{ margin: "6px 0" }}>Windows: allow ProjectInvest on private networks when it asks (or in Windows Security → Firewall → Allow an app).</p>
      <p style={{ margin: "6px 0" }}>Still nothing? Turn off a VPN on either device, and keep the phone off a guest Wi-Fi (it is cut off from the PC).
        It also works without the network: <b>Copy backup</b> on the phone, then paste it here in Portfolio → Import.</p>
    </details>
  );
}

/** Phone → PC: a one-time address for the phone to send its portfolio to, with a key only the QR code carries. */
function ImportQr({ onCode }: { onCode: (code: string) => void }) {
  const [rx, setRx] = useState<Receive | null>(null);
  const [key, setKey] = useState("");
  const [state, setState] = useState<ImportState>("starting");
  const [err, setErr] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [host, setHost] = useState<string | null>(null);     // another of this PC's addresses, picked by the user
  const [seen, setSeen] = useState(false);                   // something reached the address
  const [quiet, setQuiet] = useState(false);                 // nothing did, for a while
  useEffect(() => {
    let alive = true, id = "", timer = 0, hint = 0;
    const k = newKey();                   // made here, in this page: the server never sees it
    setRx(null); setKey(k); setState("starting"); setErr(null); setSeen(false); setQuiet(false);
    const poll = async () => {
      try {
        const r = await req<{ state: string; code?: string; seen?: boolean }>("GET", `/api/qr/receive/${id}`);
        if (!alive) return;
        if (r.seen) setSeen(true);
        if (r.code) {
          alive = false; id = "";
          try { onCode(await unseal(r.code, k)); } catch (e) { setErr((e as Error).message); setState("closed"); }
          return;
        }
        if (r.state === "waiting") timer = window.setTimeout(poll, 1000);
        else setState(r.state === "expired" ? "expired" : "closed");
      } catch { if (alive) timer = window.setTimeout(poll, 2000); }
    };
    req<Receive>("POST", "/api/qr/receive", host ? { host } : {}).then((r) => {
      if (!alive) { req("DELETE", `/api/qr/receive/${r.id}`).catch(() => {}); return; }
      id = r.id; setRx(r); setState("waiting");
      timer = window.setTimeout(poll, 1000);
      hint = window.setTimeout(() => setQuiet(true), HINT_MS);
    }).catch((e) => { if (alive) { setErr((e as Error).message); setState("error"); } });
    return () => {
      alive = false; window.clearTimeout(timer); window.clearTimeout(hint);
      if (id) req("DELETE", `/api/qr/receive/${id}`).catch(() => {});
    };
  }, [round, onCode, host]);
  const qr = useMemo(() => (rx && key ? qrPath(`PIR1:${rx.url}#${key}`) : null), [rx, key]);
  return (
    <>
      <p className="sub" style={{ margin: "0 0 12px" }}>
        On the phone open <b>Settings → Privacy & backup → Scan from PC</b> and point it at this code. The phone sends its
        portfolio straight to this PC over your Wi-Fi, encrypted; you then see what came in and choose whether to import it.
      </p>
      {err && <div className="err" role="alert">{err}</div>}
      {state === "starting" && <div className="skeleton" style={{ height: 320 }} />}
      {qr && rx && state === "waiting" && (
        <div className="qr-box">
          <QrSvg qr={qr} label="QR code: this PC's one-time address" />
          <div className="qr-steps small muted"><span>This PC: <b>{rx.host}</b>. The phone shows this address before it sends. The code works once, for 5 minutes.</span></div>
          {(rx.hosts?.length ?? 0) > 1 && (
            <label className="small muted qr-host">This PC is on more than one network. The phone's Wi-Fi:{" "}
              <select value={rx.host} onChange={(e) => setHost(e.target.value)}>{rx.hosts!.map((h) => <option key={h} value={h}>{h}</option>)}</select></label>
          )}
        </div>
      )}
      {(state === "expired" || state === "closed") && (
        <div className="qr-box">
          <p className="muted" style={{ margin: 0 }}>
            {state === "expired" ? "This code has expired." : "This code was closed (it was used, or got too many wrong tries)."}
          </p>
          <button type="button" className="btn sm" onClick={() => setRound((x) => x + 1)}>New code</button>
        </div>
      )}
      <p className="small muted" style={{ margin: "10px 0 0" }}>
        The phone and this PC must be on the same Wi-Fi. Nothing is saved until you press Import.
      </p>
      {rx && state === "waiting" && <FirewallHelp rx={rx} open={!seen && (quiet || rx.firewall === "ufw")} quiet={quiet && !seen} />}
    </>
  );
}

/** The window: Export (PC → phone) or Import (phone → PC). `onCode` gets the code the phone sent (for the Import preview). */
export function TransferQrModal({ start = "export", onCode, onClose }: {
  start?: Mode; onCode: (code: string) => void; onClose: () => void;
}) {
  const [mode, setMode] = useState<Mode>(start);
  return (
    <Modal title="Move by QR code" onClose={onClose}>
      <div className="seg" role="tablist" style={{ marginBottom: 12 }}>
        <button type="button" role="tab" aria-selected={mode === "export"} className={mode === "export" ? "on" : ""}
                onClick={() => setMode("export")}>Export: PC → phone</button>
        <button type="button" role="tab" aria-selected={mode === "import"} className={mode === "import" ? "on" : ""}
                onClick={() => setMode("import")}>Import: phone → PC</button>
      </div>
      {mode === "export" ? <ExportQr /> : <ImportQr onCode={onCode} />}
      <div className="modal-foot"><button className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
