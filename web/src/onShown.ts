/** Runs `fn` each time the page is shown again (another tab or a minimized window before). Returns the unsubscribe. */
export function onShown(fn: () => void): () => void {
  const h = () => { if (!document.hidden) fn(); };
  document.addEventListener("visibilitychange", h);
  return () => document.removeEventListener("visibilitychange", h);
}
