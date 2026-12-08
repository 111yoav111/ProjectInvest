// Phone → PC by QR code (phone only). The PC's "Move by QR code > Import" shows PIR1:<address>: a one-time address on
// the PC's own Wi-Fi. The phone sends its portfolio's transfer code there, and only there: the address must be a
// home-network one (10.x, 172.16–31.x, 192.168.x) with the PC's one-time path, never a site on the internet.
import { postJson } from "./local/http";

/** The address in a PC's "phone → PC" QR code, or null when the text is anything else. */
export function pcAddress(text: string): { url: string; host: string } | null {
  const m = /^PIR1:(http:\/\/((\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})):(\d{1,5})\/r\/[A-Za-z0-9_-]{16,64})$/.exec(text.trim());
  if (!m) return null;
  const [a, b, c, d] = [m[3], m[4], m[5], m[6]].map(Number);
  const port = Number(m[7]);
  if ([a, b, c, d].some((x) => x > 255) || port < 1 || port > 65535) return null;
  const home = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  return home ? { url: m[1], host: m[2] } : null;
}

/** Send the transfer code to the PC. */
export async function sendToPc(url: string, code: string): Promise<void> {
  await postJson(url, { code });
}
