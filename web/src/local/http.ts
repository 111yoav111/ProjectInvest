// HTTP for the phone build. Inside the Android app, requests go through the
// native HTTP stack (CapacitorHttp): no browser CORS limits, so the app can talk
// to Yahoo / GitHub directly with no server of our own. In a desktop browser
// (dev, tests) it falls back to fetch.
import { Capacitor, CapacitorHttp } from "@capacitor/core";

export type HttpGet = (url: string, headers?: Record<string, string>) => Promise<{ status: number; data: unknown }>;

// Native requests otherwise go out with Android's generic Java client identity
// ("Dalvik/…"), which some data sources refuse. We send the app's OWN WebView
// user agent instead: the browser engine this app really runs in, so it is the
// same identity the page itself would have.
const webviewUA = typeof navigator !== "undefined" ? navigator.userAgent : undefined;

const native: HttpGet = async (url, headers) => {
  const h: Record<string, string> = { Accept: "application/json", "Accept-Language": "en-US,en;q=0.9", ...headers };
  if (webviewUA && !h["User-Agent"]) h["User-Agent"] = webviewUA;
  const r = await CapacitorHttp.get({ url, headers: h, responseType: "json", connectTimeout: 15000, readTimeout: 20000 });
  let data: unknown = r.data;
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch { /* leave as text */ }
  }
  return { status: r.status, data };
};

const browser: HttpGet = async (url, headers) => {
  const r = await fetch(url, { headers });
  const text = await r.text();
  let data: unknown = text;
  try { data = JSON.parse(text); } catch { /* text */ }
  return { status: r.status, data };
};

let impl: HttpGet = Capacitor.isNativePlatform() ? native : browser;

/** A request whose response headers matter (Yahoo's session cookie). Phone only: a desktop browser hides them. */
export type HttpRaw = (url: string, headers?: Record<string, string>, opts?: { noRedirect?: boolean }) => Promise<{ status: number; data: unknown; headers: Record<string, string> }>;
const nativeRaw: HttpRaw = async (url, headers, opts) => {
  const h: Record<string, string> = { Accept: "*/*", "Accept-Language": "en-US,en;q=0.9", ...headers };
  if (webviewUA && !h["User-Agent"]) h["User-Agent"] = webviewUA;
  // noRedirect: a cookie set by a redirecting answer is in that answer's headers, not the final page's
  const r = await CapacitorHttp.get({ url, headers: h, responseType: "text", connectTimeout: 15000, readTimeout: 20000, disableRedirects: !!opts?.noRedirect });
  let data: unknown = r.data;
  if (typeof data === "string") { try { data = JSON.parse(data); } catch { /* text */ } }
  return { status: r.status, data, headers: (r.headers ?? {}) as Record<string, string> };
};
const browserRaw: HttpRaw = async (url, headers) => {
  const r = await fetch(url, { headers });
  const text = await r.text();
  let data: unknown = text;
  try { data = JSON.parse(text); } catch { /* text */ }
  return { status: r.status, data, headers: Object.fromEntries(r.headers.entries()) };
};
let rawImpl: HttpRaw = Capacitor.isNativePlatform() ? nativeRaw : browserRaw;

export function setHttpRaw(fn: HttpRaw) { rawImpl = fn; }
export const getRaw: HttpRaw = (url, headers, opts) => rawImpl(url, headers, opts);

/** Tests swap in a fake. */
export function setHttp(fn: HttpGet) { impl = fn; }

/** An HTTP failure with its status, so callers can tell "not found" from "blocked/offline". */
export class HttpError extends Error {
  constructor(readonly status: number, readonly host: string, msg: string, readonly data?: unknown) { super(msg); }
}

export async function getJson<T>(url: string, headers?: Record<string, string>): Promise<T> {
  const host = new URL(url).host;
  let r: { status: number; data: unknown };
  try {
    r = await impl(url, headers);
  } catch (e) {
    throw new HttpError(0, host, `Can't reach ${host} (${(e as Error).message || "no connection"}). Check the internet connection.`);
  }
  if (r.status === 429) throw new HttpError(429, host, `${host} is rate-limiting this phone right now (HTTP 429). Try again in a few minutes.`, r.data);
  if (r.status < 200 || r.status >= 300) throw new HttpError(r.status, host, `HTTP ${r.status} from ${host}`, r.data);
  return r.data as T;
}

/** A JSON POST (USAspending's search API takes its filters as a body). Native on the phone, fetch in a browser. */
export type HttpPost = (url: string, body: unknown, headers?: Record<string, string>) => Promise<{ status: number; data: unknown }>;
const nativePost: HttpPost = async (url, body, headers) => {
  const h: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json", ...headers };
  if (webviewUA && !h["User-Agent"]) h["User-Agent"] = webviewUA;
  const r = await CapacitorHttp.post({ url, headers: h, data: body, responseType: "json", connectTimeout: 15000, readTimeout: 45000 });
  let data: unknown = r.data;
  if (typeof data === "string") { try { data = JSON.parse(data); } catch { /* text */ } }
  return { status: r.status, data };
};
const browserPost: HttpPost = async (url, body, headers) => {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const text = await r.text();
  let data: unknown = text;
  try { data = JSON.parse(text); } catch { /* text */ }
  return { status: r.status, data };
};
let postImpl: HttpPost = Capacitor.isNativePlatform() ? nativePost : browserPost;
/** Tests swap in a fake. */
export function setHttpPost(fn: HttpPost) { postImpl = fn; }

export async function postJson<T>(url: string, body: unknown, headers?: Record<string, string>): Promise<T> {
  const host = new URL(url).host;
  let r: { status: number; data: unknown };
  try {
    r = await postImpl(url, body, headers);
  } catch (e) {
    throw new HttpError(0, host, `Can't reach ${host} (${(e as Error).message || "no connection"}).`);
  }
  if (r.status < 200 || r.status >= 300) throw new HttpError(r.status, host, `HTTP ${r.status} from ${host}`, r.data);
  return r.data as T;
}

/** Run async jobs with at most `n` in flight (be gentle with free data sources). */
export async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]);
    }
  }));
  return out;
}

/** Raw probe for the "Test connection" button: status, time and a short body sample. */
export async function probe(url: string): Promise<{ ok: boolean; status: number; ms: number; note: string }> {
  const t0 = Date.now();
  try {
    const r = await impl(url, { Accept: "application/json" });
    const body = typeof r.data === "string" ? r.data : JSON.stringify(r.data);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, ms: Date.now() - t0, note: (body || "").slice(0, 90) };
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - t0, note: (e as Error).message || "no connection" };
  }
}

export const userAgentInUse = () => (isNativeHttp() ? (webviewUA ?? "default") : "browser");
function isNativeHttp() { return impl === native; }
