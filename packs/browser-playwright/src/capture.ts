import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { digestSchema, nowInstant, type Digest, type Instant, type Observation } from "@clarkcant/contracts";
import type { CDPSession, Page } from "playwright";

type Rect = { x: number; y: number; width: number; height: number };

export const REF_ATTRIBUTE = "data-cc-ref";

/** Only these fields are accepted in a screenshot action. Playwright options never come from the page or planner. */
export type BrowserCaptureSource =
  | { kind: "viewport" }
  | { kind: "full-page" }
  | { kind: "element"; elementRef: string }
  | ({ kind: "rectangle"; space: "viewport-css" } & Rect);

/** A local, unredacted frame. Only the trusted host may inspect it. This grants neither retention nor transfer. */
export interface BrowserCaptureArtifact {
  bytes: Uint8Array;
  contentType: "image/png";
  width: number;
  height: number;
  digest: Digest;
  provenance: {
    targetId: Observation["targetId"];
    observationId: Observation["observationId"];
    leaseEpoch: number;
    targetVersion: string;
    capturedAt: Instant;
    origin: string;
    source: BrowserCaptureSource["kind"];
    space: "viewport-css" | "document-css";
    bounds: Rect;
    viewport: NonNullable<Observation["viewport"]>;
    scroll: { x: number; y: number };
    zoom: number;
    layoutRevision: string;
  };
}

export type BrowserCaptureResult =
  | { ok: true; artifact: BrowserCaptureArtifact }
  | { ok: false; status: "refused" | "failed"; message: string; requiresReobservation: boolean };

export function refuseCapture(message: string, requiresReobservation = true): BrowserCaptureResult {
  return { ok: false, status: "refused", message, requiresReobservation };
}

// Chromium's layout counters advance on an unchanged full-page capture, while a CSSOM edit can move content
// without a DOM mutation. Measure rendered fragments, including unreferenced elements and text, in an isolated
// world. Reject oversized layouts instead of hashing a prefix and trusting the rest of the page.
const DOCUMENT_REVISION = `(() => {
  if (typeof globalThis.captureRevision !== "number") {
    globalThis.captureRevision = 0;
    const changed = () => globalThis.captureRevision++;
    new MutationObserver(records => {
      // Observation stamps its own references between the two geometry reads.
      if (records.some(record => record.attributeName !== "${REF_ATTRIBUTE}")) changed();
    }).observe(document, {
      subtree: true, childList: true, attributes: true, characterData: true
    });
    document.addEventListener("scroll", event => {
      if (event.target !== document) changed();
    }, true);
    document.fonts.addEventListener("loadingdone", changed);
  }
  const geometry = [];
  const references = [];
  // Generated boxes have no DOM client rects. Include their owning node and resolved layout properties,
  // even when the host has no box of its own (display: contents).
  const generated = [];
  const properties = [
    "content", "display", "visibility", "position", "top", "right", "bottom", "left",
    "width", "height", "box-sizing", "margin", "padding", "border-width",
    "transform", "transform-origin", "translate", "rotate", "scale", "offset",
    "float", "order", "align-self", "justify-self", "vertical-align", "writing-mode",
    "font", "line-height", "letter-spacing", "word-spacing", "white-space", "text-indent"
  ];
  let styleBudget = 65536;
  const range = document.createRange();
  const roots = [document];
  let budget = 16384;
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (--budget < 0) return null;
      let fragments;
      if (node.nodeType === Node.TEXT_NODE) {
        range.selectNodeContents(node);
        fragments = range.getClientRects();
      } else {
        if (node.shadowRoot) roots.push(node.shadowRoot);
        fragments = node.getClientRects();
        for (const pseudo of ["::before", "::after"]) {
          const style = getComputedStyle(node, pseudo);
          if (style.content === "none" || style.content === "normal" || style.display === "none") continue;
          if (--budget < 0) return null;
          const values = properties.map(property => style.getPropertyValue(property));
          for (const value of values) {
            styleBudget -= value.length + 1;
            if (styleBudget < 0) return null;
          }
          generated.push([geometry.length, pseudo, values]);
        }
        const ref = node.getAttribute("${REF_ATTRIBUTE}");
        if (ref && /^el_[a-z0-9]{1,20}_[0-9]{1,3}$/.test(ref)) {
          if (references.length >= 500) return null;
          const { x, y, width, height } = node.getBoundingClientRect();
          references.push([ref, { x, y, width, height }]);
        }
      }
      budget -= fragments.length;
      if (budget < 0) return null;
      geometry.push(fragments.length);
      for (const rect of fragments) geometry.push(rect.x, rect.y, rect.width, rect.height);
    }
  }
  // Generated content may include private text. Compare only in this document's isolated world, never send
  // the text or a content digest to the host. A change advances the same revision as a DOM mutation.
  const signature = JSON.stringify(generated);
  if (globalThis.generatedLayout !== signature) {
    globalThis.generatedLayout = signature;
    globalThis.captureRevision++;
  }
  return {
    revision: globalThis.captureRevision, scale: window.devicePixelRatio, geometry, references,
    stable: document.fonts.status === "loaded" && !document.getAnimations().some(animation => animation.playState === "running")
  };
})()`;

export async function readLayout(session: CDPSession) {
  const { frameTree } = await session.send("Page.getFrameTree");
  const { executionContextId } = await session.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: "clarkcant-capture",
  });
  const { result } = await session.send("Runtime.evaluate", {
    contextId: executionContextId,
    expression: DOCUMENT_REVISION,
    returnByValue: true,
    timeout: 1000,
  });
  const sample = result.value as {
    revision: number;
    scale: number;
    stable: boolean;
    geometry: number[];
    references: [string, Rect][];
  } | null | undefined;
  if (!sample || !Array.isArray(sample.geometry)) throw new Error("browser layout revision unavailable");
  const fingerprint = createHash("sha256").update(JSON.stringify(sample.geometry)).digest("hex");
  const { cssContentSize, cssVisualViewport: view } = await session.send("Page.getLayoutMetrics");
  return {
    elements: new Map(sample.references),
    layout: {
      layoutRevision: `${executionContextId}.${sample.revision}.${fingerprint}`,
      viewport: { width: view.clientWidth, height: view.clientHeight, scale: sample.scale },
      stable: sample.stable,
      scroll: { x: view.pageX, y: view.pageY },
      zoom: view.zoom ?? 1,
      scale: view.scale,
      document: cssContentSize,
    },
  };
}

export interface CaptureObservation {
  observation: Observation;
  version: string;
  layout: Awaited<ReturnType<typeof readLayout>>["layout"];
  elements: Map<string, Rect>;
}

function sourceFor(args: Record<string, unknown>): BrowserCaptureSource | undefined {
  const count = Object.keys(args).length;
  if (count === 0) return { kind: "viewport" };
  const { kind, elementRef, space, x, y, width, height } = args;
  if (count === 1 && (kind === "viewport" || kind === "full-page")) return { kind };
  if (count === 2 && kind === "element" && typeof elementRef === "string" && /^el_[a-z0-9]+_\d+$/.test(elementRef)) {
    return { kind, elementRef };
  }
  if (
    count === 6 && kind === "rectangle" && space === "viewport-css" &&
    typeof x === "number" && typeof y === "number" && typeof width === "number" && typeof height === "number"
  ) {
    return { kind, space, x, y, width, height };
  }
  return undefined;
}

/** Bound both allocation and encoded output. In particular, a document may grow while Playwright waits for fonts. */
function fits(rect: Rect, area: { width: number; height: number }): boolean {
  const { x, y, width, height } = rect;
  return [x, y, width, height].every(Number.isSafeInteger) &&
    x >= 0 && y >= 0 && width > 0 && height > 0 &&
    width <= 8192 && height <= 8192 && width * height <= 16 * 1024 * 1024 &&
    x + width <= area.width && y + height <= area.height;
}

export async function capturePng(input: {
  page: Page;
  session: CDPSession;
  observed: CaptureObservation;
  args: Record<string, unknown>;
  origin: string;
  stillCurrent: () => boolean;
}): Promise<BrowserCaptureResult> {
  const { page, session, observed, stillCurrent } = input;
  const { observation, layout, version } = observed;
  const source = sourceFor(input.args);
  if (!source) return refuseCapture("supply a supported screenshot source and coordinate space", false);
  const viewport = observation.viewport;
  if (!layout.stable) return refuseCapture("the page is still moving or loading fonts; observe again when it settles");
  if (!viewport || layout.scale !== 1 || !isDeepStrictEqual(viewport, layout.viewport)) {
    return refuseCapture("the browser viewport cannot be mapped to CSS pixels safely");
  }

  const fullPage = source.kind === "full-page";
  const area = fullPage ? layout.document : layout.viewport;
  let bounds: Rect = { x: 0, y: 0, width: area.width, height: area.height };
  if (source.kind === "rectangle") {
    const { x, y, width, height } = source;
    bounds = { x, y, width, height };
  } else if (source.kind === "element") {
    const rect = observed.elements.get(source.elementRef);
    if (!rect || !observation.elementRefs.includes(source.elementRef)) {
      return refuseCapture("the element was not part of the observation");
    }
    const x = Math.floor(rect.x);
    const y = Math.floor(rect.y);
    bounds = { x, y, width: Math.ceil(rect.x + rect.width) - x, height: Math.ceil(rect.y + rect.height) - y };
  }
  if (!fits(bounds, area)) return refuseCapture("the screenshot must fit within the observed area and size limits");

  const valid = async (): Promise<boolean> => {
    if (!stillCurrent()) return false;
    // A child frame may contain a credential prompt that the main document cannot inspect.
    const secrets = page.locator(
      'input[type="password"], [autocomplete~="one-time-code" i], [autocomplete~="current-password" i], [autocomplete~="new-password" i]',
    );
    if (page.frames().length !== 1 || (await secrets.count()) > 0) {
      return false;
    }
    if (source.kind === "element") {
      const element = page.locator(`[${REF_ATTRIBUTE}="${source.elementRef}"]`);
      if ((await element.count()) !== 1 || !(await element.isVisible())) return false;
      const box = await element.boundingBox({ timeout: 1000 });
      if (!isDeepStrictEqual(box, observed.elements.get(source.elementRef))) return false;
    }
    const current = await readLayout(session);
    return isDeepStrictEqual(current.layout, layout) && isDeepStrictEqual(current.elements, observed.elements) && stillCurrent();
  };
  const stale = "the page changed or may contain sensitive input; observe again before capturing";
  if (!(await valid())) return refuseCapture(stale);
  const capturedAt = nowInstant();
  const bytes = await page.screenshot({ type: "png", scale: "css", fullPage, clip: bounds, caret: "initial", timeout: 5000 });
  if (!(await valid())) return refuseCapture(stale);

  // Check the browser's actual PNG header. Playwright can silently trim a clip to the available area.
  if (
    bytes.length > 8 * 1024 * 1024 || bytes.length < 45 ||
    bytes.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
    bytes.readUInt32BE(16) !== bounds.width || bytes.readUInt32BE(20) !== bounds.height
  ) {
    return {
      ok: false,
      status: "failed",
      message: "the captured PNG exceeded its limits or did not match the requested area",
      requiresReobservation: true,
    };
  }
  return {
    ok: true,
    artifact: {
      bytes,
      contentType: "image/png",
      width: bounds.width,
      height: bounds.height,
      digest: digestSchema.parse(`sha256:${createHash("sha256").update(bytes).digest("hex")}`),
      provenance: {
        targetId: observation.targetId,
        observationId: observation.observationId,
        leaseEpoch: observation.leaseEpoch,
        targetVersion: version,
        capturedAt,
        origin: input.origin,
        source: source.kind,
        space: fullPage ? "document-css" : "viewport-css",
        bounds,
        viewport: { ...viewport },
        scroll: { ...layout.scroll },
        zoom: layout.zoom,
        layoutRevision: layout.layoutRevision,
      },
    },
  };
}
