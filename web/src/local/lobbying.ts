// Lobbying for the stock page, read on the phone from LDA.gov (lda.gov/api/v1; without a key 15 requests a minute).
// A line-by-line port of the PC's backend/invest/disclosures/lobbying.py: lobbying.test.ts runs the PC's own fixture
// (lobbying.fixture.json) through it. A quarter's money is the company's own expense report when it files one (it
// includes its lobbying firms), else its firms' income; an amendment replaces the report it amends. The client is
// matched by its exact registered name. Kept in memory only.
import { getJson, getRaw } from "./http";

const API = "https://lda.gov/api/v1";
const SITE = "https://lda.gov";
const PER_MINUTE = 14;                  // the anonymous limit is 15 a minute: one spare
const MAX_PAGES = 6;
export const DISCLAIMER = "Senate Office of Public Records cannot vouch for the data or analyses derived from these data after the data have been retrieved from LDA.gov.";
export const PERIODS: Record<number, string> = { 1: "first_quarter", 2: "second_quarter", 3: "third_quarter", 4: "fourth_quarter" };
const MEMBER_DATA = "https://clerk.house.gov/xml/lists/MemberData.xml";

const SHORT: Record<string, string> = {
  TAX: "Taxes", BUD: "Budget", HCR: "Health", TRD: "Trade", TAR: "Tariffs", FIN: "Finance", CPT: "Patents & copyright",
  CPI: "Computer industry", ENG: "Energy", ENV: "Environment", LBR: "Labor & antitrust", CSP: "Consumer safety",
  COM: "Communications", MMM: "Medicare/Medicaid", FOO: "Food industry", CAW: "Clean air & water", FUE: "Fuel, gas & oil",
  FAM: "Family issues", WAS: "Waste", MED: "Medical research", DIS: "Disasters", AVI: "Aviation", TRU: "Trucking & shipping",
  MAR: "Maritime", RES: "Real estate", FIR: "Firearms", SCI: "Science & technology",
};
// House committees whose jurisdiction (House Rule X) covers an issue code: only decides which two facts sit side by side.
const COMMITTEES: Record<string, string[]> = {
  DEF: ["AS00"], HOM: ["HM00"], INT: ["IG00"], BUD: ["AP00", "BU00"], TAX: ["WM00"], TRD: ["WM00"],
  TAR: ["WM00"], HCR: ["IF00", "WM00"], MMM: ["IF00", "WM00"], PHA: ["IF00"], MED: ["IF00"],
  TEC: ["IF00"], COM: ["IF00"], CPI: ["IF00", "SY00"], CSP: ["IF00"], ENG: ["IF00"], FUE: ["IF00", "II00"],
  UTI: ["IF00"], ENV: ["IF00", "PW00"], CAW: ["IF00", "PW00"], AUT: ["IF00"], MAN: ["IF00"], CHM: ["IF00"],
  NAT: ["II00"], AGR: ["AG00"], FOO: ["AG00", "IF00"], BAN: ["BA00"], FIN: ["BA00"], INS: ["BA00"],
  HOU: ["BA00"], AER: ["PW00", "SY00"], AVI: ["PW00"], TRA: ["PW00"], ROD: ["PW00"], RRR: ["PW00"],
  TRU: ["PW00"], MAR: ["PW00"], SCI: ["SY00"], VET: ["VR00"], EDU: ["ED00"], LBR: ["ED00", "JU00"],
  IMM: ["JU00"], CPT: ["JU00"], LAW: ["JU00"], FIR: ["JU00"], FOR: ["FA00"], GOV: ["GO00"],
  POS: ["GO00"], SMB: ["SM00"],
};
const BILL = /(?:^|[^A-Za-z0-9.])(H\.?\s?R\.?|H\.?\s?J\.?\s?Res\.?|H\.?\s?Res\.?|H\.?\s?Con\.?\s?Res\.?|S\.?\s?J\.?\s?Res\.?|S\.?\s?Con\.?\s?Res\.?|S\.?\s?Res\.?|S\.)\s?(\d{1,5})(?![\d,]*\d)(?!\s*(?:%|percent))/g;

export type Filing = {
  filing_type?: string; dt_posted?: string; income?: string | number | null; expenses?: string | number | null; filing_document_url?: string | null;
  registrant?: { id?: number; name?: string }; client?: { id?: number; client_id?: number; name?: string };
  lobbying_activities?: { general_issue_code?: string; general_issue_code_display?: string; description?: string | null }[];
};
export type Lobbying = {
  client: string; total: number; quarters: { year: number; quarter: number; amount: number; own_report: boolean; firms: number }[];
  period: string; self_filer: boolean; firms: number; issues: { code: string; label: string; reports: number }[]; bills: string[];
  reports: number; document: string | null; search_url: string; retrieved: string; source: string; disclaimer: string;
};
export type Overlap = { name: string; district: string; buys: number; sells: number; committees: string[]; issues: string[] };

/** 'Apple, Inc.' -> 'APPLE INC': the same registered name whatever the punctuation and spacing. */
export const norm = (name: string) => (name || "").toUpperCase().replace(/[^A-Z0-9&]+/g, " ").split(" ").filter(Boolean).join(" ");

const BILL_PREFIX: Record<string, string> = { HR: "H.R.", S: "S.", HRES: "H.Res.", SRES: "S.Res.", HJRES: "H.J.Res.", SJRES: "S.J.Res.", HCONRES: "H.Con.Res.", SCONRES: "S.Con.Res." };
export function billLabel(prefix: string, num: string): string {
  const p = prefix.replace(/[\s.]/g, "").toUpperCase();
  return `${BILL_PREFIX[p] ?? p}${parseInt(num, 10)}`;
}
export function billsIn(text: string): string[] {
  return [...new Set([...(text || "").matchAll(BILL)].map((m) => billLabel(m[1], m[2])))];
}
export const issueLabel = (code: string, display: string) => SHORT[code] || (display || code).split(/[/(]/)[0].trim() || code;

/** The last n quarters whose reports are due (the 20th day after the quarter), newest first. today: "YYYY-MM-DD". */
export function quarters(today: string, n = 4): [number, number][] {
  let y = Number(today.slice(0, 4)), q = Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1;
  const out: [number, number][] = [];
  while (out.length < n) {
    q -= 1;
    if (q === 0) { y -= 1; q = 4; }
    const due = q === 4 ? `${y + 1}-01-20` : `${y}-${String(q * 3 + 1).padStart(2, "0")}-20`;
    if (today > due) out.push([y, q]);
  }
  return out;
}

const num = (x: unknown) => Number(x || 0);
const later = (a: Filing, b: Filing) => String(a.dt_posted ?? "") > String(b.dt_posted ?? "");

/** Reports by quarter ("2026-3") -> the section's facts, or null when the company reported no lobbying money. */
export function summarize(name: string, byQuarter: Record<string, Filing[]>, today: string): Lobbying | null {
  const want = norm(name);
  const qs = Object.keys(byQuarter).map((k) => k.split("-").map(Number) as [number, number]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const totals: Lobbying["quarters"] = [], used: Filing[] = [], spellings = new Map<string, number>();
  let ownSpelling: string | null = null;
  for (const [y, q] of qs) {
    const latest = new Map<string, Filing>();
    for (const f of byQuarter[`${y}-${q}`]) {
      const client = f.client ?? {};
      if (norm(client.name ?? "") !== want || String(f.filing_type ?? "").startsWith("R")) continue;
      const k = `${f.registrant?.id}|${client.client_id ?? client.id}`;
      const cur = latest.get(k);
      if (!cur || later(f, cur)) latest.set(k, f);           // an amendment replaces the report it amends
    }
    const reports = [...latest.values()];
    const own = reports.filter((f) => f.expenses != null || norm(f.registrant?.name ?? "") === want);
    const firms = reports.filter((f) => !own.includes(f));
    let amount: number;
    if (own.length) {
      amount = own.reduce((a, f) => a + num(f.expenses), 0);
      ownSpelling = ownSpelling || own[0].client?.name || null;
    } else amount = firms.reduce((a, f) => a + num(f.income), 0);
    totals.push({ year: y, quarter: q, amount: Math.round(amount), own_report: own.length > 0, firms: firms.length });
    used.push(...reports);
    for (const f of reports) { const s = f.client?.name ?? ""; spellings.set(s, (spellings.get(s) ?? 0) + 1); }
  }
  const total = totals.reduce((a, t) => a + t.amount, 0);
  if (total <= 0) return null;
  const issues = new Map<string, number>(), labels = new Map<string, string>(), bills = new Map<string, number>();
  for (const f of used) {
    const codes = new Set<string>(), seen = new Set<string>();
    for (const a of f.lobbying_activities ?? []) {
      const c = a.general_issue_code;
      if (c) { codes.add(c); labels.set(c, issueLabel(c, a.general_issue_code_display || c)); }
      for (const b of billsIn(a.description ?? "")) seen.add(b);
    }
    for (const c of codes) issues.set(c, (issues.get(c) ?? 0) + 1);
    for (const b of seen) bills.set(b, (bills.get(b) ?? 0) + 1);
  }
  const rank = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k]) => k);
  const top = rank(issues).slice(0, 3);
  let newestOwn: Filing | null = null;
  for (const f of used) if (f.expenses != null && (!newestOwn || later(f, newestOwn))) newestOwn = f;
  let docOf = newestOwn;
  if (!docOf) for (const f of used) if (!docOf || num(f.income) > num(docOf.income)) docOf = f;
  const doc = docOf?.filing_document_url;
  let common = "", best = 0;
  for (const [s, n] of spellings) if (n > best) { common = s; best = n; }
  const oldest = totals[totals.length - 1], newest = totals[0];
  return {
    client: ownSpelling || common,
    total, quarters: [...totals].reverse(),
    period: `Q${oldest.quarter} ${oldest.year} to Q${newest.quarter} ${newest.year}`,
    self_filer: totals.some((t) => t.own_report),
    firms: new Set(used.filter((f) => f.expenses == null && norm(f.registrant?.name ?? "") !== want).map((f) => f.registrant?.id)).size,
    issues: top.map((c) => ({ code: c, label: labels.get(c)!, reports: issues.get(c)! })),
    bills: rank(bills).slice(0, 3),
    reports: used.length,
    document: typeof doc === "string" && doc.startsWith(SITE + "/") ? doc : null,
    search_url: `${SITE}/filings/public/filing/search/`,
    retrieved: today, source: "LDA.gov (Senate Office of Public Records, Clerk of the House)",
    disclaimer: DISCLAIMER,
  };
}

// ---------------------------------------------------------------- one gate for every request (15 a minute)
const sent: number[] = [];
async function waitTurn(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (sent.length && now - sent[0] > 60_000) sent.shift();
    if (sent.length < PER_MINUTE) { sent.push(now); return; }
    await new Promise((r) => setTimeout(r, Math.min(Math.max(60_000 - (now - sent[0]) + 50, 50), 5000)));
  }
}

export type Get = (path: string, params: Record<string, string | number>) => Promise<{ results?: Filing[]; next?: string | null }>;
const get: Get = async (path, params) => {
  await waitTurn();
  const qs = Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
  return getJson(`${API}${path}?${qs}`);
};

async function filings(name: string, year: number, q: number, fetchPage: Get): Promise<Filing[]> {
  const rows: Filing[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const d = await fetchPage("/filings/", { client_name: name, filing_year: year, filing_period: PERIODS[q], page_size: 25, page });
    rows.push(...(d.results ?? []));
    if (!d.next) return rows;
  }
  throw new Error(`more than ${MAX_PAGES * 25} reports for one quarter: not a single company's name`);
}

const mem = new Map<string, { at: number; val: Lobbying | null }>();
const localIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** The company's lobbying in the last 4 quarters with reports due, or null (none reported, or no such client). */
export async function lobbying(name: string, today = localIso(), fetchPage: Get = get): Promise<Lobbying | null> {
  const want = norm(name);
  if (want.length < 3) return null;
  const qs = quarters(today), key = `${want}|${qs[0].join("-")}`;
  const hit = mem.get(key);
  if (hit && Date.now() - hit.at < 12 * 3600_000) return hit.val;
  const by: Record<string, Filing[]> = {};
  for (const [y, q] of qs) by[`${y}-${q}`] = await filings(name, y, q, fetchPage);       // one after another: the gate is per minute
  const val = summarize(name, by, today);
  mem.set(key, { at: Date.now(), val });
  return val;
}
export function resetLobbying() { mem.clear(); sent.length = 0; }

// ---------------------------------------------------------------- House committees (the Clerk's member list)
export type House = { published: string | null; committees: Record<string, string>; seats: Record<string, { last: string; name: string; committees: string[] }> };
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const tag = (xml: string, t: string) => { const m = xml.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)); return m ? unxml(m[1]).trim() : ""; };

/** MemberData.xml -> committees by code and each seat's member ("CA11"). Same answer as the PC's parse_members. */
export function parseMembers(xml: string): House {
  const committees: Record<string, string> = {};
  for (const m of xml.matchAll(/<committee\s[^>]*>\s*<committee-fullname>([\s\S]*?)<\/committee-fullname>/g)) {
    const code = m[0].match(/comcode="([^"]+)"/)?.[1], full = unxml(m[1]).trim();
    if (code && full) committees[code] = full.replace(/^(Committee on (the )?|Permanent Select Committee on )/, "");
  }
  const seats: House["seats"] = {};
  for (const m of xml.matchAll(/<member>([\s\S]*?)<\/member>/g)) {
    const body = m[1], sd = tag(body, "statedistrict").toUpperCase(), info = tag(body, "member-info") ? body : "";
    const last = tag(info, "lastname");
    if (!sd || !last) continue;                    // a vacant seat
    const codes = [...body.matchAll(/<committee\s[^>]*comcode="([^"]+)"/g)].map((x) => x[1]);
    seats[sd] = { last, name: tag(info, "official-name") || last, committees: codes };
  }
  return { published: xml.match(/<MemberData[^>]*publish-date="([^"]*)"/)?.[1] ?? null, committees, seats };
}

let members: { at: number; data: House } | null = null;
export async function house(): Promise<House> {
  if (members && Date.now() - members.at < 24 * 3600_000) return members.data;
  const r = await getRaw(MEMBER_DATA, { Accept: "application/xml,text/xml" });
  if (r.status !== 200 || typeof r.data !== "string") throw new Error(`HTTP ${r.status} from clerk.house.gov`);
  members = { at: Date.now(), data: parseMembers(r.data) };
  return members.data;
}

const district = (d: string | null | undefined) => {
  const m = (d ?? "").trim().toUpperCase().match(/^([A-Z]{2})\s*-?\s*(\d{1,2})$/);
  return m ? `${m[1]}${String(parseInt(m[2], 10)).padStart(2, "0")}` : null;
};

/** House members who traded the stock and now sit on a committee for a lobbied issue (two facts side by side). */
export function overlap(people: { name: string; district?: string | null; buys?: number; sells?: number }[], issues: Lobbying["issues"], h: House): Overlap[] {
  const out: Overlap[] = [];
  for (const p of people) {
    const sd = district(p.district), seat = h.seats[sd ?? ""];
    if (!seat || !(p.name ?? "").toLowerCase().includes(seat.last.toLowerCase())) continue;
    const hits: [string, string][] = [];
    for (const i of issues) for (const c of COMMITTEES[i.code] ?? []) if (seat.committees.includes(c)) hits.push([h.committees[c] ?? c, i.label]);
    if (hits.length) out.push({ name: p.name, district: sd!, buys: p.buys ?? 0, sells: p.sells ?? 0,
                                committees: [...new Set(hits.map(([c]) => c))], issues: [...new Set(hits.map(([, i]) => i))] });
  }
  return out;
}
