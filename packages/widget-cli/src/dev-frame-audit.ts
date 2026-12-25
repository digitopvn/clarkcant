/**
 * Answers the dev host's accessibility audit from inside the frame.
 *
 * The frame is sandboxed to an opaque origin, so its shell cannot read the document. The frame collects the facts and
 * posts them back; what they mean is still decided by the rules in `dev-shell.ts`.
 */

/** Everything a keyboard can reach, before what is hidden or disabled is left out. */
const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]";

/** What a focus indicator is drawn with. The element around it counts, for a ring drawn with `:focus-within`. */
function look(view: Window, element: Element | null): string {
  if (element === null) return "";
  const style = view.getComputedStyle(element);
  return [
    style.outlineStyle,
    style.outlineWidth,
    style.outlineColor,
    style.boxShadow,
    style.borderColor,
    style.borderWidth,
    style.backgroundColor,
    style.color,
    style.textDecorationLine,
  ].join("|");
}

function nameOf(element: HTMLElement): string {
  const label = (element as HTMLInputElement).labels?.[0]?.textContent;
  return (element.getAttribute("aria-label") || label || element.textContent || "").trim().slice(0, 40) || element.tagName;
}

/** Focuses each tab stop in turn: an indicator is there when something about the element changes while it has focus. */
function tabStops(view: Window): { name: string; focusVisible: boolean }[] {
  const document = view.document;
  const previous = document.activeElement as HTMLElement | null;
  // A transition would still show the unfocused value at the moment it is read.
  const still = document.createElement("style");
  still.textContent = "*, *::before, *::after { transition: none !important; }";
  document.head.append(still);
  const stops: { name: string; focusVisible: boolean }[] = [];
  for (const element of document.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (element.tabIndex < 0 || element.matches(":disabled")) continue;
    (document.activeElement as HTMLElement | null)?.blur();
    const before = look(view, element) + look(view, element.parentElement);
    element.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    // Hidden or inert: the keyboard does not reach it either.
    if (document.activeElement !== element) continue;
    stops.push({ name: nameOf(element), focusVisible: before !== look(view, element) + look(view, element.parentElement) });
    element.blur();
  }
  still.remove();
  previous?.focus?.({ preventScroll: true });
  return stops;
}

function collectFacts(view: Window) {
  const document = view.document;
  const targets = [...document.querySelectorAll("button, a[href], input[type=checkbox]")]
    .map((element) => ({ name: element.tagName, box: element.getBoundingClientRect() }))
    // Nothing is drawn for a hidden control, so there is no target to be too small.
    .filter(({ box }) => box.width > 0 || box.height > 0)
    .map(({ name, box }) => ({ name, width: box.width, height: box.height }));
  const images = [...document.querySelectorAll("img")].map((element) => ({
    src: element.getAttribute("src") ?? "",
    alt: element.getAttribute("alt") ?? "",
  }));
  return { tabbable: tabStops(view), targets, images, textOverMotion: false, zeroDurationAnimation: false };
}

/** Call before anything else listens for the host's messages, so the request reaches only this. */
export function answerAudits(view: Window): void {
  view.addEventListener("message", (event) => {
    if (event.source !== view.parent || (event.data as { devAudit?: unknown } | null)?.devAudit !== true) return;
    event.stopImmediatePropagation();
    view.parent.postMessage({ devAuditFacts: collectFacts(view) }, "*");
  });
}
