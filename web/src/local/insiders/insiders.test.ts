// The phone's Insiders readers, offline. The parsers were also checked against the PC's Python parsers on
// real reports (90 House reports / 940 trades and 22 executive reports / 384 trades gave the same rows).
import { describe, expect, it } from "vitest";
import { text, unzip } from "./bytes";
import { parsePtr } from "./house";
import { parse278t } from "./oge";
import { itemsToLines } from "./pdfText";
import { declarationLinks, dedupe, parseDeclaration, parseHouseIndex, parseOgeRows, parseUk, sinceFor } from "./service";

const PTR = `Filing ID #20099999
P T R
Name: Hon. Test Member
Status: Member
State/District: ZZ01
ID Owner Asset Transaction Date Notification Amount Cap.
Type Date Gains >
$200?
Kyndryl Holdings, Inc. Common S 12/31/2025 12/31/2025 $1,001 - $15,000
Stock (KD) [ST]
F S : New
S O : TEST TRUST
SP Pfizer, Inc. Common Stock (PFE) [ST] S (partial) 12/30/2025 01/05/2026 $100,001 -
$250,000
F S : New
D : Sale of part of the position for tax purposes.
it continues on a second line that is not an asset.
JT Example Fund LP [HN] P 02/27/2026 03/30/2026 $318.75
Alphabet Inc. - Class A Common P 03/02/2026 03/03/2026 Over $50,000,000
Stock (GOOGL) [OP]
* For the complete list of asset type abbreviations, please visit https://fd.house.gov/reference/asset-type-codes.aspx.
I CERTIFY that the statements I have made are true.`.split("\n");

describe("House report parser (pdf.js lines)", () => {
  const p = parsePtr(PTR);
  it("reads the filer and every row, including wrapped names and amounts", () => {
    expect([p.name, p.status, p.district]).toEqual(["Hon. Test Member", "Member", "ZZ01"]);
    expect(p.trades.map((t) => [t.ticker, t.tx, t.owner, t.type, t.date, t.notified, t.amount_min, t.amount_max])).toEqual([
      ["KD", "sell", "self", "stock", "2025-12-31", "2025-12-31", 1001, 15000],
      ["PFE", "sell (partial)", "spouse", "stock", "2025-12-30", "2026-01-05", 100001, 250000],
      [null, "buy", "joint", "hedge fund", "2026-02-27", "2026-03-30", 319, null],
      ["GOOGL", "buy", "self", "option", "2026-03-02", "2026-03-03", 50000000, null]]);
    expect(p.trades[0].asset).toBe("Kyndryl Holdings, Inc. Common Stock (KD)");
  });
  it("does not take a wrapped comment for part of a row", () => {
    expect(p.trades.some((t) => /second line/.test(t.asset))).toBe(false);
  });
});

describe("Executive branch 278-T parser", () => {
  const lines = `Periodic Transaction Report (OGE Form 278-T)
/s/ Doe, Jane [electronically signed on 09/21/2026 by Doe, Jane in Integrity.gov]
Transactions
Doe, Jane - Page 1
# DESCRIPTION TYPE DATE NOTIFICATION AMOUNT
RECEIVED OVER
30 DAYS AGO
1 Airbnb Inc. Class A Common Stock (ABNB) See Endnote Sale 09/02/2026 No $250,001 - $500,000
2 Vanguard Total Stock Market Index Fund ETF Purchase 09/03/2026 Yes $1,000,001 -
Class Shares (VTI) $5,000,000
Endnotes
Summary of Contents
Doe, Jane - Page 2
# DESCRIPTION TYPE DATE NOTIFICATION AMOUNT
3 Example Fund LP Sale (Partial) 09/04/2026 No Over $50,000,000
PART # ENDNOTE
Transactions 1 Sold to comply with an ethics agreement.
5 U.S.C. § 13101 et seq.`.split("\n");
  it("reads rows, endnotes and the late flag; a scanned report is not guessed", () => {
    const r = parse278t(lines);
    expect(r.electronic && r.unread_rows === 0).toBe(true);
    expect(r.trades.map((t) => [t.ticker, t.tx, t.date, t.amount_min, t.amount_max, t.notified_late])).toEqual([
      ["ABNB", "sell", "2026-09-02", 250001, 500000, false], ["VTI", "buy", "2026-09-03", 1000001, 5000000, true],
      [null, "sell (partial)", "2026-09-04", 50000000, null, false]]);
    expect(r.trades[0].asset).toBe("Airbnb Inc. Class A Common Stock (ABNB)");
    expect(r.trades[0].comment).toBe("Sold to comply with an ethics agreement.");
    expect(parse278t(["OGE Form 278-T", "ourchoao $1 001"]).electronic).toBe(false);
  });
  it("lists only the reports OGE posts directly", () => {
    const rows = parseOgeRows([{ type: "<a href='https:\\/\\/x\\/$FILE\\/a.pdf'>278 Transaction<\\/a>", name: "Doe, Jane", title: "Secretary", agency: "Dept", docDate: "2026-10-01T04:00:00" },
      { type: "<a href='https://x/201%20Request?OpenForm'>278 Transaction (Request this Document)</a>", name: "Roe, Jo", title: "Director", agency: "A", docDate: "2026-09-01T00:00:00" }]);
    expect(rows).toEqual([{ name: "Jane Doe", title: "Secretary", agency: "Dept", filed: "2026-10-01", url: "https://x/$FILE/a.pdf" }]);
  });
});

describe("PDF lines, ZIP, index", () => {
  it("builds lines from positioned text, upright and sideways", () => {
    const up = [{ str: "B", transform: [1, 0, 0, 1, 50, 700] }, { str: "A", transform: [1, 0, 0, 1, 10, 701] }, { str: "C", transform: [1, 0, 0, 1, 10, 680] }];
    expect(itemsToLines(up)).toEqual(["A B", "C"]);
    const side = [{ str: "1 Apple", transform: [0, 1, -1, 0, 100, 10] }, { str: "Sale", transform: [0, 1, -1, 0, 100, 200] }, { str: "2 Tesla", transform: [0, 1, -1, 0, 120, 10] }];
    expect(itemsToLines(side)).toEqual(["1 Apple Sale", "2 Tesla"]);
  });
  it("reads a file out of a ZIP archive", async () => {
    const name = new TextEncoder().encode("2026FD.xml"), body = new TextEncoder().encode("<x>hello</x>");
    const cs = new CompressionStream("deflate-raw"), w = cs.writable.getWriter();
    void w.write(body); void w.close();
    const comp = new Uint8Array(await new Response(cs.readable).arrayBuffer());
    const local = new Uint8Array(30 + name.length + comp.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true); lv.setUint32(18, comp.length, true); lv.setUint32(22, body.length, true); lv.setUint16(26, name.length, true);
    local.set(name, 30); local.set(comp, 30 + name.length);
    const cd = new Uint8Array(46 + name.length), cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(20, comp.length, true); cv.setUint32(24, body.length, true); cv.setUint16(28, name.length, true); cv.setUint32(42, 0, true);
    cd.set(name, 46);
    const end = new Uint8Array(22), ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, 1, true); ev.setUint16(10, 1, true); ev.setUint32(12, cd.length, true); ev.setUint32(16, local.length, true);
    const zip = new Uint8Array(local.length + cd.length + end.length);
    zip.set(local, 0); zip.set(cd, local.length); zip.set(end, local.length + cd.length);
    expect(text(await unzip(zip, "2026FD.xml"))).toBe("<x>hello</x>");
    await expect(unzip(zip, "other.xml")).rejects.toThrow();
  });
  it("lists the transaction reports of the House index", () => {
    const xml = "<FinancialDisclosure><Member><Prefix>Hon.</Prefix><Last>Member</Last><First>Test</First><Suffix /><FilingType>P</FilingType><StateDst>ZZ01</StateDst><Year>2026</Year><FilingDate>7/4/2026</FilingDate><DocID>20099999</DocID></Member>"
      + "<Member><Last>Other</Last><First>An</First><FilingType>A</FilingType><StateDst>ZZ02</StateDst><Year>2026</Year><FilingDate>1/2/2026</FilingDate><DocID>1</DocID></Member></FinancialDisclosure>";
    expect(parseHouseIndex(xml, 2026)).toEqual([{ doc_id: "20099999", name: "Test Member", last: "Member", district: "ZZ01", filed: "2026-07-04", year: 2026 }]);
    expect(sinceFor(4) < sinceFor(1)).toBe(true);
  });
});

describe("summaries and other sources", () => {
  it("counts a trade repeated by an amended report once, keeping the newest report's copy", () => {
    const t = { name: "Test Member", last: "Member", district: "ZZ01", asset: "X (X)", ticker: "X", type: "stock", tx: "buy", date: "2026-03-02", notified: "2026-03-03",
                owner: "self", amount: "$1,001 - $15,000", amount_min: 1001, amount_max: 15000, source: "a", filed: "2026-03-10", doc_id: "a" };
    const r = dedupe([t, { ...t, doc_id: "b", source: "b", filed: "2026-04-01" }, { ...t, ticker: "Y", asset: "Y (Y)" }]);
    expect(r.removed).toBe(1);
    expect(r.rows.map((x) => x.doc_id).sort()).toEqual(["a", "b"]);
  });
  it("reads UK holdings and EU declarations", () => {
    const uk = parseUk([{ id: 7, registrationDate: "2026-01-02", member: { nameDisplayAs: "A B", party: "P", memberFrom: "C" },
                          fields: [{ name: "OrganisationName", value: "ACME plc" }, { name: "ShareholdingThreshold", value: "over 15%" }] }]);
    expect(uk[0]).toMatchObject({ name: "A B", company: "ACME plc", threshold: "over 15%", source: "https://interests-api.parliament.uk/api/v1/Interests/7" });
    const links = declarationLinks('<a href="https://www.europarl.europa.eu/erpl-app-public/mep-documents/DPI/10/a.pdf"><span>Original declaration - 16-07-2024 (84 KB)</span></a>'
      + '<a href="https://www.europarl.europa.eu/erpl-app-public/mep-documents/DPI/10/b.pdf">Revision no 1 - 28-07-2025</a><a href="https://evil.example/DPI/x.pdf">x</a>');
    expect(links.map((l) => [l.title, l.date])).toEqual([["Revision no 1 - 28-07-2025", "2025-07-28"], ["Original declaration - 16-07-2024", "2024-07-16"]]);
    const d = parseDeclaration("(A) a:\n1. Ministre 2000 EUR\n(B) b:\n(C) c:\n1. Board X\n(i) a sub-point\n(D) d:\n1. ACME SA, 10 % des parts\nénergie\nFR\n(E) e:\n(F) f:\n(G) g:\ndate: 12/06/2024".split("\n"));
    expect(d.found).toBe(true);
    expect(d.holdings).toEqual(["ACME SA, 10 % des parts énergie"]);
    expect(d.declared).toBe("2024-06-12");
    expect(parseDeclaration(["a scan"]).found).toBe(false);
  });
});

// ---------------------------------------------------------------- company insiders (Yahoo session)
import { setHttpRaw } from "../http";
import { companyInsiders, cookieHeader, kindOf, resetCompanySession } from "./company";

describe("company insiders on the phone", () => {
  it("reads the session cookie in either header form", () => {
    expect(cookieHeader("A1=abc; Expires=Sat, 14 Nov 2027 08:00:00 GMT; Path=/, A3=def; Domain=.yahoo.com")).toBe("A1=abc; A3=def");
    expect(cookieHeader(["A1=abc; Path=/", "A3=def; Secure"])).toBe("A1=abc; A3=def");
    expect(cookieHeader(undefined)).toBe("");
  });
  it("opens a session once, separates decisions from pay, and reopens an expired session", async () => {
    resetCompanySession();
    const calls: string[] = []; let refuse = true;
    setHttpRaw(async (url, headers): Promise<{ status: number; data: unknown; headers: Record<string, string> }> => {
      calls.push(new URL(url).pathname);
      if (url.startsWith("https://fc.yahoo.com")) return { status: 404, data: "", headers: { "Set-Cookie": "A3=tok; Path=/" } };
      if (url.includes("getcrumb")) return { status: headers?.Cookie === "A3=tok" ? 200 : 401, data: "cr/umb", headers: {} };
      if (refuse) { refuse = false; return { status: 401, data: {}, headers: {} }; }
      expect(url).toContain("crumb=cr%2Fumb"); expect(headers?.Cookie).toBe("A3=tok");
      return { status: 200, headers: {}, data: { quoteSummary: { result: [{
        insiderTransactions: { transactions: [
          { filerName: "DOE JANE", filerRelation: "Chief Executive Officer", transactionText: "Purchase at price 10.00 per share.", shares: { raw: 1000 }, value: { raw: 10000 }, startDate: { fmt: "2026-10-01" }, ownership: "D" },
          { filerName: "ROE JOHN", filerRelation: "Director", transactionText: "Sale at price 12.00 per share.", shares: { raw: 500 }, value: { raw: 6000 }, startDate: { fmt: "2026-10-05" }, ownership: "I" },
          { filerName: "ROE JOHN", filerRelation: "Director", transactionText: "Stock Award(Grant) at price 0.00 per share.", shares: { raw: 50 }, startDate: { fmt: "2026-09-01" }, ownership: "D" }] },
        institutionOwnership: { ownershipList: [{ organization: "Big Fund", pctHeld: { raw: 0.08 }, position: { raw: 9 }, value: { raw: 99 }, pctChange: { raw: 0.01 }, reportDate: { fmt: "2026-06-30" } }] },
        majorHoldersBreakdown: { insidersPercentHeld: { raw: 0.04 }, institutionsPercentHeld: { raw: 0.7 }, institutionsCount: { raw: 100 } } }] } } };
    });
    const c = await companyInsiders("TEST");
    expect(c.insider_trades.map((t) => [t.date, t.name, t.kind, t.direct])).toEqual([["2026-10-05", "Roe John", "sell", false], ["2026-10-01", "Doe Jane", "buy", true], ["2026-09-01", "Roe John", "award", true]]);
    expect(c.insider_summary).toMatchObject({ buys: 1, sells: 1, buy_value: 10000, sell_value: 6000, people_buying: 1, people_selling: 1 });
    expect(c.institutions[0]).toMatchObject({ holder: "Big Fund", pct: 0.08, reported: "2026-06-30" });
    expect(c.ownership).toEqual({ insiders_pct: 0.04, institutions_pct: 0.7, institutions: 100 });
    expect(calls.filter((p) => p.includes("getcrumb")).length).toBe(2);          // one session, reopened once after the 401
    expect(kindOf("Stock Gift at price 0.00 per share.")).toBe("gift");
    await companyInsiders("TEST");
    expect(calls.filter((p) => p.includes("quoteSummary")).length).toBe(2);      // the second look comes from memory
  });
});

// ---------------------------------------------------------------- the open dataset (same rules as the PC)
import { isPaperUrl, toRow } from "./opendata";

describe("open dataset rows", () => {
  it("map to the app's rows like the PC does", () => {
    const r = toRow({ source_id: "house_clerk", transaction_date: "2026-10-22", filing_date: "2026-11-10", owner: "JT", ticker: null, asset_name: "Example Energy Fund (XLE)",
      asset_type: null, transaction_type: "Sale (Full)", amount_range_low: 1001, amount_range_high: 15000, amount_range_label: "$1,001 - $15,000",
      filer_name: 'Charles J. "Chuck" Member', office: "U.S. Representative · ZZ-01", doc_url: "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/9116403.pdf" })!;
    expect([r.district, r.owner, r.ticker, r.tx, r.chamber, r.via]).toEqual(["ZZ01", "joint", "XLE", "sell", "house", "kadoa open dataset"]);
    expect(r.name).toBe("Charles J. Chuck Member");
    const s = toRow({ source_id: "senate_efd", transaction_date: "2026-10-21", filing_date: "2026-11-04", owner: "Spouse", ticker: "AAPL", asset_name: "Apple", asset_type: "Stock",
      transaction_type: "Sale (Partial)", amount_range_low: 1001, amount_range_high: 15000, filer_name: "Jane Roe" })!;
    expect([s.district, s.owner, s.tx, s.type]).toEqual(["Senate", "spouse", "sell (partial)", "stock"]);
    expect(toRow({ source_id: "house_clerk", transaction_date: "bad", filing_date: "2026-11-04", transaction_type: "Purchase" })).toBeNull();
    expect(isPaperUrl("https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/9116403.pdf")).toBe(true);
    expect(isPaperUrl("https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20035807.pdf")).toBe(false);
  });
});
