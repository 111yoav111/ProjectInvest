import { afterEach, describe, expect, it } from "vitest";
import { setHttp, setHttpRaw } from "../http";
import { companyInsiders, resetCompanySession } from "./company";
import { contactOf, rowsOf } from "./sec";

const F4 = (code: string, name = "DOE JANE") => `<ownershipDocument><issuer><issuerCik>0000320193</issuerCik></issuer>
<reportingOwner><reportingOwnerId><rptOwnerName>${name}</rptOwnerName></reportingOwnerId><reportingOwnerRelationship><isOfficer>1</isOfficer>
<officerTitle>Chief Executive Officer</officerTitle></reportingOwnerRelationship></reportingOwner><aff10b5One>0</aff10b5One>
<nonDerivativeTable><nonDerivativeTransaction><transactionDate><value>2026-03-02</value></transactionDate>
<transactionCoding><transactionCode>${code}</transactionCode></transactionCoding><transactionAmounts><transactionShares><value>100</value></transactionShares>
<transactionPricePerShare><value>50</value></transactionPricePerShare><transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts>
<ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction></nonDerivativeTable></ownershipDocument>`;
const CONTACT = "Test Person test@example.org";

/** A fake network: the SEC's three files, and Yahoo's session and summary. */
function net(o: { secStatus?: number } = {}) {
  const seen: { url: string; ua?: string }[] = [];
  setHttp(async (url, headers) => {
    seen.push({ url, ua: headers?.["User-Agent"] });
    if (url.includes("sec.gov") && o.secStatus) return { status: o.secStatus, data: "" };
    if (url.endsWith("company_tickers.json")) return { status: 200, data: { 0: { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." } } };
    if (url.includes("submissions/CIK0000320193.json"))
      return { status: 200, data: { filings: { recent: { form: ["4", "8-K", "4"], accessionNumber: ["0001-26-000001", "0001-26-000002", "0001-26-000003"],
        primaryDocument: ["xslF345X05/form4a.xml", "8k.htm", "form4b.xml"], filingDate: ["2026-03-03", "2026-03-03", "2026-03-04"] } } } };
    return { status: 404, data: "" };
  });
  setHttpRaw(async (url, headers): Promise<{ status: number; data: unknown; headers: Record<string, string> }> => {
    seen.push({ url, ua: headers?.["User-Agent"] });
    if (url.endsWith("form4a.xml")) return { status: 200, data: F4("P"), headers: {} };
    if (url.endsWith("form4b.xml")) return { status: 200, data: F4("S", "ROE RICHARD"), headers: {} };
    if (url.startsWith("https://fc.yahoo.com")) return { status: 404, data: "", headers: { "set-cookie": "A3=x; Path=/" } };
    if (url.includes("getcrumb")) return { status: 200, data: "crumb1", headers: {} };
    if (url.includes("quoteSummary")) return { status: 200, data: { quoteSummary: { result: [{ insiderTransactions: { transactions: [
      { filerName: "YAHOO ROW", transactionText: "Sale", startDate: { fmt: "2026-03-01" }, shares: { raw: 1 }, value: { raw: 1 } }] },
      institutionOwnership: { ownershipList: [{ organization: "Big Fund", pctHeld: { raw: 0.05 } }] } }] } }, headers: {} };
    return { status: 404, data: "", headers: {} };
  });
  return seen;
}
afterEach(() => resetCompanySession());

describe("company insiders on the phone: the SEC's Form 4s with the user's contact, as on the PC", () => {
  it("reads the contact only when both name and email are set", () => {
    expect(contactOf({ sec_contact_name: "Test Person", sec_contact_email: "test@example.org" })).toBe(CONTACT);
    expect(contactOf({ sec_contact_name: "Test Person", sec_contact_email: "" })).toBe("");
    expect(contactOf({ sec_contact_name: "", sec_contact_email: "test@example.org" })).toBe("");
    expect(contactOf(undefined)).toBe("");
  });
  it("with a contact: insiders from the Form 4s (with the contact as the SEC asks), holders from Yahoo", async () => {
    const seen = net();
    const c = await companyInsiders("AAPL", CONTACT);
    expect(c.insider_source).toBe("SEC Form 4 (official)");
    expect(c.insider_trades.map((r) => [r.date, r.name, r.kind, r.value]).sort()).toEqual([["2026-03-02", "Doe Jane", "buy", 5000], ["2026-03-02", "Roe Richard", "sell", 5000]]);
    expect(c.institutions.map((h) => h.holder)).toEqual(["Big Fund"]);
    expect(seen.filter((x) => x.url.includes("sec.gov")).every((x) => x.ua?.includes("test@example.org"))).toBe(true);
    expect(seen.some((x) => x.url.endsWith("/form4a.xml"))).toBe(true);      // the raw XML, not the styled copy
    expect(c.gaps).toEqual([]);
  });
  it("without a contact: Yahoo's list, and nothing is asked of the SEC", async () => {
    const seen = net();
    const c = await companyInsiders("AAPL");
    expect(c.insider_source).toBe("Yahoo Finance");
    expect(c.insider_trades.map((r) => r.name)).toEqual(["Yahoo Row"]);
    expect(seen.some((x) => x.url.includes("sec.gov"))).toBe(false);
  });
  it("the SEC refusing: Yahoo's list, and the reason is shown", async () => {
    net({ secStatus: 403 });
    const c = await companyInsiders("AAPL", CONTACT);
    expect(c.insider_source).toBe("Yahoo Finance");
    expect(c.gaps.join(" ")).toMatch(/refused the request \(403\): check the contact/);
  });
  it("a Form 4's rows: what each code means", () => {
    expect(rowsOf(F4("F"), "x")[0]).toMatchObject({ kind: "tax withholding", role: "Chief Executive Officer", planned_10b5_1: false, direct: true, source: "x" });
  });
});
