// Binary downloads and a tiny ZIP reader for the phone's Insiders readers.
// Inside the Android app requests go through the native HTTP stack (no browser CORS limits);
// in a desktop browser (dev) plain fetch is used.
import { Capacitor, CapacitorHttp } from "@capacitor/core";

export type GetBytes = (url: string) => Promise<{ status: number; bytes: Uint8Array }>;

const ua = typeof navigator !== "undefined" ? navigator.userAgent : undefined;     // the app's own WebView identity

const native: GetBytes = async (url) => {
  const r = await CapacitorHttp.get({ url, headers: ua ? { "User-Agent": ua } : {}, responseType: "arraybuffer", connectTimeout: 15000, readTimeout: 40000 });
  const b64 = typeof r.data === "string" ? r.data : "";
  const bin = atob(b64), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return { status: r.status, bytes: out };
};
const browser: GetBytes = async (url) => {
  const r = await fetch(url);
  return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) };
};
let impl: GetBytes = Capacitor.isNativePlatform() ? native : browser;
/** Tests swap in a fake. */
export function setGetBytes(fn: GetBytes) { impl = fn; }

/** A file's bytes; retries a busy or dropped answer a few times, then throws with the status. */
export async function getBytes(url: string, tries = 3): Promise<Uint8Array> {
  let last = "no answer";
  for (let i = 0; i < tries; i++) {
    try {
      const r = await impl(url);
      if (r.status >= 200 && r.status < 300) return r.bytes;
      last = `HTTP ${r.status}`;
      if (![429, 500, 502, 503, 504].includes(r.status)) break;
    } catch (e) { last = (e as Error).message || "no connection"; }
    await new Promise((ok) => setTimeout(ok, 1200 * (i + 1)));
  }
  throw new Error(`${new URL(url).host}: ${last}`);
}

export const text = (b: Uint8Array) => new TextDecoder("utf-8").decode(b);

/** One file out of a ZIP archive (stored or deflated), by name. */
export async function unzip(zip: Uint8Array, name: string): Promise<Uint8Array> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 66000); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a ZIP file");
  let p = v.getUint32(eocd + 16, true);
  const n = v.getUint16(eocd + 10, true);
  for (let k = 0; k < n; k++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true), nlen = v.getUint16(p + 28, true),
      xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true), local = v.getUint32(p + 42, true);
    const fname = text(zip.subarray(p + 46, p + 46 + nlen));
    if (fname === name) {
      const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const data = zip.subarray(start, start + csize);
      if (method === 0) return data;
      if (method !== 8) throw new Error("unsupported ZIP compression");
      const ds = new DecompressionStream("deflate-raw");
      const w = ds.writable.getWriter();
      void w.write(data as unknown as BufferSource); void w.close();
      return new Uint8Array(await new Response(ds.readable).arrayBuffer());
    }
    p += 46 + nlen + xlen + clen;
  }
  throw new Error(`${name} is not in the archive`);
}
