import type { Camera, Rect } from "./geometry.ts";

/**
 * What is on screen, as things rather than as pixels.
 *
 * Pointing, a lens over a region, a numbered list read out by voice and a drawn lasso all ask one question: which items
 * and which parts of a widget are visible, what are they called, and where are they. This answers it from the page itself.
 *
 * A thing's `ref` is made from the ids it is stored under (`item:…`, `widget:…/row:…`) and never from where it is drawn.
 * It is the same ref after a zoom, a reflow or a scroll, and after a long list has dropped the row and drawn it again;
 * `boundsOf` then gives where it is now, or `undefined` while it is not drawn. A widget in its own frame is one thing
 * here: what is inside another document is its own to describe.
 *
 * Nothing here is imported at run time, so a test can load this module into a page as it is.
 */

/**
 * The space a rectangle is in. `viewport`: CSS pixels from the top left of the window, as pointer events report them.
 * `canvas`: CSS pixels from the top left of the canvas's own area. `scene`: the canvas's stored coordinates.
 */
export type BoundsSpace = "viewport" | "canvas" | "scene";

export interface SemanticBounds {
  ref: string;
  /** `item`, `group`, `widget`, `artifact`, or a widget's own part: `section`, `row`, `video`, `node`, or a name it declares. */
  kind: string;
  /** The id within its kind. */
  id: string;
  /** The item it is on, when it is on the canvas. */
  itemId: string | null;
  /** The revision of the item or widget it was read from, so a reference taken now can be told from a later one. */
  revision: number | null;
  label: string;
  space: BoundsSpace;
  /** The part that can be seen: a row half scrolled away is half as tall. */
  rect: Rect;
  /** Whether some of it cannot be seen. */
  clipped: boolean;
}

export interface BoundsOptions {
  space?: BoundsSpace;
  /** The camera the canvas is drawn with. Needed for `scene`. */
  camera?: Camera;
  /** Leave the parts of widgets out: a lasso over items does not need every row of every table. */
  parts?: boolean;
}

/** Marks what the canvas draws over its items (outlines, handles, numbers), so a picture of an item can leave it out. */
export const CANVAS_CHROME = "data-canvas-chrome";

/**
 * How a thing is recognised. A widget's renderers already mark their parts; one that has a part of its own to name uses
 * `data-semantic-node="kind:id"` and, when its text does not say what it is, `data-semantic-label`.
 */
const PARTS: readonly { attribute: string; kind: string }[] = [
  { attribute: "data-section-id", kind: "section" },
  { attribute: "data-row-id", kind: "row" },
  { attribute: "data-video-id", kind: "video" },
  { attribute: "data-diagram-node", kind: "node" },
];
const PART_SELECTOR = ["[data-semantic-node]", ...PARTS.map((part) => `[${part.attribute}]`)].join(",");
const WIDGET_SELECTOR = "[data-widget-instance],[data-live-instance]";
/** An item is drawn as a card in the space, as a row of the list, or as a row on a phone. It is the same item in each. */
const ITEMS = ["data-canvas-item", "data-canvas-row", "data-phone-thing"] as const;
const ITEM_SELECTOR = ITEMS.map((attribute) => `[${attribute}]`).join(",");
/** A file in the conversation. On the canvas its item is the thing. */
const ARTIFACT_SELECTOR = "[data-artifact-id]";
const THING_SELECTOR = `${ITEM_SELECTOR},[data-canvas-group],${WIDGET_SELECTOR},${ARTIFACT_SELECTOR}`;

const LABEL_MAX = 120;

function labelOf(element: Element): string {
  const said =
    element.getAttribute("data-semantic-label") ??
    element.getAttribute("aria-label") ??
    element.getAttribute("title") ??
    element.textContent ??
    "";
  return said.replace(/\s+/g, " ").trim().slice(0, LABEL_MAX);
}

function identify(element: Element): Pick<SemanticBounds, "ref" | "kind" | "id" | "itemId" | "revision"> | undefined {
  const item = element.closest(ITEM_SELECTOR);
  const itemId = ITEMS.map((attribute) => item?.getAttribute(attribute) ?? null).find((id) => id !== null) ?? null;
  const numbered = (from: Element | null, attribute: string): number | null => {
    const value = Number(from?.getAttribute(attribute) ?? Number.NaN);
    return Number.isSafeInteger(value) ? value : null;
  };
  if (element === item && itemId !== null) {
    return { ref: `item:${itemId}`, kind: "item", id: itemId, itemId, revision: numbered(item, "data-item-revision") };
  }
  const groupId = element.getAttribute("data-canvas-group");
  if (groupId !== null) return { ref: `group:${groupId}`, kind: "group", id: groupId, itemId: null, revision: numbered(element, "data-group-revision") };

  const artifactId = element.getAttribute("data-artifact-id");
  if (artifactId !== null) return artifactId === "" || itemId !== null ? undefined : { ref: `artifact:${artifactId}`, kind: "artifact", id: artifactId, itemId: null, revision: null };

  const widget = element.closest(WIDGET_SELECTOR);
  const instanceId = widget?.getAttribute("data-widget-instance") ?? widget?.getAttribute("data-live-instance") ?? null;
  if (widget === null || instanceId === null) return undefined;
  const revision = numbered(widget, "data-widget-revision");
  if (element === widget) return { ref: `widget:${instanceId}`, kind: "widget", id: instanceId, itemId, revision };
  const declared = element.getAttribute("data-semantic-node");
  const at = declared?.indexOf(":") ?? -1;
  const part =
    declared !== null && at > 0
      ? { kind: declared.slice(0, at), id: declared.slice(at + 1) }
      : PARTS.flatMap(({ attribute, kind }) => {
          const id = element.getAttribute(attribute);
          return id === null ? [] : [{ kind, id }];
        })[0];
  if (part === undefined) return undefined;
  return { ref: `widget:${instanceId}/${part.kind}:${part.id}`, kind: part.kind, id: part.id, itemId, revision };
}

export type Edges = { left: number; top: number; right: number; bottom: number };
export const meet = (a: Edges, b: Edges): Edges => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

/** What of an element's own box its scrolling ancestors let through, up to the root. Remembered, since rows share them. */
export function clipOf(element: Element, root: Element, known: Map<Element, Edges>): Edges {
  const parent = element.parentElement;
  if (element === root || parent === null) return root.getBoundingClientRect();
  const kept = known.get(parent);
  if (kept !== undefined) return kept;
  const outer = clipOf(parent, root, known);
  const { overflowX, overflowY } = getComputedStyle(parent);
  const clip = overflowX === "visible" && overflowY === "visible" ? outer : meet(outer, parent.getBoundingClientRect());
  known.set(parent, clip);
  return clip;
}

function read(element: Element, root: Element, options: BoundsOptions, clips: Map<Element, Edges>): SemanticBounds | undefined {
  const identity = identify(element);
  if (identity === undefined) return undefined;
  const drawn = element as Element & { checkVisibility?: (options: object) => boolean };
  if (drawn.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false) return undefined;
  const box = element.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return undefined;
  const seen = meet(box, clipOf(element, root, clips));
  if (seen.right <= seen.left || seen.bottom <= seen.top) return undefined;
  const { space = "viewport", camera } = options;
  const area = root.getBoundingClientRect();
  let rect: Rect = { x: seen.left, y: seen.top, width: seen.right - seen.left, height: seen.bottom - seen.top };
  if (space !== "viewport") rect = { ...rect, x: rect.x - area.left, y: rect.y - area.top };
  if (space === "scene") {
    if (camera === undefined) throw new Error("the scene space needs the camera the canvas is drawn with");
    rect = {
      x: (rect.x - area.width / 2) / camera.zoom + camera.x,
      y: (rect.y - area.height / 2) / camera.zoom + camera.y,
      width: rect.width / camera.zoom,
      height: rect.height / camera.zoom,
    };
  }
  const clipped = seen.right - seen.left < box.width - 0.5 || seen.bottom - seen.top < box.height - 0.5;
  return { ...identity, label: labelOf(element), space, rect, clipped };
}

/**
 * Everything that can be seen under `root` now, in the page's own order: the canvas's area, or the conversation with the
 * widgets opened in it.
 */
export function visibleBounds(root: Element, options: BoundsOptions = {}): SemanticBounds[] {
  const clips = new Map<Element, Edges>();
  const selector = options.parts === false ? THING_SELECTOR : `${THING_SELECTOR},${PART_SELECTOR}`;
  const seen = new Map<string, { bounds: SemanticBounds; live: boolean }>();
  for (const element of root.querySelectorAll(selector)) {
    if (element.closest(`[${CANVAS_CHROME}]`) !== null) continue;
    const bounds = read(element, root, options, clips);
    if (bounds === undefined) continue;
    const known = seen.get(bounds.ref);
    const live = element.closest("[data-live-instance]") !== null;
    // A live widget is marked by its frame and by what is in it. The outer one is the thing.
    // Opened, a widget is also still in the message it came with. The one that can be worked with is the thing.
    if (known !== undefined && (known.live || !live)) continue;
    seen.delete(bounds.ref);
    seen.set(bounds.ref, { bounds, live });
  }
  return [...seen.values()].map(({ bounds }) => bounds);
}

/** Where one thing is now, or `undefined` while it is not drawn or not in view. Its ref stays good either way. */
export function boundsOf(root: Element, ref: string, options: BoundsOptions = {}): SemanticBounds | undefined {
  return visibleBounds(root, options).find((bounds) => bounds.ref === ref);
}

/**
 * The thing an element belongs to: the nearest part, widget or item around it. What the canvas draws over its items
 * belongs to none of them.
 */
export function thingAt(element: Element): Pick<SemanticBounds, "ref" | "kind" | "label"> | undefined {
  if (element.closest(`[${CANVAS_CHROME}]`) !== null) return undefined;
  for (let at: Element | null = element.closest(`${THING_SELECTOR},${PART_SELECTOR}`); at !== null; at = at.parentElement?.closest(`${THING_SELECTOR},${PART_SELECTOR}`) ?? null) {
    const identity = identify(at);
    if (identity !== undefined) return { ref: identity.ref, kind: identity.kind, label: labelOf(at) };
  }
  return undefined;
}
