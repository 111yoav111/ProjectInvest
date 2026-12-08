// Phone → PC by QR code: the transfer code is encrypted on the phone with a key that exists only in the PC's QR code
// (after "#" in the address, which is never sent over the network). The PC's own page decrypts it; its server and
// anyone else on the Wi-Fi see only PIE1:<nonce + ciphertext>. AES-256-GCM (WebCrypto): a changed byte fails to decrypt.
// Shared by both apps (the phone encrypts, the PC decrypts): keep this file the same on both branches.
import { fromB64url, toB64url } from "./transfer";

export const SEALED_PREFIX = "PIE1:";

async function aesKey(key: string, use: KeyUsage): Promise<CryptoKey> {
  const raw = /^[A-Za-z0-9_-]{43}$/.test(key) ? fromB64url(key) : null;
  if (raw?.length !== 32) throw new Error("The QR code's key is damaged: make a new code on the PC.");
  return crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, [use]);
}

/** A new random key for one QR code (base64url, 32 bytes). */
export function newKey(): string {
  return toB64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Phone: encrypt a transfer code (PIT1:…) for the PC. */
export async function seal(code: string, key: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(key, "encrypt"), new TextEncoder().encode(code)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv); out.set(ct, 12);
  return SEALED_PREFIX + toB64url(out);
}

/** PC: decrypt what the phone sent back into its transfer code. */
export async function unseal(sealed: string, key: string): Promise<string> {
  if (!sealed.startsWith(SEALED_PREFIX)) throw new Error("The phone sent something that is not a ProjectInvest code.");
  const b = fromB64url(sealed.slice(SEALED_PREFIX.length));
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(0, 12) as BufferSource }, await aesKey(key, "decrypt"), b.slice(12) as BufferSource);
    return new TextDecoder().decode(pt);
  } catch {
    throw new Error("What arrived could not be decrypted with this code's key (damaged or from another device): nothing was imported.");
  }
}
