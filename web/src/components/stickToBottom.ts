import { useEffect, useRef, type DependencyList, type RefObject } from "react";

/** Is the end of the log on screen (or nearly)? */
export const nearBottom = (top: number, height: number, client: number, slack = 60) => height - top - client <= slack;

/** Keeps a chat log at its end while answers come in, unless the reader scrolled up. A new `key` (the user asked
 *  something, or opened another chat) goes to the end again. */
export function useStickToBottom(ref: RefObject<HTMLElement | null>, key: unknown, deps: DependencyList) {
  const stick = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const f = () => { stick.current = nearBottom(el.scrollTop, el.scrollHeight, el.clientHeight); };
    el.addEventListener("scroll", f, { passive: true });
    return () => el.removeEventListener("scroll", f);
  }, [ref]);
  useEffect(() => { stick.current = true; }, [key]);
  useEffect(() => { if (stick.current) ref.current?.scrollTo(0, ref.current.scrollHeight); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}
