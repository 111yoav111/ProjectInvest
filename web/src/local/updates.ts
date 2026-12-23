// App updates: find the newest phone build on the repo's Releases page, download it and hand it to Android's
// installer (AppUpdatePlugin.java), so a user only ever downloads the app itself once.
import { registerPlugin } from "@capacitor/core";
import { getDevice, secrets } from "../device";
import { isNative } from "../device";
import { getJson } from "./http";
import { store } from "./storage";

function ghHeaders(token: string, accept: string): Record<string, string> {
  const h: Record<string, string> = { Accept: accept, "X-GitHub-Api-Version": "2022-11-28" };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

// ---------------------------------------------------------------- app updates
export type Release = { tag: string; build: number; version: string; url: string; published: string | null;
  apk?: { name: string; api: string; download: string; size: number } };

/** Newest phone build on the repo's Releases page (private repo: needs the read-only token). */
export async function latestPhoneRelease(repo: string, token: string): Promise<Release | null> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Repository must look like "owner/name"');
  type R = { tag_name: string; html_url: string; published_at: string | null; draft: boolean; assets?: Asset[] };
  let list: R[];
  try {
    list = await getJson<R[]>(`https://api.github.com/repos/${repo}/releases?per_page=20`, ghHeaders(token, "application/vnd.github+json"));
  } catch (e) {
    const msg = (e as Error).message;
    if (/HTTP (401|403|404)/.test(msg)) throw new Error("GitHub didn't allow reading the releases: check the repository name and token.");
    throw e;
  }
  return parseReleases(list);
}

type Asset = { name: string; url: string; browser_download_url: string; size: number };
export function parseReleases(list: { tag_name: string; html_url: string; published_at: string | null; draft?: boolean; assets?: Asset[] }[]): Release | null {
  const rel = list.filter((r) => !r.draft && /^phone-v/.test(r.tag_name)).map((r) => {
    const m = r.tag_name.match(/^phone-v([\d.]+)(?:-b(\d+))?/);
    const a = (r.assets ?? []).find((x) => /\.apk$/i.test(x.name));
    // the build number is in the tag (phone-v0.2.0-b123) or, for a release made from a plain tag (phone-v0.2.0), in
    // the APK's own name (ProjectInvest-0.2.0-123.apk): without it such a release would never count as newer
    const build = Number(m?.[2] ?? a?.name.match(/-(\d+)\.apk$/i)?.[1] ?? 0);
    return { tag: r.tag_name, version: m?.[1] ?? "?", build, url: r.html_url, published: r.published_at,
             apk: a ? { name: a.name, api: a.url, download: a.browser_download_url, size: a.size } : undefined };
  });
  rel.sort((a, b) => b.build - a.build || (b.published ?? "").localeCompare(a.published ?? ""));
  return rel[0] ?? null;
}

/**
 * Is this the release's own APK on GitHub (the asset API or the download page of `repo`, over https)? Only such an
 * address is handed to the installer, and the token only ever goes to GitHub's API (AppUpdatePlugin.java checks too).
 */
export function assetUrlOk(repo: string, url: string, kind: "api" | "download"): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  const [owner, name] = repo.toLowerCase().split("/");
  const path = u.pathname.toLowerCase();
  if (kind === "api") return u.hostname === "api.github.com" && path.startsWith(`/repos/${owner}/${name}/releases/assets/`);
  return u.hostname === "github.com" && path.startsWith(`/${owner}/${name}/releases/download/`) && /\.apk$/.test(path);
}

// ---------------------------------------------------------------- in-app install
type Progress = { done: number; total: number };
const AppUpdate = registerPlugin<{
  canInstall(): Promise<{ allowed: boolean }>;
  openInstallSettings(): Promise<void>;
  install(o: { url: string; token?: string }): Promise<void>;
  addListener(e: "progress", fn: (p: Progress) => void): Promise<{ remove: () => Promise<void> }>;
}>("AppUpdate");

/** The repository this app was built from (set at build time), or the one typed in Settings. */
export async function updateRepo(): Promise<string> {
  const typed = (await getDevice()).github_repo.trim();
  return typed || __APP_REPO__;
}
const CHECKED = "pi.update.checked", FOUND = "pi.update.found", CHECK_MS = 12 * 3600000;
/**
 * A newer phone build than this one, or null. `auto`: the check when the app opens, at most every 12 hours and
 * silent on errors (no network, a private repository without its token). One found stays offered until it is installed.
 */
export async function newerRelease(auto = false): Promise<Release | null> {
  if (auto) {
    if (!isNative()) return null;
    const last = Number((await store.get(CHECKED)) ?? 0);
    if (Date.now() - last < CHECK_MS) {
      const f = await store.getJson<Release | null>(FOUND, null);
      return f && f.build > (__APP_BUILD_NUM__ || 0) ? f : null;
    }
  }
  const repo = await updateRepo();
  if (!repo) { if (auto) return null; throw new Error('This build does not know its repository: enter it below, like "owner/ProjectInvest".'); }
  try {
    const r = await latestPhoneRelease(repo, (await secrets.githubToken()) ?? "");
    const newer = r && r.build > (__APP_BUILD_NUM__ || 0) ? r : null;
    if (auto) { await store.setJson(FOUND, newer); await store.set(CHECKED, String(Date.now())); }
    return newer;
  } catch (e) { if (auto) return null; throw e; }
}
/**
 * Downloads the release's APK and opens Android's installer (the user taps "Update" there; the app's data stays).
 * The first time, Android must allow this app to install updates: its setting opens, and the user comes back and
 * taps Update again.
 */
export async function installRelease(r: Release, onProgress?: (p: Progress) => void): Promise<"installing" | "allow-first"> {
  if (!r.apk) throw new Error("This release has no app file yet (it is still being built): try again in a few minutes.");
  if (!(await AppUpdate.canInstall()).allowed) { await AppUpdate.openInstallSettings(); return "allow-first"; }
  const token = (await secrets.githubToken()) ?? "";
  const repo = await updateRepo();
  const url = token ? r.apk.api : r.apk.download;
  if (!assetUrlOk(repo, url, token ? "api" : "download")) throw new Error("This release's app file is not on the app's own GitHub page, so it was not downloaded.");
  const sub = onProgress ? await AppUpdate.addListener("progress", onProgress) : null;
  try { await AppUpdate.install(token ? { url, token } : { url }); }
  finally { await sub?.remove(); }
  return "installing";
}
