// HTTP for the phone build. Inside the Android app, requests go through the
// native HTTP stack (CapacitorHttp): no browser CORS limits, so the app can talk
// to Yahoo / GitHub directly with no server of our own. In a desktop browser
// (dev, tests) it falls back to fetch.
import { Capacitor, CapacitorHttp } from "@capacitor/core";

export type HttpGet = (url: string, headers?: Record<string, string>) => Promise<{ status: number; data: unknown }>;

const native: HttpGet = async (url, headers) => {
  const r = await CapacitorHttp.get({ url, headers, responseType: "json", connectTimeout: 15000, readTimeout: 20000 });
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

/** Tests swap in a fake. */
export function setHttp(fn: HttpGet) { impl = fn; }

export async function getJson<T>(url: string, headers?: Record<string, string>): Promise<T> {
  const r = await impl(url, headers);
  if (r.status === 429) throw new Error("The price source is rate-limiting this phone right now (HTTP 429). Try again in a few minutes.");
  if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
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
