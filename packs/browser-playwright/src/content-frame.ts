import { fitsCaptureSize, INTRO_MARGIN, type BrowserCaptureRegion, type BrowserCaptureSource } from "./capture.ts";
import type { ObserveResult } from "./driver.ts";

type Bounds = BrowserCaptureRegion["bounds"];
type Rectangle = Extract<BrowserCaptureSource, { kind: "rectangle" }>;

const right = (box: Bounds) => box.x + box.width;
const bottom = (box: Bounds) => box.y + box.height;
const midpoint = (a: number, b: number) => Math.floor((a + b) / 2);

function contains(outer: Bounds, inner: Bounds): boolean {
  return outer.x <= inner.x && outer.y <= inner.y && right(inner) <= right(outer) && bottom(inner) <= bottom(outer);
}

function sameColumn(a: Bounds, b: Bounds): boolean {
  return a.x < right(b) && b.x < right(a);
}

function overlaps(a: Bounds, b: Bounds): boolean {
  return sameColumn(a, b) && a.y < bottom(b) && b.y < bottom(a);
}

function sidebar({ role }: BrowserCaptureRegion): boolean {
  return role === "navigation" || role === "complementary";
}

/** Suggest one complete main landmark beside a separate sidebar. The owner still inspects
 * the selection before applying it. A landmark cannot establish that the pixels are safe. */
export function dashboardContentBounds(regions: BrowserCaptureRegion[] | undefined): Bounds | undefined {
  if (!regions || regions.length >= 128) return;
  const [main, other] = regions.filter(({ role }) => role === "main");
  if (!main || other || main.clipped || main.bounds.width < 2 || main.bounds.height < 2) return;
  const frame = main.bounds;
  let beside = false;
  for (const part of regions) {
    const { bounds } = part;
    if (overlaps(frame, bounds)) {
      if (sidebar(part) || part.clipped || !contains(frame, bounds)) return;
    } else if (sidebar(part) && !part.clipped && bounds.y < bottom(frame) && frame.y < bottom(bounds) &&
      bounds.width < frame.width) {
      beside = true;
    }
  }
  return beside ? { ...frame } : undefined;
}

// The headline may precede main or have no main at all. In the latter case require an aligned paragraph
// below the headline, so a row of cards or an isolated heading cannot stand in for an introduction.
function overview(regions: BrowserCaptureRegion[], main: Bounds | undefined, view: Bounds, controls: Bounds[]): Rectangle | undefined {
  const [title, following] = regions.filter(({ role, bounds }) =>
    role === "heading" && (!main || contains(main, bounds) || bottom(bounds) <= main.y));
  if (!title || title.clipped || regions.some((part) => sidebar(part) && overlaps(part.bounds, title.bounds))) return;
  const end = bottom(title.bounds);
  if (following && following.bounds.y < end) return;
  const [next, after] = regions.filter(({ role, bounds }) => role !== "main" && bounds.y >= end);
  if (!next || (next.role !== "paragraph" && next.role !== "heading")) return;

  // A complete illustration beside the title may continue past the first paragraph. Frame both together
  // and divide the remaining space with the next observed block, never cutting into the next article.
  const artwork = regions.filter(({ role, bounds }) => (role === "img" || role === "figure") &&
    !sameColumn(bounds, title.bounds) && bounds.y < end && bottom(bounds) > title.bounds.y);
  let last = Math.max(end, ...artwork.filter((part) => !part.clipped).map(({ bounds }) => bottom(bounds)));
  let limit = next.bounds.y;
  if (!main || last > limit) {
    if (next.role !== "paragraph" || next.clipped || !sameColumn(next.bounds, title.bounds) ||
      artwork.some((part) => overlaps(part.bounds, next.bounds))) return;
    last = Math.max(last, bottom(next.bounds));
    limit = after?.bounds.y ?? view.height;
  }
  if (last > limit) return;
  let height = midpoint(last, limit);
  // A row of controls may sit between the illustration and the next text block.
  for (const box of controls.toSorted((a, b) => b.y - a.y)) {
    if (box.y >= height || bottom(box) <= height || right(box) <= 0 || box.x >= view.width) continue;
    if (box.y < last) return;
    height = midpoint(last, box.y);
  }
  for (const part of regions) {
    const { role, bounds, clipped } = part;
    if (role === "main" || bounds.y >= height || (!clipped && bottom(bounds) <= height)) continue;
    // An illustration already extending below the viewport can bleed off the lower edge. Never treat
    // clipped text, a horizontally cropped image or an image inside the text column this way.
    if (role !== "img" || !clipped || !artwork.includes(part) || bottom(bounds) !== view.height ||
      bounds.y === 0 || bounds.x === 0 || right(bounds) === view.width) return;
  }
  return { kind: "rectangle", space: "viewport-css", x: 0, y: 0, width: view.width, height };
}

function cutsControl(frame: Bounds, controls: Bounds[]): boolean {
  return controls.some((box) => overlaps(frame, box) && !contains(frame, box));
}

// Keep a little space for glyphs that reach the edge of a line box. Only public observations
// supply control geometry. At the reference cap or with unmeasured inputs, keep the exact crop.
function padIntroduction(frame: Bounds, view: Bounds, regions: BrowserCaptureRegion[], observed: ObserveResult, nearby: Bounds[]): Bounds {
  const { captureControls, elements } = observed;
  if (!captureControls || elements.length >= 500 ||
    elements.some(({ tag }) => tag === "input" || tag === "select" || tag === "textarea")) return frame;

  let x = Math.max(view.x, frame.x - INTRO_MARGIN);
  let y = Math.max(view.y, frame.y - INTRO_MARGIN);
  let endX = Math.min(right(view), right(frame) + INTRO_MARGIN);
  let endY = Math.min(bottom(view), bottom(frame) + INTRO_MARGIN);
  const neighbors = [...captureControls, ...nearby];
  for (const { role, bounds } of regions) {
    if ((role === "main" || role === "article") && contains(bounds, frame)) {
      x = Math.max(x, bounds.x);
      y = Math.max(y, bounds.y);
      endX = Math.min(endX, right(bounds));
      endY = Math.min(endY, bottom(bounds));
    } else {
      neighbors.push(bounds);
    }
  }
  // Split a narrow gap with the next block on either axis, including at corners.
  const outer = { x, y, width: endX - x, height: endY - y };
  for (const box of neighbors) {
    if (contains(frame, box) || !overlaps(outer, box)) continue;
    if (right(box) <= frame.x) x = Math.max(x, Math.ceil((right(box) + frame.x) / 2));
    if (bottom(box) <= frame.y) y = Math.max(y, Math.ceil((bottom(box) + frame.y) / 2));
    if (box.x >= right(frame)) endX = Math.min(endX, midpoint(right(frame), box.x));
    if (box.y >= bottom(frame)) endY = Math.min(endY, midpoint(bottom(frame), box.y));
  }
  return { x, y, width: endX - x, height: endY - y };
}

// An explicit retake keeps only the heading and an adjacent paragraph. A sidebar may have its own
// headings before the page title in layout order, even inside a full-width main landmark.
function introduction(regions: BrowserCaptureRegion[], main: Bounds | undefined, view: Bounds, observed: ObserveResult): Rectangle | undefined {
  const sidebars = regions.filter(sidebar);
  const title = regions.find(({ role, bounds }) => role === "heading" &&
    (!main || contains(main, bounds) || bottom(bounds) <= main.y) &&
    !sidebars.some((part) => contains(part.bounds, bounds)));
  if (!title || title.clipped) return;
  const after = regions.find(({ role, bounds }) => role === "paragraph" &&
    bounds.y >= bottom(title.bounds) && sameColumn(bounds, title.bounds));
  // A tall headline may push the following copy off screen. Only use a lead-in confined to
  // the headline column so a caption in an adjacent column cannot stand in for it.
  const before = regions.findLast(({ role, bounds }) => role === "paragraph" && bottom(bounds) <= title.bounds.y &&
    bounds.x >= title.bounds.x && right(bounds) <= right(title.bounds));
  for (const copy of [after, before]) {
    if (!copy || copy.clipped) continue;
    const x = Math.min(title.bounds.x, copy.bounds.x);
    const y = Math.min(title.bounds.y, copy.bounds.y);
    const width = Math.max(right(title.bounds), right(copy.bounds)) - x;
    const height = Math.max(bottom(title.bounds), bottom(copy.bounds)) - y;
    const frame = { x, y, width, height };
    // Only the two complete text blocks and their enclosing landmarks may intersect the crop.
    const content = regions.filter(({ role, bounds }) => overlaps(frame, bounds) &&
      !((role === "main" || role === "article") && contains(bounds, frame)));
    if (content.length === 2 && !cutsControl(frame, observed.captureControls ?? [])) {
      const margin = title.margins?.find(({ paragraph }) => contains(paragraph, copy.bounds) && contains(copy.bounds, paragraph));
      const bounds = margin ? padIntroduction(frame, view, regions, observed, margin.neighbors) : frame;
      return { kind: "rectangle", space: "viewport-css", ...bounds };
    }
  }
  return;
}

function section(regions: BrowserCaptureRegion[], main: Bounds, view: Bounds, controls: Bounds[]): Rectangle | undefined {
  const articles = regions.filter(({ role, bounds }) => role === "article" && overlaps(main, bounds));
  const [article] = articles;
  if (articles.length > 1 || (article && !contains(main, article.bounds))) return;
  const column = article?.bounds ?? main;
  const parts = regions.filter((part) => !sidebar(part) && part.role !== "main" && part.role !== "article" &&
    overlaps(column, part.bounds));
  const [title, next] = parts.filter(({ role }) => role === "heading");
  if (!title || title.clipped || !contains(column, title.bounds)) return;
  // A guide may introduce a large illustration before its next heading comes into view.
  // End above the illustration, never including any of its clipped pixels.
  const illustration = !next && parts.find(({ role, bounds, clipped }) => role === "img" && clipped &&
    bottom(bounds) === bottom(view) && bounds.width >= column.width / 2 && bounds.x <= midpoint(column.x, right(column)) &&
    right(bounds) > midpoint(column.x, right(column)));
  const wrapper = illustration && parts.find(({ role, bounds }) => role === "figure" && contains(bounds, illustration.bounds));
  const boundary = next ?? (wrapper || illustration);
  if (!boundary || next?.clipped || !contains(column, boundary.bounds) ||
    bottom(title.bounds) > boundary.bounds.y) return;

  const body = parts.filter(({ bounds }) => bounds.y < boundary.bounds.y);
  if (!body.some(({ role, bounds }) => role === "paragraph" && bounds.y >= bottom(title.bounds))) return;
  if (body.some(({ clipped, bounds }) => clipped || !contains(column, bounds) || bottom(bounds) > boundary.bounds.y)) return;
  const end = Math.max(...body.map(({ bounds }) => bottom(bounds)));
  const { x, y, width } = column;
  const frame = { x, y, width, height: midpoint(end, boundary.bounds.y) - y };
  if (!next && cutsControl(frame, controls)) return;
  if (regions.some((part) => sidebar(part) && overlaps(frame, part.bounds))) return;
  return { kind: "rectangle", space: "viewport-css", ...frame };
}

function chart(regions: BrowserCaptureRegion[], main: Bounds, controls: Bounds[]): Rectangle | undefined {
  const [image, other] = regions.filter((part) => part.role === "img" && part.chart === true);
  if (!image || other || image.clipped || !contains(main, image.bounds)) return;
  const frame = image.bounds;
  if (controls.some((box) => overlaps(frame, box))) return;
  for (const part of regions) {
    if (part === image || !overlaps(frame, part.bounds)) continue;
    if (!["main", "article", "figure"].includes(part.role) || !contains(part.bounds, frame)) return;
  }
  return { kind: "rectangle", space: "viewport-css", ...frame };
}

/** Suggest a crop for this observation only. The driver still checks the capture grant and layout revision. */
export function contentFrame(observed: ObserveResult, purpose: "screen" | "overview" | "section" | "chart", withoutSidebar = false): Rectangle | undefined {
  const { captureRegions, observation: { viewport } } = observed;
  if (purpose === "screen") {
    const height = observed.firstScreen?.screen;
    return viewport && height && height <= viewport.height && fitsCaptureSize(viewport.width, height)
      ? { kind: "rectangle", space: "viewport-css", x: 0, y: 0, width: viewport.width, height } : undefined;
  }
  // At the driver's sample limit another heading, sidebar or even another main could have been omitted.
  if (!Array.isArray(captureRegions) || captureRegions.length >= 128) return;
  if (!viewport || !fitsCaptureSize(viewport.width, viewport.height) ||
    !Number.isFinite(viewport.scale) || viewport.scale <= 0) return;
  const view = { x: 0, y: 0, width: viewport.width, height: viewport.height };
  for (const region of captureRegions) {
    const bounds = region?.bounds;
    if (!bounds || typeof region.clipped !== "boolean" || !Number.isSafeInteger(bounds.x) || !Number.isSafeInteger(bounds.y) ||
      !fitsCaptureSize(bounds.width, bounds.height) || !contains(view, bounds)) return;
  }
  const [main, other] = captureRegions.filter(({ role }) => role === "main");
  if (other) return;
  // Layout order can differ from DOM order. Never reorder the caller's observation.
  const regions = captureRegions.toSorted((a, b) => a.bounds.y - b.bounds.y);
  const controls = observed.captureControls ?? [];
  if (purpose === "overview") {
    return withoutSidebar ? introduction(regions, main?.bounds, view, observed) : overview(regions, main?.bounds, view, controls);
  }
  if (purpose === "chart" && main) return chart(regions, main.bounds, controls);
  if (purpose !== "section" || !main) return;
  const frame = section(regions, main.bounds, view, controls);
  if (withoutSidebar && frame && cutsControl(frame, controls)) return;
  return frame;
}
