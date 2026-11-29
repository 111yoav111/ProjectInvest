// Page changes that morph shared parts (the total, the donut) with the View Transitions API where the browser has it
// and motion is on; elsewhere the page simply changes. Names are set in the markup (view-transition-name), one each.

/** The user asked for less motion: the system setting, or the app's own Motion: off. */
export function calmMotion(): boolean {
  try {
    return document.documentElement.dataset.motion === "off" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

type VtDoc = Document & { startViewTransition?: (cb: () => Promise<void>) => { finished: Promise<void> } };

/** Run `go` (a hash change) inside a view transition that waits until `ready()` says the new page is drawn (at most
 *  half a second), then moves focus to `focus()`, so keyboard and screen-reader users land on the new page. */
export function navigate(go: () => void, ready: () => boolean, focus?: () => HTMLElement | null): void {
  const doc = document as VtDoc;
  const land = () => focus?.()?.focus({ preventScroll: true });
  if (!doc.startViewTransition || calmMotion()) {
    go();
    requestAnimationFrame(() => requestAnimationFrame(land));
    return;
  }
  const t = doc.startViewTransition(() => new Promise<void>((resolve) => {
    go();
    const t0 = performance.now();
    // Polled with timers: frames are paused while the browser waits for the new page.
    const tick = () => (ready() || performance.now() - t0 > 500 ? resolve() : window.setTimeout(tick, 16));
    window.setTimeout(tick, 0);
  }));
  t.finished.then(land, land);
}
