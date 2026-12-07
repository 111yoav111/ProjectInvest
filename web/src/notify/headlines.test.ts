// Which headlines are news. A busy stock (NVDA) has dozens a day that only mention a topic: questions, opinion,
// the market's day, other companies' news naming it. These are pinned: real news alerts, talk does not.
import { describe, expect, it } from "vitest";
import { newsAlerts, type Listed, type MarketConfig } from "./market";
import { newsItems } from "./watch";

const SET: [boolean, string][] = [
  [true, "Nvidia CEO Jensen Huang steps down, CFO named interim chief"],
  [true, "Nvidia to acquire AI software startup for $2 billion"],
  [true, "China opens antitrust probe into Nvidia over Mellanox deal"],
  [true, "US tightens export controls on Nvidia H20 chips to China"],
  [true, "Nvidia cuts revenue forecast as China sales slump"],
  [true, "Nvidia hit with class action over crypto revenue disclosures"],
  [true, "Nvidia's China probe deepens as regulators question executives"],
  [true, "EU regulators fine Nvidia $1.2 billion over AI chip bundling"],
  [false, "Is Nvidia stock a buy amid China export worries?"],
  [false, "3 AI Stocks to Buy Despite Tariff Fears: Nvidia, AMD, Broadcom"],
  [false, "Nvidia stock: What the China export ban means for investors"],
  [false, "Stock market today: Dow, S&P 500 slip as Nvidia drags tech amid tariff worries"],
  [false, "Microsoft to acquire stake in AI startup backed by Nvidia"],
  [false, "Super Micro shares plunge after auditor resigns; Nvidia partner in focus"],
  [false, "Jim Cramer on Nvidia: the antitrust probe is noise"],
  [false, "Why Nvidia's export curbs may not matter as much as you think"],
  [false, "Nvidia faces antitrust probe: what it means for the stock"],
  [false, "Nvidia's Huang says tariffs won't hurt demand"],
  [false, "TSMC, a key Nvidia supplier, faces US probe over Huawei chips"],
  [false, "Former Nvidia engineer charged with stealing trade secrets"],
  [false, "Nvidia investors: lead plaintiff deadline approaching in class action"],
  [false, "Trump says he may let Nvidia sell Blackwell chips to China despite export restrictions"],
  [false, "Opinion: Nvidia's sanction troubles are overblown"],
  [false, "Recalling Nvidia's 2018 crypto crash: lessons for today"],
  [false, "Week ahead: Nvidia earnings, Fed minutes, tariff deadline"],
  [false, "Nvidia vs. AMD: who wins the AI chip war if tariffs bite?"],
  [false, "Can Nvidia survive the DOJ antitrust investigation? Experts weigh in"],
  [false, "Nvidia earnings: CEO Jensen Huang returns as keynote speaker at GTC"],
  [false, "Nasdaq falls as Nvidia, Apple, Tesla slide on tariff news"],
  [false, "Nvidia stock rises after Nvidia-backed CoreWeave agrees to buy Core Scientific"],
];
const NOW = Date.UTC(2026, 5, 3, 15), PUB = NOW - 600000;
const CHUNK: Listed[] = [["NVDA", "NVIDIA Corporation", "nasdaq", 4e12], ["MSFT", "Microsoft Corporation", "nasdaq", 3e12], ["AMD", "Advanced Micro Devices, Inc.", "nasdaq", 3e11],
  ["TSM", "Taiwan Semiconductor Manufacturing", "nyse", 1e12], ["SMCI", "Super Micro Computer, Inc.", "nasdaq", 3e10], ["AAPL", "Apple Inc.", "nasdaq", 3e12],
  ["TSLA", "Tesla, Inc.", "nasdaq", 1e12], ["CRWV", "CoreWeave, Inc.", "nasdaq", 5e10]];
const CFG = { since: 0, topics: ["move", "solvency", "delisting", "accounting", "incident", "investigation", "regulator", "legal", "lawsuit", "leadership", "deal", "outlook", "trade rules"] } as unknown as MarketConfig;

describe("which headlines are news", () => {
  it("your stocks: every real NVDA story alerts, the talk around it does not", () => {
    const got = SET.map(([, title]) => newsItems("NVDA", "NVIDIA Corporation", [{ uuid: title, title, link: "https://x", providerPublishTime: PUB / 1000 }]).length > 0);
    expect(SET.filter(([real], i) => real && !got[i]).map(([, t]) => t)).toEqual([]);         // nothing real is lost
    expect(SET.filter(([real], i) => !real && got[i]).map(([, t]) => t)).toEqual([]);         // no noise
  });
  it("the whole market: the same, and only the company the news is about", () => {
    const of = (title: string) => newsAlerts([{ title, link: "https://x", guid: title, pub: PUB }], CHUNK, CFG, NOW).map((a) => a.ticker);
    expect(SET.filter(([real, t]) => real && !of(t).includes("NVDA")).map(([, t]) => t)).toEqual([]);
    expect(SET.filter(([real, t]) => !real && of(t).includes("NVDA")).map(([, t]) => t)).toEqual([]);
    expect(of("Microsoft to acquire stake in AI startup backed by Nvidia")).toEqual([]);     // a stake is not a takeover; Nvidia only backs it
    expect(of("Super Micro auditor resigns, shares halted")).toEqual(["SMCI"]);
  });
});
