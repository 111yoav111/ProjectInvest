import { afterEach, describe, expect, it } from "vitest";
import { setHttp, setHttpRaw } from "../http";
import { businessDays, changes, famous, fund, hits, merged, niceName, parse13f, resetWhales, stakeRow, subjectCik, whaleRows, whales } from "./whales";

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
