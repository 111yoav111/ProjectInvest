// Well-known investors and the SEC filer that files their fund's Form 13F (public filings anyone may read).
// Each CIK was checked against public sources; the app also checks the SEC's own name for that CIK before it shows
// anything (filerMatches), so a wrong number shows an error, never someone else's holdings.
// A 13F is the fund's US-listed holdings at the quarter's end, not the person's whole wealth: the page says so.
export type Famous = { person: string; fund: string; cik: number; match: string; aka?: string[]; note?: string;
  short?: string;                // the fund's name in a short list, when its first word is not enough ("Third Point")
  official?: boolean };          // an official has the same name (Rep. Steve Cohen): never jump straight to the fund

export const FAMOUS_INVESTORS: Famous[] = [
  // checked against each filer's public 13F page (EDGAR name and CIK), Nov 2026
  { person: "Warren Buffett", fund: "Berkshire Hathaway", cik: 1067983, match: "berkshire hathaway" },
  { person: "Michael Burry", fund: "Scion Asset Management", cik: 1649339, match: "scion asset management", aka: ["big short"], note: "Stopped filing 13Fs after Sep 30, 2025: this is his last one." },
  { person: "Bill Ackman", fund: "Pershing Square", cik: 1336528, match: "pershing square" },
  { person: "Carl Icahn", fund: "Icahn Carl C", cik: 921669, match: "icahn carl" },
  { person: "Stanley Druckenmiller", fund: "Duquesne Family Office", cik: 1536411, match: "duquesne family office" },
  { person: "Cathie Wood", fund: "ARK Investment Management", cik: 1697748, match: "ark investment management", aka: ["ark invest"] },
  { person: "Ray Dalio", fund: "Bridgewater Associates", cik: 1350694, match: "bridgewater associates", note: "Founder; no longer runs the fund." },
  { person: "George Soros", fund: "Soros Fund Management", cik: 1029160, match: "soros fund management" },
  { person: "David Tepper", fund: "Appaloosa", cik: 1656456, match: "appaloosa" },
  { person: "Seth Klarman", fund: "Baupost Group", cik: 1061768, match: "baupost group" },
  { person: "Bill Gates", fund: "Gates Foundation Trust", short: "Gates Foundation", cik: 1166559, match: "gates foundation trust", note: "The foundation's trust, not his own portfolio." },
  { person: "Ken Griffin", fund: "Citadel Advisors", cik: 1423053, match: "citadel advisors" },
  { person: "Steve Cohen", fund: "Point72 Asset Management", cik: 1603466, match: "point72 asset management", official: true },
  { person: "Jim Simons", fund: "Renaissance Technologies", cik: 1037389, match: "renaissance technologies", aka: ["rentec"], note: "Founder (died 2024); the fund goes on." },
  { person: "Howard Marks", fund: "Oaktree Capital Management", cik: 949509, match: "oaktree capital management" },
  { person: "Dan Loeb", fund: "Third Point", short: "Third Point", cik: 1040273, match: "third point" },
  { person: "Chase Coleman", fund: "Tiger Global Management", short: "Tiger Global", cik: 1167483, match: "tiger global management" },
  { person: "David Einhorn", fund: "DME Capital Management (Greenlight)", short: "Greenlight", cik: 1489933, match: "dme capital management", aka: ["greenlight"] },
  { person: "Nelson Peltz", fund: "Trian Fund Management", cik: 1345471, match: "trian fund management" },
  { person: "Li Lu", fund: "Himalaya Capital Management", cik: 1709323, match: "himalaya capital management" },
  { person: "Mohnish Pabrai", fund: "Dalal Street", short: "Dalal Street", cik: 1549575, match: "dalal street" },
  { person: "Terry Smith", fund: "Fundsmith", cik: 1569205, match: "fundsmith", note: "US-listed holdings only." },
  { person: "Prem Watsa", fund: "Fairfax Financial", cik: 915191, match: "fairfax financial", note: "US-listed holdings only." },
  { person: "Leon Cooperman", fund: "Cooperman Leon G", cik: 898382, match: "cooperman leon", aka: ["omega advisors"] },
  { person: "Joel Greenblatt", fund: "Gotham Asset Management", cik: 1510387, match: "gotham asset management" },
  { person: "Bill Miller", fund: "Miller Value Partners", short: "Miller Value", cik: 1135778, match: "miller value partners" },
  { person: "Chuck Akre", fund: "Akre Capital Management", cik: 1112520, match: "akre capital management" },
  { person: "Tom Russo", fund: "Gardner Russo & Quinn", short: "Gardner Russo", cik: 860643, match: "gardner russo" },
  { person: "Glenn Greenberg", fund: "Brave Warrior Advisors", short: "Brave Warrior", cik: 1553733, match: "brave warrior advisors" },
];

const norm = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The investors whose name, fund or other names match every word typed (a word may be the start of a name: "buffet"). */
export function findInvestors(q: string): Famous[] {
  const words = norm(q).split(" ").filter((w) => w.length >= 2);
  if (!words.length) return [];
  return FAMOUS_INVESTORS.filter((f) => {
    const names = norm([f.person, f.fund, ...(f.aka ?? [])].join(" ")).split(" ");
    return words.every((w) => names.some((n) => n.startsWith(w) || (w.length >= 5 && w.startsWith(n) && n.length >= 4)));
  });
}

export const famousByCik = (cik: number) => FAMOUS_INVESTORS.find((f) => f.cik === cik);

/** The SEC's name for the filer contains the expected one (case, punctuation and legal forms aside). */
export const filerMatches = (f: Famous, secName: string) => ` ${norm(secName)} `.includes(` ${norm(f.match)} `);

/** The fund's name in a short list ("Berkshire", "Third Point"). */
export const shortFund = (f: Famous) => f.short ?? f.fund.split(" ")[0];
