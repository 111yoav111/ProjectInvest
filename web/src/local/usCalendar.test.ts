import { describe, expect, it } from "vitest";
import { earlyClose, holidays, usSession } from "./usCalendar";

// The same dates and times as tests/test_us_calendar.py on the PC.
const KNOWN: Record<number, string> = { 2025: "01-01 01-20 02-17 04-18 05-26 06-19 07-04 09-01 11-27 12-25", 2026: "01-01 01-19 02-16 04-03 05-25 06-19 07-03 09-07 11-26 12-25",
  2027: "01-01 01-18 02-15 03-26 05-31 06-18 07-05 09-06 11-25 12-24", 2028: "01-17 02-21 04-14 05-29 06-19 07-04 09-04 11-23 12-25" };
const iso = (n: number) => new Date(n * 864e5).toISOString().slice(0, 10);

describe("US exchange calendar", () => {
  it.each(Object.keys(KNOWN))("holidays of %s", (y) => {
    expect([...holidays(+y)].sort((a, b) => a - b).map(iso)).toEqual(KNOWN[+y].split(" ").map((d) => `${y}-${d}`));
  });
  it("early closes", () => {
    const first = Date.UTC(2025, 0, 1) / 864e5;
    expect(Array.from({ length: 4 * 365 + 1 }, (_, i) => first + i).filter(earlyClose).map(iso)).toEqual(
      ["2025-07-03", "2025-11-28", "2025-12-24", "2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]);
  });
  it.each([["2026-12-25T11:00", "closed"], ["2026-12-24T12:59", "open"], ["2026-12-24T13:00", "post"], ["2026-12-24T17:00", "closed"],
    ["2026-12-24T22:00", "closed"], ["2026-12-25T02:00", "closed"], ["2026-12-23T22:00", "night"], ["2027-01-03T21:00", "night"],
    ["2027-01-17T21:30", "closed"], ["2027-01-18T21:30", "night"], ["2021-12-31T11:00", "open"], ["2026-12-22T15:59", "open"]])("%s New York is %s", (t, want) => {
    expect(usSession(Date.parse(`${t}:00-05:00`) / 1000)).toBe(want);
  });
});
