// Phone → PC by QR code (phone only). The PC's "Move by QR code > Import" shows PIR1:<address>#<key>: a one-time
// address on the PC's own Wi-Fi, and a key that is only in the QR code (the part after "#" is never sent over the
// network). The phone encrypts its transfer code with that key (src/qrCrypt.ts) and sends it there, and only there:
// the address must be a home-network one (10.x, 172.16–31.x, 192.168.x) with the PC's one-time path.
import { HttpError, postJson } from "./local/http";
import { seal } from "./qrCrypt";

export type PcAddress = { url: string; host: string; key: string };

/** The address in a PC's "phone → PC" QR code, or null when the text is anything else. */
export function pcAddress(text: string): PcAddress | null {
  const m = /^PIR1:(http:\/\/((\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})):(\d{1,5})\/r\/[A-Za-z0-9_-]{16,64})#([A-Za-z0-9_-]{43})$/.exec(text.trim());
  if (!m) return null;
  const [a, b, c, d] = [m[3], m[4], m[5], m[6]].map(Number);
  const port = Number(m[7]);
  if ([a, b, c, d].some((x) => x > 255) || port < 1 || port > 65535) return null;
  const home = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  return home ? { url: m[1], host: m[2], key: m[8] } : null;
}

/** Encrypt the transfer code with the QR code's key and send it to the PC. Errors say what to do next. */
export async function sendToPc(pc: PcAddress, code: string): Promise<void> {
  try {
    await postJson(pc.url, { code: await seal(code, pc.key) });
  } catch (e) {
    if (e instanceof HttpError && e.status !== 0) {
      throw new Error("The PC was reached, but this code was already used, closed or expired. Make a new code on the PC and scan again.");
    }
    throw new Error(`Can't reach the PC at ${pc.host}. Check that the phone is on the same Wi-Fi (not a guest one, VPN off), and that the PC's firewall allows its port (the PC's window shows how). `
      + `Or without the network: Copy backup here, then paste it on the PC in Portfolio → Import.`);
  }
}
