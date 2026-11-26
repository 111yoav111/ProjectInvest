// Safety helpers for content the app did not write itself: AI reports and chat answers, news links,
// filing URLs, company websites, imported files. Shared by the PC and the phone.

/** The URL if it is a plain web link (http/https), else undefined: javascript:, data:, vbscript:,
 *  file:, blob: and relative or broken URLs never reach an href. */
export function safeUrl(u: unknown): string | undefined {
  if (typeof u !== "string") return undefined;
  const s = u.trim();
  if (!s || s.length > 4096 || !/^https?:\/\//i.test(s)) return undefined;
  try {
    const url = new URL(s);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.username || url.password) return undefined;           // "https://bank.com@evil.example" look-alikes
    return url.href;
  } catch { return undefined; }
}

/** Props for an external link: a safe href, a new tab, no opener and no referrer. Spread on <a>.
 *  An unsafe URL gives no href (the text shows, it does not navigate). */
export function extLink(u: unknown): { href?: string; target: "_blank"; rel: "noopener noreferrer" } {
  return { href: safeUrl(u), target: "_blank", rel: "noopener noreferrer" };
}

/** The host name of a URL for display ("www.sec.gov"), "" when it cannot be read. Never throws. */
export function hostOf(u: unknown): string {
  const s = safeUrl(u);
  if (!s) return "";
  try { return new URL(s).hostname; } catch { return ""; }
}

const BAD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Removes __proto__ / constructor / prototype keys at any depth (in place; returns the value).
 *  JSON.parse makes "__proto__" an own key, and Object.assign or obj[k] = v with it would change
 *  an object's prototype. */
export function stripUnsafeKeys<T>(v: T, depth = 0): T {
  if (depth > 64 || typeof v !== "object" || v === null) return v;
  if (Array.isArray(v)) { for (const x of v) stripUnsafeKeys(x, depth + 1); return v; }
  for (const k of Object.keys(v as object)) {
    if (BAD_KEYS.has(k)) delete (v as Record<string, unknown>)[k];
    else stripUnsafeKeys((v as Record<string, unknown>)[k], depth + 1);
  }
  return v;
}

/** Most text the importer accepts (a backup of thousands of trades is well under this). */
export const MAX_IMPORT_CHARS = 5_000_000;

/** JSON.parse for untrusted text: refuses text over `max` characters and drops prototype keys.
 *  Throws on bad JSON, like JSON.parse. */
export function parseJsonSafe<T = unknown>(text: string, max = MAX_IMPORT_CHARS): T {
  if (text.length > max) throw new Error("That file is too large to import.");
  return JSON.parse(text, (k, v) => (BAD_KEYS.has(k) ? undefined : v)) as T;
}

/** Own-key check that works on any object (also ones with a "hasOwnProperty" key). */
export const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
