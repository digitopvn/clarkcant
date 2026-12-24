import { useEffect, useRef, useState, type ReactElement } from "react";

import { prefersReducedMotion } from "../../typewriter.ts";

/**
 * The end of a row that scrolls sideways, while there is more beyond it: an arrow over the last thing that fits, which
 * moves the row along when it is pressed. It is the first or the last child of the row itself.
 *
 * Not a button to the keyboard or a screen reader, because both already reach every tab in the row with the arrow keys
 * and hear how many there are. It says to the eye what a hidden scrollbar does not.
 */
export function RowMore({ towards }: { towards: "start" | "end" }): ReactElement {
  const mark = useRef<HTMLSpanElement>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    const row = mark.current?.parentElement;
    if (!row) return;
    // A pixel of slack, because a zoomed page scrolls by parts of one and never quite arrives.
    const measure = (): void => setMore(towards === "start" ? row.scrollLeft > 1 : row.scrollWidth - row.clientWidth - row.scrollLeft > 1);
    measure();
    row.addEventListener("scroll", measure, { passive: true });
    const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    // The row keeps its own size when the names in it change with the language, so each of them is watched too.
    for (const sized of [row, ...row.children]) sizes?.observe(sized);
    return () => {
      row.removeEventListener("scroll", measure);
      sizes?.disconnect();
    };
  }, [towards]);

  const along = (): void => {
    const row = mark.current?.parentElement;
    if (!row) return;
    const step = row.clientWidth * 0.6;
    const still = prefersReducedMotion() || row.closest('[data-cc-reduced-motion="true"]') !== null;
    row.scrollBy({ left: towards === "start" ? -step : step, behavior: still ? "instant" : "smooth" });
  };

  return (
    <span ref={mark} className="cc-row-more" data-towards={towards} data-more={more} aria-hidden="true" onClick={along}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d={towards === "start" ? "M15 18l-6-6 6-6" : "M9 6l6 6-6 6"} />
      </svg>
    </span>
  );
}
