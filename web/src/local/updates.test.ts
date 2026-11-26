import { describe, expect, it } from "vitest";
import { assetUrlOk, parseReleases } from "./updates";

const repo = "owner/ProjectInvest";
describe("update download address", () => {
  it("accepts the repository's own release asset", () => {
    expect(assetUrlOk(repo, "https://api.github.com/repos/owner/ProjectInvest/releases/assets/123", "api")).toBe(true);
    expect(assetUrlOk(repo, "https://github.com/Owner/projectinvest/releases/download/phone-v1.0.0-b5/ProjectInvest.apk", "download")).toBe(true);
  });
  it("refuses anything else", () => {
    for (const [u, k] of [
      ["http://api.github.com/repos/owner/ProjectInvest/releases/assets/1", "api"],
      ["https://api.github.com.evil.example/repos/owner/ProjectInvest/releases/assets/1", "api"],
      ["https://api.github.com/repos/other/ProjectInvest/releases/assets/1", "api"],
      ["https://api.github.com/repos/owner/ProjectInvest-x/releases/assets/1", "api"],
      ["https://x" + "@api.github.com/repos/owner/ProjectInvest/releases/assets/1", "api"],
      ["https://github.com/owner/ProjectInvest/releases/download/v1/app.apk", "api"],
      ["https://github.com/other/ProjectInvest/releases/download/v1/app.apk", "download"],
      ["https://github.com/owner/ProjectInvest/releases/download/v1/app.zip", "download"],
      ["https://example.com/owner/ProjectInvest/releases/download/v1/app.apk", "download"],
      ["not a url", "download"],
    ] as const) expect(assetUrlOk(repo, u, k), u).toBe(false);
  });
  it("picks the newest phone build", () => {
    const r = parseReleases([
      { tag_name: "phone-v0.12.0-b40", html_url: "h1", published_at: "2026-01-01", assets: [] },
      { tag_name: "phone-v0.13.0-b41", html_url: "h2", published_at: "2026-02-01",
        assets: [{ name: "ProjectInvest.apk", url: "https://api.github.com/repos/owner/ProjectInvest/releases/assets/9", browser_download_url: "https://github.com/owner/ProjectInvest/releases/download/phone-v0.13.0-b41/ProjectInvest.apk", size: 1 }] },
      { tag_name: "pc-v9", html_url: "h3", published_at: "2026-03-01" },
    ]);
    expect(r?.build).toBe(41);
    expect(assetUrlOk(repo, r!.apk!.api, "api") && assetUrlOk(repo, r!.apk!.download, "download")).toBe(true);
  });
});
