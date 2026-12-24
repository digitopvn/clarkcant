/** Whether something is drawn: nothing around it is closed or hidden and, with `opacity`, nothing makes it see-through. */
export function isSeen(element: Element, { opacity = false }: { opacity?: boolean } = {}): boolean {
  if (typeof element.checkVisibility === "function") return element.checkVisibility({ visibilityProperty: true, opacityProperty: opacity });
  // Safari before 17.4 and others of its time cannot be asked, so there it is worked out.
  if (element.getClientRects().length === 0 || getComputedStyle(element).visibility !== "visible") return false;
  for (let at: Element | null = opacity ? element : null; at !== null; at = at.parentElement) if (getComputedStyle(at).opacity === "0") return false;
  return true;
}
