/** The first answer after the server was away: open the page on screen again? Only one that shows an error, and never
 *  where something may be half typed (Settings, the advisor, an open window). */
export function reopenAfter(p: { wasDown: boolean; tab: string; failed: boolean; windowOpen: boolean }): boolean {
  return p.wasDown && p.failed && !p.windowOpen && p.tab !== "settings" && p.tab !== "advisor";
}
