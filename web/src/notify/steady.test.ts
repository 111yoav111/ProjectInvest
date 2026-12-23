// What the phone must never lose or say twice: a stock without a price, a run cut short, the phone's own clock, an update found.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { heldOf } from "./client";
import { check, flushNotes, queueNotes, saveConfig, type Config, type Env, type Note } from "./watch";
import { specOf } from "../widget/client";
import { defaultConfig } from "../widget/model";
import type { Snapshot } from "../api";

const HOUR = 3600000, cfg: Config = { enabled: true, tickers: ["NVDA"], names: {}, officials: true, insiders: false, news: false };
function phone(start: number) {
  const kv = new Map<string, string>(), notes: Note[] = [];
  let now = start;
  const env: Env = { get: async () => ({ status: 200, text: "[]" }), kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) }, notify: (n) => { notes.push(...n); }, now: () => now };
  return { env, kv, notes, to: (ms: number) => { now = ms; } };
}
const note = (id: number): Note => ({ id, title: `Alert ${id}`, body: "" });

describe("a stock whose price did not load", () => {
  const h = { ticker: "AAA", name: "Aaa", shares: 2, price: 10, value: 20, cost: 15, prev_close: 9, day_change: 2 };
  const snap = (over = {}) => ({ base_currency: "USD", cash_value: 0, holdings: [h], missing_quotes: ["BBB"], ...over }) as unknown as Snapshot;
  it("stays watched and keeps its last line on the widget", () => {
    expect(heldOf(snap()).map((x) => x.ticker)).toEqual(["AAA", "BBB"]);
    const sold = { t: "CCC", sh: 1, fx: 1, cost: 1, p: 1, pc: 1 }, away = { t: "BBB", sh: 3, fx: 1, cost: 30, p: 11, pc: 10 };
    expect(specOf(snap(), defaultConfig(), [away, sold]).holdings.map((x) => [x.t, x.sh])).toEqual([["AAA", 2], ["BBB", 3]]);
    expect(specOf(snap({ missing_quotes: [] }), defaultConfig(), [away]).holdings.map((x) => x.t)).toEqual(["AAA"]);          // sold: gone
  });
});

describe("one notification for what waited", () => {
  const night = Date.UTC(2026, 2, 10, 23), morning = Date.UTC(2026, 2, 11, 7, 30);
  it("what came in overnight is told once, in the first check after quiet hours", async () => {
    const p = phone(night);
    saveConfig(p.env, { ...cfg, quiet: [22, 7], tz: 0 });
    queueNotes(p.env, [note(1), note(2)]);
    await check(p.env);
    expect(p.notes).toEqual([]);
    p.to(morning);
    await check(p.env);
    expect(p.notes.map((n) => n.title)).toEqual(["Alert 1 · +1 more"]);
  });
  it("what a run cut short had queued is still told, once", async () => {
    const p = phone(morning);
    saveConfig(p.env, cfg);
    queueNotes(p.env, [note(3)]);
    p.kv.set("lease", String(morning - 6 * HOUR));                      // Android stopped that run
    await check(p.env);
    expect(p.notes.map((n) => n.title)).toEqual(["Alert 3"]);
  });
  it("quiet hours follow the phone's clock after a flight, before the app is opened again", () => {
    const p = phone(Date.UTC(2026, 2, 10, 15));                         // 11:00 in New York, midnight in Tokyo
    saveConfig(p.env, { ...cfg, quiet: [22, 7], tz: -240 });
    queueNotes(p.env, [note(4)]);
    p.kv.set("tzNow", "540");
    expect(flushNotes(p.env)).toBeNull();
    p.kv.set("tzNow", "-240");
    expect(flushNotes(p.env)?.title).toBe("Alert 4");
  });
});

describe("an update found stays offered", () => {
  beforeEach(() => { vi.resetModules(); vi.useFakeTimers({ now: Date.UTC(2026, 2, 10) }); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.doUnmock("../device"); });
  it("on every opening until it is installed, with one request per 12 hours", async () => {
    vi.doMock("../device", () => ({ isNative: () => true, getDevice: async () => ({ github_repo: "owner/ProjectInvest" }), secrets: { githubToken: async () => "" } }));
    const { memoryKV, setKV } = await import("../local/storage"), { setHttp } = await import("../local/http"), { newerRelease } = await import("../local/updates");
    setKV(memoryKV());
    let asked = 0;
    setHttp(async () => { asked++; return { status: 200, data: [{ tag_name: "phone-v9.0.0-b900", html_url: "h", published_at: "2026-03-01", assets: [] }] }; });
    vi.stubGlobal("__APP_BUILD_NUM__", 100);
    expect((await newerRelease(true))?.build).toBe(900);
    expect((await newerRelease(true))?.build).toBe(900);
    expect(asked).toBe(1);
  });
});
