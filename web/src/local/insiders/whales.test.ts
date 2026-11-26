import { afterEach, describe, expect, it } from "vitest";
import { setHttp, setHttpRaw } from "../http";
import { businessDays, changes, hits, parse13f, resetWhales, stakeRow, whaleRows, whales } from "./whales";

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
    expect([r.side, r.ticker, r.company, r.who]).toEqual(["buy", "OXY", "OCCIDENTAL PETROLEUM CORP", "Berkshire Hathaway Inc"]);
    expect(r.value).toBe(1_000_000 * 50 + 500_000 * 52);
    expect(r.shares).toBe(1_500_000);
    expect([r.price, r.date, r.famous, r.role]).toEqual([Math.round((76_000_000 / 1_500_000) * 1e4) / 1e4, "2026-11-25", true, "10% owner"]);
    expect(whaleRows(FORM4, "u", "2026-11-26", 100_000_000)).toEqual([]);
  });

  it("names a 13D's filer and its listed company", () => {
    const r = stakeRow({ _id: "0001193125-26-000001:primary_doc.xml", _source: { form: "SCHEDULE 13D/A", file_date: "2026-11-26", adsh: "0001193125-26-000001",
      display_names: ["ICAHN CARL C  (CIK 0000921669)", "XYZ CORP  (XYZ, XYZW)  (CIK 0000012345)"] } });
    expect(r).toEqual({ kind: "stake", form: "13D", amended: true, who: "Icahn Carl C", famous: true, ticker: "XYZ", company: "Xyz Corp",
      filed: "2026-11-26", date: "2026-11-26", url: "https://www.sec.gov/Archives/edgar/data/12345/000119312526000001/0001193125-26-000001-index.htm" });
    expect(stakeRow({ _source: { form: "SC 13G", display_names: ["SOMEONE  (CIK 0000000001)"] } })).toBeNull();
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
