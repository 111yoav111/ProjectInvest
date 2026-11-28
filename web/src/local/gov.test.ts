// The phone's port of the PC's contracts code (backend/invest/tools/gov.py), on the PC's own fixture
// (tests/contracts_fixture.json there, copied here as gov.fixture.json): same inputs, same outputs.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { ambiguous, broken, coreName, pickRecipient, shapeContracts, stockContracts, type Pick, type Recipient } from "./gov";
import { setHttp, setHttpPost } from "./http";

type Fx = {
  today: string; recipients: Record<string, { company: string; results: Recipient[] }>; picks: Record<string, Pick | null>;
  answers: { years: object[]; agencies: object[]; award: object }; contracts_out: unknown; contracts_early: unknown;
  ambiguous: Record<string, boolean>; broken: { years: { fy: number; amount: number }[]; out: boolean };
};
const fx = JSON.parse(readFileSync(new URL("./gov.fixture.json", import.meta.url), "utf8")) as Fx;

describe("government contracts (port of gov.py)", () => {
  afterEach(() => { setHttp(async () => ({ status: 599, data: null })); setHttpPost(async () => ({ status: 599, data: null })); });

  it("names compare without their suffixes, like the PC", () => {
    expect(coreName("NVIDIA Corporation")).toBe("nvidia");
    expect(coreName("Lockheed Martin Corp.")).toBe("lockheed martin");
    expect(coreName("Alphabet Inc. Class A")).toBe("alphabet");
    expect(coreName("Coca-Cola Company (The)")).toBe("coca-cola");
  });

  it("picks the same recipient as the PC, and none for a look-alike name", () => {
    for (const [k, v] of Object.entries(fx.recipients)) expect(pickRecipient(v.company, v.results)).toEqual(fx.picks[k]);
    expect(ambiguous(fx.picks.name!, ["OH", "TX"])).toBe(fx.ambiguous.two_states);
    expect(ambiguous(fx.picks.name!, ["OH", "OH"])).toBe(fx.ambiguous.same_state);
    expect(ambiguous({ money: [9, 1] }, ["OH", "TX"])).toBe(fx.ambiguous.small_second);
  });

  it("adds up the same numbers as the PC", () => {
    type P = Parameters<typeof shapeContracts>;
    const a = fx.answers as unknown as { years: P[1]; agencies: P[2]; award: P[3] };
    expect(shapeContracts(fx.picks.parent!, a.years, a.agencies, a.award, fx.today)).toEqual(fx.contracts_out);
    expect(shapeContracts(fx.picks.parent!, a.years, a.agencies, { results: [] }, "2027-02-01")).toEqual(fx.contracts_early);
    expect(shapeContracts(fx.picks.parent!, [{ results: [] }], [], { results: [] }, fx.today)).toBeNull();
    expect(broken(fx.broken.years)).toBe(fx.broken.out);
  });

  it("fails closed when USAspending ignores a filter", async () => {
    setHttpPost(async (url) => ({ status: 200, data: url.endsWith("/recipient/")
      ? { results: fx.recipients.parent.results }
      : { results: [], messages: ["The following filters from the request were not used: {'recipient_id'}."] } }));
    setHttp(async () => ({ status: 200, data: { location: { state_code: "VA" } } }));
    await expect(stockContracts("Acme Defense Systems Inc.", fx.today)).rejects.toThrow(/did not apply a filter/);
  });

  it("reads the recipient, then its years, agencies and largest new award, filtered by its id and UEI", async () => {
    const bodies: { url: string; body: Record<string, unknown> }[] = [];
    setHttpPost(async (url, body) => {
      bodies.push({ url, body: body as Record<string, unknown> });
      const id = JSON.stringify(body).match(/"recipient_id":"([^"]+)"/)?.[1];
      const k = id === "h1-P" ? 0 : 1;
      if (url.endsWith("/recipient/")) return { status: 200, data: { results: fx.recipients.parent.results } };
      if (url.includes("spending_over_time")) return { status: 200, data: fx.answers.years[k] };
      if (url.includes("awarding_agency")) return { status: 200, data: fx.answers.agencies[k] };
      return { status: 200, data: fx.answers.award };
    });
    setHttp(async () => ({ status: 200, data: { location: { state_code: "VA" } } }));
    expect(await stockContracts("Acme Defense Systems, Inc.", "2026-11-28")).toEqual(fx.contracts_out);
    const award = bodies.find((b) => b.url.includes("spending_by_award"))!.body as { filters: { recipient_search_text: string[] } };
    expect(award.filters.recipient_search_text).toEqual(["AAAAAAAAAAA1", "AAAAAAAAAAA3"]);
  });
});
