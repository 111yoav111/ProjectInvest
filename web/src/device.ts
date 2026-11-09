// Per-device settings (this phone only, never sent anywhere): where data comes
// from, what to share with the AI, report sync, app lock. Secrets (tokens) are
// kept in separate keys so they are never shown or exported by accident.
import { Capacitor } from "@capacitor/core";
import { ServerBackend, setBackend } from "./api";
import { LocalBackend } from "./local/backend";
import { store } from "./local/storage";
import type { ReportsVia, Share } from "./local/advisor";

export type Device = {
  mode: "phone" | "server";
  server_url: string;                 // e.g. http://100.101.102.103:8765 (Tailscale)
  share: Share;                       // what the AI prompt may contain
  reports_via: ReportsVia;            // how reports come back
  github_repo: string;                // owner/name of your PRIVATE repo
  github_branch: string;
  lock: boolean;                      // fingerprint / device PIN on open
  hide_amounts: boolean;
  synced: string[];                   // report files already imported (by sha)
};

export const DEFAULT_DEVICE: Device = {
  mode: "phone", server_url: "", share: "weights", reports_via: "code",
  github_repo: "", github_branch: "phone-reports", lock: false, hide_amounts: false, synced: [],
};

const K = { device: "pi.device", serverToken: "pi.secret.server", ghToken: "pi.secret.github" };

export const isNative = () => Capacitor.isNativePlatform();
/** Phone UI also in a desktop browser with ?phone (development / previews). */
export const phoneUi = () => isNative() || new URLSearchParams(location.search).has("phone");

export async function getDevice(): Promise<Device> {
  return { ...DEFAULT_DEVICE, ...(await store.getJson<Partial<Device>>(K.device, {})) };
}
export async function patchDevice(p: Partial<Device>): Promise<Device> {
  const d = { ...(await getDevice()), ...p };
  await store.setJson(K.device, d);
  return d;
}
export const secrets = {
  serverToken: () => store.get(K.serverToken),
  setServerToken: (v: string) => (v ? store.set(K.serverToken, v) : store.remove(K.serverToken)),
  githubToken: () => store.get(K.ghToken),
  setGithubToken: (v: string) => (v ? store.set(K.ghToken, v) : store.remove(K.ghToken)),
};

export const localBackend = new LocalBackend();

/** Pick the data source for this run. Desktop browser: the server that served the page. */
export async function initBackend(): Promise<Device | null> {
  if (!phoneUi()) {
    setBackend(new ServerBackend(""));
    return null;
  }
  const d = await getDevice();
  if (d.mode === "server" && d.server_url) {
    setBackend(new ServerBackend(d.server_url.replace(/\/+$/, ""), await secrets.serverToken()));
  } else {
    setBackend(localBackend);
  }
  return d;
}
