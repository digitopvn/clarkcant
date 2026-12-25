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

/** An animation that runs longer than this keeps moving while someone reads (WCAG 2.2.2). */
const LASTING_MOTION_MS = 5_000;

/** The middle of every line of text on screen, with the element that holds it. */
function textPoints(view: Window): { x: number; y: number; holder: Element }[] {
  const document = view.document;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const points: { x: number; y: number; holder: Element }[] = [];
  for (let node = walker.nextNode(); node !== null && points.length < 1_000; node = walker.nextNode()) {
    const holder = node.parentElement;
    if (holder === null || (node.textContent ?? "").trim() === "" || holder.closest("script, style") !== null) continue;
    if (!holder.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) points.push({ x: box.left + box.width / 2, y: box.top + box.height / 2, holder });
  }
  return points;
}

/**
 * Whether text sits over something that keeps moving: an animated background of its own or of a box around it, a moving
 * layer with no text of its own behind it, or a playing video. A spinner beside a label, or an entrance that ends, is not.
 */
function textOverMotion(view: Window): boolean {
  const text = textPoints(view);
  const under = (element: Element) => {
    const box = element.getBoundingClientRect();
    return text.some((point) => point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom);
  };
  for (const animation of view.document.getAnimations()) {
    const effect = animation.effect as KeyframeEffect | null;
    const target = effect?.target;
    if (effect === null || target === null || target === undefined || animation.playState !== "running") continue;
    if (!(Number(effect.getComputedTiming().endTime) > LASTING_MOTION_MS)) continue;
    const background = effect.getKeyframes().some((frame) => Object.keys(frame).some((key) => key.startsWith("background")));
    if (effect.pseudoElement !== null) {
      // Only a pseudo-element laid over (or under) at least half of its element is a layer text can sit on.
      const layer = view.getComputedStyle(target, effect.pseudoElement);
      if (layer.position !== "absolute" && layer.position !== "fixed") continue;
      const box = target.getBoundingClientRect();
      const covers = layer.position === "fixed" || (parseFloat(layer.width) >= box.width / 2 && parseFloat(layer.height) >= box.height / 2);
      if (covers && (layer.position === "fixed" ? text.length > 0 : under(target))) return true;
      continue;
    }
    // A box that moves with its own words is moving text, not text over motion.
    if (!background && (target.textContent ?? "").trim() !== "") continue;
    if (under(target)) return true;
  }
  return [...view.document.querySelectorAll("video")].some((video) => !video.paused && !video.ended && under(video));
}

/** Whether an element or its pseudo-elements run a CSS animation that takes no time at all. */
function zeroDurationAnimation(view: Window): boolean {
  return [...view.document.querySelectorAll("*")].some((element) =>
    [null, "::before", "::after"].some((pseudo) => {
      const style = view.getComputedStyle(element, pseudo);
      if (style.animationName === "none" || style.animationName === "") return false;
      const durations = style.animationDuration.split(",").map((value) => parseFloat(value));
      // Durations repeat to match the names, as CSS does.
      return style.animationName.split(",").some((name, index) => name.trim() !== "none" && durations[index % durations.length] === 0);
    }),
  );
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
  // Read before the tab stops are walked, which moves focus and may start or stop animations.
  const motion = { textOverMotion: textOverMotion(view), zeroDurationAnimation: zeroDurationAnimation(view) };
  return { tabbable: tabStops(view), targets, images, ...motion };
}

/** Call before anything else listens for the host's messages, so the request reaches only this. */
export function answerAudits(view: Window): void {
  view.addEventListener("message", (event) => {
    if (event.source !== view.parent || (event.data as { devAudit?: unknown } | null)?.devAudit !== true) return;
    event.stopImmediatePropagation();
    view.parent.postMessage({ devAuditFacts: collectFacts(view) }, "*");
  });
}
