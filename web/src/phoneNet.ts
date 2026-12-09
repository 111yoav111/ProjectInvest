// "My PC server" addresses (Settings > Where your data lives). The app sends the server's token with every request, so plain
// http is only allowed where nobody on the internet can read it: Tailscale (encrypted by Tailscale), this phone, and
// a home network (allowed, with a warning: others on the same Wi-Fi could read it). Anything else needs https.

export type ServerAddress = { url: string; error?: string; warn?: string };

const TAILSCALE_V4 = (a: number[]) => a[0] === 100 && a[1] >= 64 && a[1] <= 127;     // 100.64-100.127 (the /10 Tailscale uses)
const LOOPBACK_V4 = (a: number[]) => a[0] === 127;
const PRIVATE_V4 = (a: number[]) => a[0] === 10 || (a[0] === 172 && a[1] >= 16 && a[1] <= 31)
  || (a[0] === 192 && a[1] === 168) || (a[0] === 169 && a[1] === 254);

function v4(host: string): number[] | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const a = m.slice(1).map(Number);
  return a.every((x) => x <= 255) ? a : null;
}

type Kind = "safe" | "lan" | "public";
export function hostKind(hostname: string): Kind {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const a = v4(h);
  if (a) return TAILSCALE_V4(a) || LOOPBACK_V4(a) ? "safe" : PRIVATE_V4(a) ? "lan" : "public";
  if (h.includes(":")) {                                      // IPv6
    if (h === "::1" || h.startsWith("fd7a:115c:a1e0:")) return "safe";   // this phone; Tailscale
    if (/^f[cd][0-9a-f]{0,2}:/.test(h) || /^fe[89ab][0-9a-f]?:/.test(h)) return "lan";
    return "public";
  }
  if (h === "localhost" || h.endsWith(".ts.net")) return "safe";
  if (!h.includes(".") || /\.(local|lan|home|internal|home\.arpa)$/.test(h)) return "lan";   // a name on the home network
  return "public";
}

/** The address to save (no trailing slash), or why it cannot be used. */
export function checkServerAddress(raw: string): ServerAddress {
  const url = raw.trim().replace(/\/+$/, "");
  const example = "Enter your PC's address, e.g. http://100.101.102.103:8765";
  if (!/^https?:\/\/[^/?#]+$/i.test(url)) return { url, error: example };
  let u: URL;
  try { u = new URL(url); } catch { return { url, error: example }; }
  if (u.username || u.password) return { url, error: "Enter the address without a user name or password." };
  if (u.protocol === "https:") return { url };
  const kind = hostKind(u.hostname);
  if (kind === "safe") return { url };
  if (kind === "lan") return { url, warn: "This address is not encrypted: others on the same Wi-Fi could read your portfolio and the token. Tailscale (an address starting with 100.) is safer." };
  return { url, error: "Plain http to an internet address would send your token and portfolio unencrypted. Use Tailscale (an address starting with 100.), your home network, or https." };
}
