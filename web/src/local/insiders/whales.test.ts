import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setHttp, setHttpRaw } from "../http";
import { secGate } from "./sec";
import { businessDays, changes, cusipFor, famous, famousHolders, fund, fundHistory, fundSearch, hits, issuerKey, merged, niceName, parse13f, positionHistory, tableRows, resetWhales, kept, stakeRow, subjectCik, whaleRows, whales } from "./whales";

// no real 1/8 s between the SEC answers here (the gate's spacing is not what these tests check): fast, no timing margin
beforeAll(() => { secGate.gap = 0; });
afterAll(() => { secGate.gap = 125; });

// The same samples as the PC's tests/test_whales.py: both apps must give the same rows.
const FORM4 = `<?xml version="1.0"?>
<ownershipDocument>
  <issuer><issuerCik>0000797468</issuerCik><issuerName>OCCIDENTAL PETROLEUM CORP</issuerName><issuerTradingSymbol>OXY</issuerTradingSymbol></issuer>
  <reportingOwner><reportingOwnerId><rptOwnerName>BERKSHIRE HATHAWAY INC</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship><isTenPercentOwner>1</isTenPercentOwner></reportingOwnerRelationship></reportingOwner>
  <nonDerivativeTable>
    <nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-11-24</value></transactionDate><transactionCoding><transactionCode>P</transactionCode></transactionCoding>
      <transactionAmounts><transactionShares><value>1000000</value></transactionShares><transactionPricePerShare><value>50</value></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts>
      <postTransactionAmounts><sharesOwnedFollowingTransaction><value>265000000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction>
    <nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-11-25</value></transactionDate><transactionCoding><transactionCode>P</transactionCode></transactionCoding>
      <transactionAmounts><transactionShares><value>500000</value></transactionShares><transactionPricePerShare><value>52</value></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts>
      <postTransactionAmounts><sharesOwnedFollowingTransaction><value>265500000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction>
    <nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-11-25</value></transactionDate><transactionCoding><transactionCode>G</transactionCode></transactionCoding>
      <transactionAmounts><transactionShares><value>9000000</value></transactionShares><transactionPricePerShare><value>52</value></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode></transactionAmounts>
      <postTransactionAmounts><sharesOwnedFollowingTransaction><value>256500000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction>
  </nonDerivativeTable>
</ownershipDocument>`;
const TABLE = (a: number, sa: number, b: number, sb: number, extra = "") => `<?xml version="1.0"?>
<informationTable xmlns="http://www.sec.gov/edgar/document/thirteenf/informationtable">
  <infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>037833100</cusip><value>${a}</value>
    <shrsOrPrnAmt><sshPrnamt>${sa}</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>
  <infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>037833100</cusip><value>100</value>
    <shrsOrPrnAmt><sshPrnamt>10</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>
  <infoTable><nameOfIssuer>BANK AMER CORP</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>060505104</cusip><value>${b}</value>
    <shrsOrPrnAmt><sshPrnamt>${sb}</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>
  ${extra}
</informationTable>`;
const CONTACT = "Test Person test@example.org";

afterEach(() => resetWhales());

describe("whale alerts", () => {
  it("turns a Form 4 into one row per side, open-market trades only", () => {
    const rows = whaleRows(FORM4, "https://www.sec.gov/x-index.htm", "2026-11-26");
    expect(rows.length).toBe(1);                                   // the gift (code G) is not a trade
    const r = rows[0];
    expect([r.side, r.ticker, r.company, r.who]).toEqual(["buy", "OXY", "Occidental Petroleum Corp", "Berkshire Hathaway Inc"]);
    expect(r.value).toBe(1_000_000 * 50 + 500_000 * 52);
    expect(r.shares).toBe(1_500_000);
    expect([r.price, r.date, r.famous, r.role]).toEqual([Math.round((76_000_000 / 1_500_000) * 1e4) / 1e4, "2026-11-25", true, "10% owner"]);
    expect(whaleRows(FORM4, "u", "2026-11-26", 100_000_000)).toEqual([]);
  });

  it("names a 13D's filer and its listed company", () => {
    const h = { _id: "0001193125-26-000001:primary_doc.xml", _source: { form: "SCHEDULE 13D/A", file_date: "2026-11-26", adsh: "0001193125-26-000001",
      display_names: ["ICAHN CARL C  (CIK 0000921669)", "XYZ CORP  (XYZ, XYZW)  (CIK 0000012345)"] } };
    expect(stakeRow(h, null)).toBeNull();                            // no SUBJECT COMPANY read: no row, never a guess
    const r = stakeRow(h, 12345);
    expect(r).toEqual({ kind: "stake", form: "13D", amended: true, who: "Icahn Carl C", famous: true, ticker: "XYZ", company: "Xyz Corp",
      filed: "2026-11-26", date: "2026-11-26", url: "https://www.sec.gov/Archives/edgar/data/12345/000119312526000001/0001193125-26-000001-index.htm" });
    expect(stakeRow({ _source: { form: "SC 13G", display_names: ["SOMEONE  (CIK 0000000001)"] } }, 1)).toBeNull();
  });

  it("treats a partial search answer as an error, not an empty day", () => {
    expect(() => hits({ timed_out: true, hits: { hits: [] } })).toThrow();
    expect(hits({ hits: { total: { value: 2 }, hits: [{}, {}] } })[0]).toBe(2);
  });

  it("skips the weekend", () => {
    expect(businessDays(new Date("2026-11-30T17:00:00Z"), 3)).toEqual(["2026-11-30", "2026-11-27", "2026-11-26"]);
  });

  it("needs the user's own contact and asks nothing without it", () => {
    let asked = 0;
    setHttp(async () => { asked++; return { status: 200, data: {} }; });
    expect(whales("").needs_contact).toBeTruthy();
    expect(asked).toBe(0);
  });

  it("reads the day's filings with the contact and shows the whale", async () => {
    const uas: string[] = [];
    setHttp(async (url, h) => {
      uas.push(h?.["User-Agent"] ?? "");
      const four = url.includes("forms=4&");
      return { status: 200, data: { hits: { total: { value: four ? 1 : 0 }, hits: four ? [{ _id: "0000000001-26-000001:f.xml", _source: { form: "4", ciks: ["1", "797468"], file_date: "2026-11-26" } }] : [] } } };
    });
    setHttpRaw(async () => ({ status: 200, data: FORM4, headers: {} }));
    whales(CONTACT, 1, new Date("2026-11-26T17:00:00Z"));
    for (let i = 0; i < 50 && whales(CONTACT).partial; i++) await new Promise((r) => setTimeout(r, 20));
    const a = whales(CONTACT);
    expect(a.rows.map((r) => r.ticker)).toEqual(["OXY"]);
    expect(uas.every((u) => u.includes("test@example.org"))).toBe(true);
  });
});

describe("big investors (13F)", () => {
  it("sums a security's lines and follows the shares for changes", () => {
    const now = parse13f(TABLE(9900, 990, 500, 50, '<infoTable><nameOfIssuer>NEW CO</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>111111111</cusip><value>300</value>'
      + '<shrsOrPrnAmt><sshPrnamt>30</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt><putCall>Put</putCall></infoTable>'));
    const apple = now.find((r) => r.cusip === "037833100")!;
    expect([apple.value, apple.shares, apple.name]).toEqual([10_000, 1000, "Apple Inc"]);
    const split = changes([{ ...apple, shares: 4000, value: 11_000 }], [apple])[0][0];
    expect([split.change, split.split, split.change_pct]).toEqual(["same", "4:1", null]);           // a 4:1 split is not a buy
    const bought = changes([{ ...apple, shares: 4000, value: 40_000 }], [apple])[0][0];
    expect([bought.change, bought.split]).toEqual(["added", null]);
    const before = parse13f(TABLE(8000, 800, 1000, 100, '<infoTable><nameOfIssuer>OLD CO</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>222222222</cusip><value>70</value>'
      + '<shrsOrPrnAmt><sshPrnamt>7</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>'));
    const [rows, gone] = changes(now, before);
    expect(Object.fromEntries(rows.map((r) => [r.cusip, r.change]))).toEqual({ "037833100": "added", "060505104": "reduced", "111111111": null });
    expect(rows.find((r) => r.cusip === "037833100")!.change_pct).toBe(Math.round((1000 / 810 - 1) * 1000) / 10);
    expect(gone.map((g) => [g.cusip, g.change])).toEqual([["222222222", "sold out"]]);
  });

  it("reads values before 2023 as thousands", () => {
    expect(parse13f(TABLE(1, 1, 2, 1), false).find((r) => r.cusip === "060505104")!.value).toBe(2000);
  });

  it("counts a 13F entry it cannot read instead of dropping it quietly, and reads thousands separators", () => {
    const bad = '<infoTable><nameOfIssuer>ODD CO</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>333333333</cusip><value>n/a</value>'
      + '<shrsOrPrnAmt><sshPrnamt>5</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>'
      + '<infoTable><nameOfIssuer>COMMA CO</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>444444444</cusip><value>1,250</value>'
      + '<shrsOrPrnAmt><sshPrnamt>2,000</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>';
    const { rows, bad: unread } = tableRows(TABLE(1, 1, 2, 1, bad));
    expect(unread).toBe(1);
    expect(rows.some((r) => r.cusip === "333333333")).toBe(false);
    const c = rows.find((r) => r.cusip === "444444444")!;
    expect([c.value, c.shares]).toEqual([1250, 2000]);
  });

  it("reads a namespaced (prefixed) table too", () => {
    const x = '<ns1:informationTable xmlns:ns1="x"><ns1:infoTable><ns1:nameOfIssuer>APPLE INC</ns1:nameOfIssuer><ns1:titleOfClass>COM</ns1:titleOfClass>'
      + '<ns1:cusip>037833100</ns1:cusip><ns1:value>5</ns1:value><ns1:shrsOrPrnAmt><ns1:sshPrnamt>2</ns1:sshPrnamt><ns1:sshPrnamtType>SH</ns1:sshPrnamtType></ns1:shrsOrPrnAmt></ns1:infoTable></ns1:informationTable>';
    expect(parse13f(x)).toEqual([{ name: "Apple Inc", class: "COM", cusip: "037833100", value: 5, shares: 2, unit: "SH", put_call: null }]);
  });
});

const HEADER = `<html><body><pre>&lt;SEC-HEADER&gt;0001193125-26-000001.hdr.sgml : 20261126
&lt;FILED-BY&gt;
&lt;COMPANY-DATA&gt;
&lt;CONFORMED-NAME&gt;BERKSHIRE HATHAWAY INC
&lt;CIK&gt;0001067983
&lt;/COMPANY-DATA&gt;
&lt;/FILED-BY&gt;
&lt;SUBJECT-COMPANY&gt;
&lt;COMPANY-DATA&gt;
&lt;CONFORMED-NAME&gt;OCCIDENTAL PETROLEUM CORP /DE/
&lt;CIK&gt;0000797468
&lt;/COMPANY-DATA&gt;
&lt;/SUBJECT-COMPANY&gt;</pre></body></html>`;
const STAKE = { _id: "0001193125-26-000001:x.htm", _source: { form: "SC 13G", file_date: "2026-11-26", adsh: "0001193125-26-000001", ciks: ["0001067983", "0000797468"],
  display_names: ["BERKSHIRE HATHAWAY INC  (BRK-B, BRK-A)  (CIK 0001067983)", "OCCIDENTAL PETROLEUM CORP  (OXY)  (CIK 0000797468)"] } };

describe("checked against the filings themselves (as on the PC)", () => {
  it("never takes a listed filer for the company its stake is in", () => {
    expect(subjectCik(HEADER)).toBe(797468);
    const r = stakeRow(STAKE, subjectCik(HEADER))!;
    expect([r.ticker, r.company, r.who, r.famous]).toEqual(["OXY", "Occidental Petroleum Corp", "Berkshire Hathaway Inc", true]);
  });

  it("reads names well but keeps what a title case would break", () => {
    expect(["AT&T INC", "3M CO", "BERKSHIRE HATHAWAY INC", "APPLE INC.", "ABC HOLDINGS LLC", "D.E. SHAW & CO", "McDonald Jane"].map(niceName))
      .toEqual(["AT&T Inc", "3M Co", "Berkshire Hathaway Inc", "Apple Inc.", "Abc Holdings LLC", "D.E. Shaw & Co", "McDonald Jane"]);
  });

  it("matches well-known names by whole words only", () => {
    expect(famous("BUFFETT WARREN E") && famous("Bill & Melinda Gates Foundation Trust")).toBe(true);
    expect(famous("Melinda Smith") || famous("Warren Buffetts Cafe LLC") || famous("Cohen Steven R")).toBe(false);
  });

  it("names every joint filer and shows one trade filed twice once", () => {
    const joint = FORM4.replace("</reportingOwner>", "</reportingOwner><reportingOwner><reportingOwnerId><rptOwnerName>BUFFETT WARREN E</rptOwnerName></reportingOwnerId>"
      + "<reportingOwnerRelationship><isOther>1</isOther><otherText>Controlling person</otherText></reportingOwnerRelationship></reportingOwner>");
    const r = whaleRows(joint, "u", "2026-11-26")[0];
    expect([r.who, r.role, r.joint, r.value]).toEqual(["Berkshire Hathaway Inc, Buffett Warren E", "10% owner, Controlling person", true, 76_000_000]);
    const m = merged([{ ...r, who: "Fund A LP", joint: false, famous: false, url: "1" }, { ...r, who: "Owner B", joint: false, famous: true, url: "2" }]);
    expect(m.length === 1 && m[0].who === "Fund A LP, Owner B" && m[0].famous).toBe(true);
  });

  it("never adds share classes together", () => {
    const two = FORM4.replace("<value>Common Stock</value></securityTitle>\n      <transactionDate><value>2026-11-25</value></transactionDate><transactionCoding><transactionCode>P",
      "<value>Class C Stock</value></securityTitle>\n      <transactionDate><value>2026-11-25</value></transactionDate><transactionCoding><transactionCode>P");
    expect(whaleRows(two, "u", "2026-11-26").map((r) => [r.security, r.value]).sort()).toEqual([["Class C Stock", 26_000_000], ["Common Stock", 50_000_000]]);
  });

  it("reads 5% filings through their header and counts filings it could not read", async () => {
    setHttp(async (url) => {
      const four = url.includes("forms=4&");
      return { status: 200, data: { hits: { total: { value: 1 }, hits: [four ? { _id: "0000000002-26-000002:y.xml", _source: { form: "4", ciks: ["2"], file_date: "2026-11-26" } } : STAKE] } } };
    });
    setHttpRaw(async (url) => ({ status: url.endsWith("-index-headers.html") ? 200 : 404, data: url.endsWith("-index-headers.html") ? HEADER : "", headers: {} }));
    whales(CONTACT, 1, new Date("2026-11-26T17:00:00Z"));
    for (let i = 0; i < 100 && whales(CONTACT).partial; i++) await new Promise((r) => setTimeout(r, 20));
    const a = whales(CONTACT);
    expect(a.rows.map((r) => [r.ticker, r.who])).toEqual([["OXY", "Berkshire Hathaway Inc"]]);
    expect(a.progress.failed).toBe(1);
  });
});

const cover = (amend = "", rows = 2, total = 0) => `<edgarSubmission xmlns="http://www.sec.gov/edgar/thirteenffiler"><formData><coverPage>${amend ? `<amendmentInfo><amendmentType>${amend}</amendmentType></amendmentInfo>` : ""}</coverPage>`
  + `<summaryPage><tableEntryTotal>${rows}</tableEntryTotal><tableValueTotal>${total}</tableValueTotal></summaryPage></formData></edgarSubmission>`;
const row = (name: string, cusip: string, value: number, shares: number) => `<infoTable><nameOfIssuer>${name}</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>${cusip}</cusip>`
  + `<value>${value}</value><shrsOrPrnAmt><sshPrnamt>${shares}</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>`;
const table = (...rows: string[]) => `<informationTable xmlns="http://www.sec.gov/edgar/document/thirteenf/informationtable">${rows.join("")}</informationTable>`;

describe("a fund (the PC's test)", () => {
  it("shows its latest quarter with amendments applied and checks the totals", async () => {
    const files: Record<string, [string, string, string]> = {
      "a-1": [cover("", 2, 30_000), "infotable.xml", table(row("APPLE INC", "037833100", 20_000, 100), row("AT&amp;T INC", "00206R102", 10_000, 500))],
      "a-2": [cover("NEW HOLDINGS", 1, 5_000), "x1.xml", table(row("CHUBB LIMITED", "H1467J104", 5_000, 20))],
      "b-1": [cover("", 2, 99), "t.xml", table(row("APPLE INC", "037833100", 15_000, 100), row("HP INC", "40434L105", 3_000, 100))],
    };
    const sub = { name: "BERKSHIRE HATHAWAY INC", filings: { recent: { form: ["13F-HR/A", "13F-HR", "10-K", "13F-HR"], accessionNumber: ["a-2", "a-1", "k-1", "b-1"],
      filingDate: ["2026-11-20", "2026-11-14", "2026-02-01", "2026-08-14"], reportDate: ["2026-09-30", "2026-09-30", "", "2026-06-30"] } } };
    const acc = (url: string) => Object.keys(files).find((k) => k.replace(/-/g, "") === url.split("/").slice(-2)[0])!;
    setHttp(async (url) => ({ status: 200, data: url.includes("submissions") ? sub
      : { directory: { item: [{ name: files[acc(url)][1] }, { name: "primary_doc.xml" }, { name: `${acc(url)}-index.htm` }] } } }));
    setHttpRaw(async (url) => ({ status: 200, data: url.endsWith("primary_doc.xml") ? files[acc(url)][0] : files[acc(url)][2], headers: {} }));
    const d = await fund(1067983, CONTACT);
    expect([d.name, d.period, d.previous_period, d.filed]).toEqual(["Berkshire Hathaway Inc", "2026-09-30", "2026-06-30", "2026-11-14"]);
    expect(d.holdings.map((h) => [h.name, h.change])).toEqual([["Apple Inc", "same"], ["AT&T Inc", "new"], ["Chubb Limited", "new"]]);
    expect(d.total).toBe(35_000);
    expect(d.holdings[0].weight).toBe(Math.round((20_000 / 35_000) * 1e4) / 100);
    expect(d.amended_since).toEqual(["2026-11-20 (new holdings)"]);
    expect(d.sold_out.map((g) => g.name)).toEqual(["Hp Inc"]);
    expect(d.warnings).toEqual([]);
    resetWhales();
    files["a-1"][0] = cover("", 3, 30_000);
    expect((await fund(1067983, CONTACT)).warnings![0]).toContain("says 3 rows but its table has 2");
  });
});

describe("13F reports kept in memory", () => {
  it("are the latest few read: an older one is read again when asked", async () => {
    resetWhales();
    kept.reports = 3;
    const asked: string[] = [];
    const sub = (cik: number) => ({ name: `FUND ${cik}`, filings: { recent: { form: ["13F-HR"], accessionNumber: [`c${cik}-1`], filingDate: ["2026-11-14"], reportDate: ["2026-09-30"] } } });
    setHttp(async (url) => {
      const cik = Number(url.match(/CIK0*(\d+)\.json/)?.[1] ?? 0);
      if (cik) return { status: 200, data: sub(cik) };
      asked.push(url.split("/").slice(-2)[0]);
      return { status: 200, data: { directory: { item: [{ name: "t.xml" }, { name: "primary_doc.xml" }] } } };
    });
    setHttpRaw(async (url) => ({ status: 200, data: url.endsWith("primary_doc.xml") ? cover("", 1, 1_000) : table(row("APPLE INC", "037833100", 1_000, 10)), headers: {} }));
    for (let c = 1; c <= 3; c++) await fund(c, CONTACT);
    await fund(1, CONTACT);                                  // still kept (and now the most recently used)
    expect(asked.filter((a) => a === "c11").length).toBe(1);
    await fund(4, CONTACT);                                  // one more: the least recently used (fund 2) goes
    await fund(1, CONTACT);
    expect(asked.filter((a) => a === "c11").length).toBe(1);
    await fund(2, CONTACT);
    expect(asked.filter((a) => a === "c21").length).toBe(2);
    kept.reports = 24;
  });
});

// ---------------------------------------------------------------- one position over the quarters (the PC's tests, same samples)
const APPLE = "037833100";
const pos = (shares: number, value: number, cusip = APPLE, put_call: string | null = null) =>
  ({ name: "Apple Inc", class: "COM", cusip, value, shares, unit: "SH", put_call });
const HISTORY: [string, ReturnType<typeof pos>[] | null][] = [
  ["2024-09-30", [pos(10, 900, "060505104")]],
  ["2024-12-31", [pos(100, 20_000)]],
  ["2025-03-31", [pos(150, 27_000)]],
  ["2025-06-30", [pos(150, 30_000)]],
  ["2025-09-30", [pos(600, 31_000)]],              // a 4:1 split: four times the shares, about the same value
  ["2025-12-31", null],
  ["2026-03-31", [pos(450, 25_000)]],
  ["2026-06-30", [pos(300, 18_000)]],
  ["2026-09-30", [pos(50, 400, APPLE, "Put")]],    // only a put left: the shares were sold
];
const wait = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 10)); };

describe("a position over the quarters (as on the PC)", () => {
  it("marks new, added, cut, sold and splits, and never guesses across a gap", () => {
    const qs = positionHistory([...HISTORY].reverse().map(([period, rows]) => ({ period, filed: period, rows })), APPLE);
    expect(qs.map((q) => [q.period, q.shares, q.change, q.change_pct, q.split])).toEqual([
      ["2024-12-31", 100, "new", null, null], ["2025-03-31", 150, "added", 50, null], ["2025-06-30", 150, "same", null, null],
      ["2025-09-30", 600, "same", null, "4:1"], ["2025-12-31", null, null, null, null], ["2026-03-31", 450, null, null, null],
      ["2026-06-30", 300, "cut", -33.3, null], ["2026-09-30", 0, "sold", null, null]]);
    expect(qs.map((q) => q.value).slice(-3)).toEqual([25_000, 18_000, 0]);
    expect(qs[4].read).toBe(false);
  });

  it("reads a fund's history in the background with amendments applied", async () => {
    const files: Record<string, [string, string, string]> = {
      "a-1": [cover("", 1, 20_000), "infotable.xml", table(row("APPLE INC", APPLE, 20_000, 100))],
      "a-2": [cover("RESTATEMENT", 1, 24_000), "x1.xml", table(row("APPLE INC", APPLE, 24_000, 120))],
      "b-1": [cover("", 1, 99), "t.xml", table(row("APPLE INC", APPLE, 15_000, 80))],
    };
    const sub = { name: "BERKSHIRE HATHAWAY INC", filings: { recent: { form: ["13F-HR/A", "13F-HR", "13F-HR"], accessionNumber: ["a-2", "a-1", "b-1"],
      filingDate: ["2026-11-20", "2026-11-14", "2026-08-14"], reportDate: ["2026-09-30", "2026-09-30", "2026-06-30"] } } };
    const acc = (url: string) => Object.keys(files).find((k) => k.replace(/-/g, "") === url.split("/").slice(-2)[0])!;
    let asked = 0;
    setHttp(async (url) => { asked++; return { status: 200, data: url.includes("submissions") ? sub
      : { directory: { item: [{ name: files[acc(url)][1] }, { name: "primary_doc.xml" }] } } }; });
    setHttpRaw(async (url) => { asked++; return { status: 200, data: url.endsWith("primary_doc.xml") ? files[acc(url)][0] : files[acc(url)][2], headers: {} }; });
    expect(fundHistory(1067983, APPLE, "").needs_contact).toBeTruthy();
    fundHistory(1067983, APPLE, CONTACT);
    await wait(() => !fundHistory(1067983, APPLE, CONTACT).partial);
    const d = fundHistory(1067983, APPLE.toLowerCase(), CONTACT);
    expect([d.partial, d.done, d.total, d.failed]).toEqual([false, 2, 2, 0]);
    expect(d.quarters.map((q) => [q.period, q.shares, q.change, q.change_pct])).toEqual([["2026-06-30", 80, null, null], ["2026-09-30", 120, "added", 50]]);
    expect(d.amended).toEqual(["2026-11-20 (restatement)"]);
    expect(d.warnings[0]).toContain("stated total differs");
    const n = asked;
    fundHistory(1067983, "00206R102", CONTACT);                    // another holding: nothing asked again
    expect(asked).toBe(n);
  });

  it("takes a stock's CUSIP from the 13F tables only when the name is unambiguous", () => {
    const rows = [pos(1, 1), { ...pos(1, 1, "060505104"), name: "Bank Amer Corp" }];
    expect([issuerKey("Apple Inc."), issuerKey("APPLE INC"), issuerKey("MOODYS CORP /DE/")]).toEqual(["APPLE", "APPLE", "MOODYS"]);
    expect(cusipFor("AAPL", "Apple Inc.", ["AAPL"], rows)).toEqual([APPLE, ""]);
    expect(cusipFor("BAC", "BANK OF AMERICA CORP /DE/", ["BAC", "BAC-PB", "BAC-WT"], rows)[0]).toBeNull();
    expect(cusipFor("GOOGL", "Alphabet Inc.", ["GOOGL", "GOOG"], [{ ...pos(1, 1, "02079K305"), name: "Alphabet Inc" }])[1]).toBe("several share classes");
    expect(cusipFor("AAPL", "Apple Inc.", ["AAPL"], [pos(1, 1), pos(1, 1, "037833999")])).toEqual([null, "the filings disagree"]);
  });

  it("matches famous funds holding a stock by CUSIP", async () => {
    // fund 1 names Apple as the SEC does; fund 2 abbreviates it (found by its CUSIP); fund 3 cannot be read
    const subs: Record<string, unknown> = {
      "0000000001": { name: "FUND 1", filings: { recent: { form: ["13F-HR"], accessionNumber: ["f-1"], filingDate: ["2026-11-14"], reportDate: ["2026-09-30"] } } },
      "0000000002": { name: "FUND 2", filings: { recent: { form: ["13F-HR"], accessionNumber: ["f-2"], filingDate: ["2026-11-14"], reportDate: ["2026-09-30"] } } },
    };
    const tables: Record<string, string> = { "f-1": table(row("APPLE INC", APPLE, 20_000, 100), row("TESLA INC", "88160R101", 500, 5)), "f-2": table(row("APPLE INC COM", APPLE, 90, 9)) };
    const acc = (url: string) => Object.keys(tables).find((k) => k.replace(/-/g, "") === url.split("/").slice(-2)[0])!;
    setHttp(async (url) => {
      if (url.includes("company_tickers")) return { status: 200, data: { 0: { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." }, 1: { cik_str: 1318605, ticker: "TSLA", title: "Tesla, Inc." } } };
      const m = url.match(/CIK(\d{10})/);
      if (m) return subs[m[1]] ? { status: 200, data: subs[m[1]] } : { status: 404, data: {} };
      return { status: 200, data: { directory: { item: [{ name: "t.xml" }, { name: "primary_doc.xml" }] } } };
    });
    setHttpRaw(async (url) => ({ status: 200, data: url.endsWith("primary_doc.xml") ? cover("", url.includes("f-1") || url.includes("f1") ? 2 : 1) : tables[acc(url)], headers: {} }));
    expect((await famousHolders("AAPL", [1, 2, 3], "")).needs_contact).toBeTruthy();
    await famousHolders("AAPL", [1, 2, 3], CONTACT);
    let d = await famousHolders("AAPL", [1, 2, 3], CONTACT);
    for (let i = 0; i < 200 && d.partial; i++) { await new Promise((r) => setTimeout(r, 10)); d = await famousHolders("AAPL", [1, 2, 3], CONTACT); }
    expect(d.cusip).toBe(APPLE);
    expect(d.holders.map((h) => [h.cik, h.value, h.change])).toEqual([[1, 20_000, "new"], [2, 90, "new"]]);
    expect([d.progress, d.partial]).toEqual([{ done: 3, total: 3, failed: 1 }, false]);
    expect((await famousHolders("MSFT", [1, 2, 3], CONTACT)).holders).toEqual([]);
    resetWhales();
    let asked = 0;
    setHttp(async (url) => { asked++; return { status: 200, data: url.includes("company_tickers") ? { 0: { cik_str: 1318605, ticker: "TSLA", title: "Tesla, Inc." } } : {} }; });
    expect((await famousHolders("BTC-USD", [1, 2, 3], CONTACT)).progress.total).toBe(0);    // not a US filer: no fund is read
    expect(asked).toBe(0);                     // the company list was read already (kept for the app session)
  });
});

describe("a fund page with a filing that cannot be read (the PC's tests)", () => {
  const sub = { name: "SOME FUND", filings: { recent: { form: ["13F-HR/A", "13F-HR/A", "13F-HR", "13F-HR"], accessionNumber: ["n-3", "n-2", "n-1", "o-1"],
    filingDate: ["2026-11-25", "2026-11-20", "2026-11-14", "2026-08-14"], reportDate: ["2026-09-30", "2026-09-30", "2026-09-30", "2026-06-30"] } } };
  const serve = (files: Record<string, [string, string] | null>) => {
    const acc = (url: string) => Object.keys(files).find((k) => k.replace(/-/g, "") === url.split("/").slice(-2)[0])!;
    setHttp(async (url) => url.includes("submissions") ? { status: 200, data: sub }
      : files[acc(url)] ? { status: 200, data: { directory: { item: [{ name: "t.xml" }, { name: "primary_doc.xml" }] } } } : { status: 404, data: {} });
    setHttpRaw(async (url) => ({ status: 200, data: url.endsWith("primary_doc.xml") ? files[acc(url)]![0] : files[acc(url)]![1], headers: {} }));
  };
  it("a restatement drops the replaced filing's warnings; an unreadable amendment is shown; changes unknown without the quarter before", async () => {
    resetWhales();
    serve({ "n-1": [cover("", 1, 999_999), table(row("APPLE INC", "037833100", 1_000, 10))],          // stated total off
            "n-2": [cover("RESTATEMENT", 1, 2_000), table(row("APPLE INC", "037833100", 2_000, 10))],
            "n-3": null, "o-1": null });
    const d = await fund(1, CONTACT);
    expect(d.holdings.map((h) => [h.value, h.change])).toEqual([[2_000, null]]);
    expect(d.amended_since).toEqual(["2026-11-20 (restatement)"]);
    expect(d.warnings!.length).toBe(2);
    expect(d.warnings![0]).toContain("2026-11-25 could not be read");
    expect(d.warnings![1]).toContain("quarter before could not be read");
  });
  it("the latest report unreadable is said plainly; a filer number opens that filer", async () => {
    resetWhales();
    serve({ "n-1": null, "n-2": null, "n-3": null, "o-1": [cover("", 1, 1_000), table(row("APPLE INC", "037833100", 1_000, 10))] });
    await expect(fund(1, CONTACT)).rejects.toThrow(/2026-09-30 13F \(filed 2026-11-14\) could not be read/);
    expect((await fundSearch(" 1067983 ", CONTACT)).matches).toEqual([{ cik: 1067983, name: "CIK 1067983", last_filed: undefined }]);
  });
});
