// Tests only (vitest setupFiles): INVEST_TEST_TODAY=YYYY-MM-DD runs the web tests as if that were today.
// CI runs them on every weekday and across a new year, so a test that passes only on some dates fails at once.
import { vi } from "vitest";

const day = process.env.INVEST_TEST_TODAY;
if (day) {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(`${day}T15:00:00Z`));
}
