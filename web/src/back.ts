// Android's back button (phone only): it closes what is open on top before it leaves the page, so a half-typed trade is
// never lost to it, and on the first page it puts the app away like any other app.
export type BackStep = "close" | "page" | "leave";

/** What one press does, given what is open now. The lock screen is never stepped around. */
export function backStep(o: { locked: boolean; open: boolean; canGoBack: boolean }): BackStep {
  return o.locked ? "leave" : o.open ? "close" : o.canGoBack ? "page" : "leave";
}

/** Whatever is open on top of the page, as a way to close it (null: nothing). */
export function openOnTop(doc: Document): (() => void) | null {
  const dialogs = doc.querySelectorAll<HTMLDialogElement>("dialog[open]"), d = dialogs[dialogs.length - 1];
  // like Esc: the window's owner decides (it may keep it open while an import runs)
  if (d) return () => { if (d.dispatchEvent(new Event("cancel", { cancelable: true }))) d.close(); };
  let pop: HTMLElement | null = null;
  try { pop = doc.querySelector<HTMLElement>('[popover="auto"]:popover-open'); } catch { /* a WebView without popovers */ }
  if (pop) return () => pop.hidePopover();
  const b = doc.querySelector<HTMLElement>('.pl-drawer .pl-close, .pl-tile .pl-open[aria-expanded="true"]');
  return b ? () => b.click() : null;
}

export function pressBack(canGoBack: boolean, leave: () => void): void {
  const close = openOnTop(document);
  const step = backStep({ locked: !!document.querySelector(".lock-screen"), open: !!close, canGoBack });
  if (step === "close") close!();
  else if (step === "page") window.history.back();
  else leave();
}
