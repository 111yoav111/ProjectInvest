// Government contracts for the stock page, read on the phone from USAspending.gov (free, no key).
// A line-by-line port of the PC's backend/invest/tools/gov.py (stock_contracts and its helpers):
// gov.test.ts runs the PC's own fixture (gov.fixture.json) through it. Kept in memory only.
import { getJson, postJson } from "./http";

const API = "https://api.usaspending.gov/api/v2";
const SITE = "https://www.usaspending.gov";
const CONTRACTS = ["A", "B", "C", "D"];        // definitive contracts, purchase orders, delivery orders, BPA calls
const AMBIGUOUS = 0.25;                        // a name match in two states, each with at least this share: two firms
const DOD_DELAY_DAYS = 90;                     // Defense contracts are published 90 days after the action
const SUFFIXES = /\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|holdings?|group|n\.?v|s\.?a|ag|llc|lp|the|class [a-z])\b\.?/g;

export type Recipient = { id: string; uei: string | null; name: string; recipient_level: string; amount: number | null };
export type Pick = { how: "parent" | "name"; name: string; uei: string; ids: string[]; ueis: string[]; money: number[]; url: string };
export type ContractYear = { fy: number; amount: number; still_reported?: boolean };
export type Contracts = {
  matched: { name: string; uei: string; how: "parent" | "name"; url: string; recipients: number };
  years: ContractYear[] | null; agencies: { name: string; amount: number }[];
  largest: { id: string | null; recipient: string | null; amount: number; agency: string | null; start: string | null; what: string | null; url: string } | null;
  as_of: string; source: string; source_url: string;
};
type Answer = { results?: Record<string, unknown>[]; messages?: unknown[] };

/** 'NVIDIA Corporation' -> 'nvidia', 'Lockheed Martin Corp.' -> 'lockheed martin'. */
export function coreName(name: string): string {
  let s = name.toLowerCase().replace(/[,&]/g, " ");
  s = s.replace(SUFFIXES, " ");
  s = s.replace(/[^a-z0-9 .-]/g, " ");
  return s.replace(/\s+/g, " ").replace(/^[ .-]+|[ .-]+$/g, "");
}

/** US federal fiscal year: October to September. */
export const fiscalYear = (iso: string) => Number(iso.slice(0, 4)) + (Number(iso.slice(5, 7)) >= 10 ? 1 : 0);
const round2 = (x: number) => Math.round(x * 100) / 100;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** Which recipient record(s) this company is, or null (gov.py pick_recipient: parent records by legal name, else units). */
export function pickRecipient(company: string, results: Recipient[]): Pick | null {
  const core = coreName(company);
  if (core.length < 3) return null;
  const money = (r: Recipient) => Number(r.amount ?? 0);
  const same = results.filter((r) => r.uei && r.id && coreName(r.name ?? "") === core && money(r) > 0);
  for (const [how, levels] of [["parent", ["P"]], ["name", ["C", "R"]]] as const) {
    const recs = same.filter((r) => (levels as readonly string[]).includes(r.recipient_level))
      .map((r, i) => ({ r, i })).sort((a, b) => money(b.r) - money(a.r) || a.i - b.i).map((x) => x.r).slice(0, 4);
    if (recs.length) {
      const top = recs[0];
      return { how, name: top.name, uei: top.uei!, ids: recs.map((r) => r.id), ueis: [...new Set(recs.map((r) => r.uei!))],
               money: recs.map(money), url: `${SITE}/recipient/${top.id}/latest` };
    }
  }
  return null;
}

/** Records with that one name in two or more states, each with a quarter of the money: two different firms. */
export function ambiguous(rec: { money: number[] }, states: (string | null | undefined)[]): boolean {
  const total = rec.money.reduce((a, b) => a + b, 0) || 1;
  const by = new Map<string, number>();
  states.forEach((st, i) => { if (st && i < rec.money.length) by.set(st, (by.get(st) ?? 0) + rec.money[i]); });
  return [...by.values()].filter((m) => m >= AMBIGUOUS * total).length >= 2;
}

/** A year under a tenth of the biggest between years of at least half: the records, not the money (gov.py broken). */
export function broken(years: ContractYear[]): boolean {
  const a = years.map((y) => y.amount), mx = Math.max(...a);
  for (let i = 1; i < a.length - 1; i++) {
    if (a[i] < 0.1 * mx && Math.max(...a.slice(0, i)) >= 0.5 * mx && Math.max(...a.slice(i + 1)) >= 0.5 * mx) return true;
  }
  return false;
}

/** The answers (one per recipient id) -> the section's numbers. */
export function shapeContracts(rec: Pick, yearsRaw: Answer[], agenciesRaw: Answer[], awardRaw: Answer, today: string): Contracts | null {
  const lastFy = fiscalYear(today) - 1;
  const got = new Map<number, number>();
  for (const ans of yearsRaw) {
    for (const x of ans.results ?? []) {
      const fy = String((x.time_period as { fiscal_year?: unknown } | undefined)?.fiscal_year ?? "");
      if (/^\d+$/.test(fy)) got.set(Number(fy), (got.get(Number(fy)) ?? 0) + Number(x.Contract_Obligations || x.aggregated_amount || 0));
    }
  }
  const late = today < addDays(`${lastFy}-09-30`, DOD_DELAY_DAYS);
  let years: ContractYear[] | null = [];
  for (let fy = lastFy - 4; fy <= lastFy; fy++) years.push({ fy, amount: round2(got.get(fy) ?? 0), ...(fy === lastFy && late ? { still_reported: true } : {}) });
  if (years.reduce((a, y) => a + y.amount, 0) <= 0) return null;
  if (broken(years)) years = null;
  const ag = new Map<string, number>();
  for (const ans of agenciesRaw) {
    for (const a of ans.results ?? []) {
      if (a.name) ag.set(String(a.name), (ag.get(String(a.name)) ?? 0) + Number(a.amount || 0));
    }
  }
  const agencies = [...ag.entries()].map(([name, v], i) => ({ name, v, i })).sort((a, b) => b.v - a.v || a.i - b.i)
    .filter((x) => x.v > 0).slice(0, 3).map((x) => ({ name: x.name, amount: round2(x.v) }));
  let largest: Contracts["largest"] = null;
  const a = (awardRaw.results ?? [])[0];
  if (a) {
    const gid = String(a.generated_internal_id ?? "");
    if (Number(a["Award Amount"] || 0) > 0 && /^[A-Za-z0-9_.-]+$/.test(gid)) {
      largest = { id: (a["Award ID"] as string) ?? null, recipient: (a["Recipient Name"] as string) ?? null, amount: round2(Number(a["Award Amount"])),
                  agency: (a["Awarding Agency"] as string) ?? null, start: (a["Start Date"] as string) ?? null,
                  what: String(a.Description ?? "").split(/\s+/).filter(Boolean).join(" ").slice(0, 140) || null, url: `${SITE}/award/${gid}` };
    }
  }
  return { matched: { name: rec.name, uei: rec.uei, how: rec.how, url: rec.url, recipients: rec.ids.length }, years, agencies, largest,
           as_of: today, source: "USAspending.gov", source_url: `${SITE}/search` };
}

/** A POST that fails when USAspending quietly ignores one of our filters (it would answer with everyone's money). */
async function post(path: string, body: unknown): Promise<Answer> {
  const d = await postJson<Answer>(`${API}${path}`, body);
  if ((d.messages ?? []).some((m) => String(m).includes("not used"))) throw new Error(`USAspending did not apply a filter on ${path}`);
  return d;
}

const mem = new Map<string, { at: number; val: Contracts | null }>();
const localIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** Federal contract money for the stock page, or null when the company has none (or no sure match). */
export async function stockContracts(company: string, today = localIso()): Promise<Contracts | null> {
  const core = coreName(company || "");
  if (core.length < 3) return null;
  const key = `${core}|${today}`, hit = mem.get(key);
  if (hit && Date.now() - hit.at < 12 * 3600_000) return hit.val;
  const found = await post("/recipient/", { keyword: core, award_type: "contracts", limit: 50 });
  const rec = pickRecipient(company, (found.results ?? []) as unknown as Recipient[]);
  let val: Contracts | null = null;
  if (rec) {
    const lastFy = fiscalYear(today) - 1;
    const five = [{ start_date: `${lastFy - 5}-10-01`, end_date: `${lastFy}-09-30` }];
    const [states, yearsRaw, agenciesRaw, awardRaw] = await Promise.all([
      rec.ids.length > 1 ? Promise.all(rec.ids.map((i) => getJson<{ location?: { state_code?: string | null } }>(`${API}/recipient/${i}/`).then((x) => x.location?.state_code ?? null))) : Promise.resolve([]),
      Promise.all(rec.ids.map((i) => post("/search/spending_over_time/", { group: "fiscal_year", filters: { recipient_id: i, award_type_codes: CONTRACTS, time_period: five } }))),
      Promise.all(rec.ids.map((i) => post("/search/spending_by_category/awarding_agency/", { filters: { recipient_id: i, award_type_codes: CONTRACTS, time_period: five }, limit: 5 }))),
      // awards cannot be filtered by recipient id: the UEI (unique, 12 characters) finds a parent's and its units' awards
      post("/search/spending_by_award/", {
        filters: { recipient_search_text: rec.ueis, award_type_codes: CONTRACTS,
                   time_period: [{ start_date: addDays(today, -365), end_date: today, date_type: "new_awards_only" }] },
        fields: ["Award ID", "Recipient Name", "Recipient UEI", "Award Amount", "Awarding Agency", "Start Date", "Description", "generated_internal_id"],
        sort: "Award Amount", order: "desc", limit: 1, page: 1 }),
    ]);
    val = states.length && ambiguous(rec, states) ? null : shapeContracts(rec, yearsRaw, agenciesRaw, awardRaw, today);
  }
  mem.set(key, { at: Date.now(), val });
  return val;
}
