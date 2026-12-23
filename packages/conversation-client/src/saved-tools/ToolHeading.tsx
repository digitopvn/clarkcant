import { useEffect, useRef, type ReactElement, type ReactNode } from "react";

/**
 * The heading of a step in the saved-tool panels, which takes the focus when the step appears.
 *
 * The button that led here is gone from the page, and focus left on it would fall back to the top of the document: the
 * person's next Tab would start from nowhere, and a screen reader would say nothing about what had changed.
 */
export function ToolHeading({ children }: { children: ReactNode }): ReactElement {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return <h3 ref={heading} tabIndex={-1} className="cc-saved-tool-heading" data-saved-tool-heading="true">{children}</h3>;
}

/** Gives the focus to the step's heading when the thing that had it is gone, and leaves it alone otherwise. */
export function focusHeadingIfLost(): void {
  requestAnimationFrame(() => {
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>("[data-saved-tool-heading]")?.focus();
  });
}
