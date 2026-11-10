// Phone advisor: the AI runs in a Claude Code cloud session (Claude app), not on
// the phone. The app hands over a COMPACT prompt and gets the report back either
// from a private GitHub branch (automatic) or as a pasted code (manual).
import type { ReportBody, Settings, Snapshot } from "../api";
import { getJson } from "./http";

export type Share = "weights" | "full";
export type ReportsVia = "github" | "code";

const pct = (x: number | null | undefined, d = 1) => (x == null || !isFinite(x) ? "?" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(d)}%`);
const w = (x: number) => `${(x * 100).toFixed(1)}%`;

/** One line per holding, ~15 tokens each. `weights` shares no money amounts. */
export function buildPrompt(args: {
  question: string; snap: Snapshot; settings: Settings; watchlist: string[];
  share: Share; reportsVia: ReportsVia; date?: string;
}): string {
  const { question, snap, settings, watchlist, share, reportsVia } = args;
  const date = args.date ?? new Date().toISOString().slice(0, 10);
  const cur = snap.base_currency;
  const rows = snap.holdings.map((h) => {
    const parts = [h.ticker, w(h.weight)];
    if (h.pl_pct != null) parts.push(`pl${pct(h.pl_pct, 0)}`);
    if (share === "full") parts.push(`${+h.shares.toFixed(4)}sh`, h.avg_cost != null ? `@${+h.avg_cost.toFixed(2)}${h.currency}` : "@?", `=${Math.round(h.value)}${cur}`);
    if (h.sector) parts.push(h.sector);
    return parts.join(" ");
  });
  if (snap.cash_value > 0) rows.push(`Cash ${w(snap.cash_value / (snap.total_value || 1))}${share === "full" ? ` =${Math.round(snap.cash_value)}${cur}` : ""}`);
  const p = settings.profile;
  const profile = p.configured
    ? [`risk=${p.risk_tolerance}`, `horizon=${p.horizon}`, p.styles.length ? `styles=${p.styles.join(",")}` : "",
       p.avoid_sectors.length ? `avoid=${p.avoid_sectors.join(",")}` : "", p.max_position_pct ? `max_pos=${p.max_position_pct}%` : "",
       p.notes ? `notes="${p.notes.slice(0, 200)}"` : ""].filter(Boolean).join(" ")
    : "not set (stay neutral)";
  return [
    `/invest [phone reports=${reportsVia}] ${question.trim()}`,
    `Portfolio (${share === "full" ? "full" : "weights only"}, base ${cur}, ${date}${share === "full" ? `, total ${Math.round(snap.total_value)}${cur}` : ""}):`,
    rows.length ? rows.join(" | ") : "(empty)",
    `Profile: ${profile}`,
    watchlist.length ? `Watchlist: ${watchlist.slice(0, 30).join(", ")}` : "",
  ].filter(Boolean).join("\n");
}

// ---------------------------------------------------------------- report codes
// Format: "PIR1:" + base64url(deflate-raw(JSON)). Made by `python -m invest.tools report pack`.
export type Packed = { v: 1; title: string; kind?: string; tickers?: string[]; created_at?: string; body: ReportBody };

function b64urlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64url(b: Uint8Array): string {
  let s = "";
  b.forEach((x) => { s += String.fromCharCode(x); });
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const buf = await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream)).arrayBuffer();
  return new Uint8Array(buf);
}

export async function decodeReport(code: string): Promise<Packed> {
  const m = code.trim().match(/PIR1:([A-Za-z0-9_-]+)/);
  if (!m) throw new Error("No report code found. It starts with PIR1:");
  let json: string;
  try {
    json = new TextDecoder().decode(await pipe(b64urlToBytes(m[1]), new DecompressionStream("deflate-raw")));
  } catch {
    throw new Error("The code is incomplete or damaged. Copy the whole PIR1: line again.");
  }
  const p = JSON.parse(json) as Packed;
  if (p.v !== 1 || !p.body || typeof p.body.summary !== "string") throw new Error("Not a ProjectInvest report");
  return p;
}

export async function encodeReport(p: Packed): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(p));
  return "PIR1:" + bytesToB64url(await pipe(bytes, new CompressionStream("deflate-raw")));
}

// ---------------------------------------------------------------- GitHub sync
// The cloud session commits each report to `reports/<id>.json` on a dedicated
// branch of your PRIVATE repo. The phone reads them with a read-only token.
export type GitHubCfg = { repo: string; branch: string; token: string };
type Entry = { name: string; path: string; sha: string; type: string };

export async function listRemoteReports(cfg: GitHubCfg): Promise<Entry[]> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo)) throw new Error('Repository must look like "owner/name"');
  const url = `https://api.github.com/repos/${cfg.repo}/contents/reports?ref=${encodeURIComponent(cfg.branch)}`;
  try {
    const items = await getJson<Entry[]>(url, ghHeaders(cfg.token, "application/vnd.github+json"));
    return items.filter((e) => e.type === "file" && e.name.endsWith(".json")).sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) {
    const msg = (e as Error).message;
    if (msg.includes("HTTP 404")) return [];                     // branch or folder not created yet
    if (msg.includes("HTTP 401") || msg.includes("HTTP 403")) throw new Error("GitHub rejected the token. It needs read access (Contents: Read) to this repository.");
    throw e;
  }
}

export async function fetchRemoteReport(cfg: GitHubCfg, e: Entry): Promise<Packed> {
  const url = `https://api.github.com/repos/${cfg.repo}/contents/${e.path}?ref=${encodeURIComponent(cfg.branch)}`;
  const p = await getJson<Packed>(url, ghHeaders(cfg.token, "application/vnd.github.raw+json"));
  if (!p || p.v !== 1 || !p.body) throw new Error(`${e.name} is not a ProjectInvest report`);
  return p;
}

function ghHeaders(token: string, accept: string): Record<string, string> {
  const h: Record<string, string> = { Accept: accept, "X-GitHub-Api-Version": "2022-11-28" };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

// ---------------------------------------------------------------- app updates
export type Release = { tag: string; build: number; version: string; url: string; published: string | null };

/** Newest phone build on the repo's Releases page (private repo: needs the read-only token). */
export async function latestPhoneRelease(repo: string, token: string): Promise<Release | null> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Repository must look like "owner/name"');
  type R = { tag_name: string; html_url: string; published_at: string | null; draft: boolean };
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

export function parseReleases(list: { tag_name: string; html_url: string; published_at: string | null; draft?: boolean }[]): Release | null {
  const rel = list.filter((r) => !r.draft && /^phone-v/.test(r.tag_name)).map((r) => {
    const m = r.tag_name.match(/^phone-v([\d.]+)(?:-b(\d+))?/);
    return { tag: r.tag_name, version: m?.[1] ?? "?", build: Number(m?.[2] ?? 0), url: r.html_url, published: r.published_at };
  });
  rel.sort((a, b) => b.build - a.build || (b.published ?? "").localeCompare(a.published ?? ""));
  return rel[0] ?? null;
}
