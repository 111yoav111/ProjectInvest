// App updates: find the newest phone build on the repo's Releases page.
import { getJson } from "./http";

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
