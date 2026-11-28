// Edge fades on rows that scroll sideways (tabs, chip rows): CSS draws them with a scroll-driven animation.
// Older WebViews without scroll-driven animations get the same fades from this IntersectionObserver fallback:
// it marks a row "more-start" / "more-end" while its first / last item is not fully in view.
export const SCROLL_ROWS = ".tabs, .alerts-page .chips, .ws-presets";

export function scrollHints(): void {
  if (typeof CSS === "undefined" || typeof IntersectionObserver === "undefined" || typeof MutationObserver === "undefined") return;
  if (CSS.supports("animation-timeline: scroll()")) return;         // the CSS does it
  const seen = new WeakMap<Element, IntersectionObserver>();
  const watch = (row: Element) => {
    const first = row.firstElementChild, last = row.lastElementChild;
    if (!first || !last || seen.has(row)) return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) row.classList.toggle(e.target === first ? "more-start" : "more-end", e.intersectionRatio < 1);
    }, { root: row, threshold: 1, rootMargin: "1px" });   // 1px: sub-pixel widths never count as "cut off"
    io.observe(first);
    if (last !== first) io.observe(last);
    seen.set(row, io);
  };
  let queued = false;
  const scan = () => {
    queued = false;
    document.querySelectorAll(SCROLL_ROWS).forEach(watch);
  };
  scan();
  // rows on pages opened later (one scan per frame at most)
  new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(scan); } })
    .observe(document.body, { childList: true, subtree: true });
}
