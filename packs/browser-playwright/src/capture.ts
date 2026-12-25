import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { digestSchema, nowInstant, type Digest, type Instant, type Observation } from "@clarkcant/contracts";
import type { CDPSession, Page } from "playwright";

type Rect = { x: number; y: number; width: number; height: number };

/** Untrusted layout hints for the current viewport. These are never input targets. */
export type BrowserCaptureRegion = {
  role: "main" | "article" | "complementary" | "navigation" | "figure" | "heading" | "paragraph" | "table" | "img";
  bounds: Rect;
  clipped: boolean;
  /** Only the public document profile can identify a single static chart. The label stays in the page. */
  chart?: true;
  /** Public heading and paragraph pairs with complete geometry around their outer edges. */
  margins?: { paragraph: Rect; neighbors: Rect[] }[];
};

export const INTRO_MARGIN = 16;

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

/** The first screen of a public page as one picture. `trouble` says that it is not the page that was asked for. */
export interface FirstScreen {
  /** The height down to which nothing is cut or covered, in CSS pixels. Absent when there is no such picture. */
  screen?: number;
  /** A picture on the screen is still on its way. */
  loading: boolean;
  trouble?: "error" | "challenge" | "maintenance" | "scripts" | "unstyled";
}

// Chromium's layout counters advance on an unchanged full-page capture, while a CSSOM edit can move content
// without a DOM mutation. Measure rendered fragments, including unreferenced elements and text, in an isolated
// world. Reject oversized layouts instead of hashing a prefix and trusting the rest of the page.
const DOCUMENT_REVISION = String.raw`((publicDocument, scripted) => {
  if (typeof globalThis.captureChanges?.dom !== "number") {
    const changes = { dom: 0, nestedScroll: 0, fonts: 0, generated: 0 };
    globalThis.captureChanges = changes;
    new MutationObserver(records => {
      // The pinned Playwright mask temporarily attaches one overlay. Only a scriptless protected
      // screenshot arms this exception, and its removal must be the very same node.
      const mask = changes.passwordMask;
      const record = records[0];
      if (mask && records.length === 1 && record.type === "childList" && record.target === document.documentElement) {
        const { addedNodes: added, removedNodes: removed } = record;
        if (!mask.overlay && added.length === 1 && !removed.length && added[0].matches?.('x-pw-glass[popover="manual"]')) {
          mask.overlay = added[0];
          return;
        }
        if (!added.length && removed.length === 1 && removed[0] === mask.overlay) {
          delete changes.passwordMask;
          return;
        }
      }
      // Observation stamps its own references between the two geometry reads.
      if (records.some(record => record.attributeName !== "${REF_ATTRIBUTE}")) changes.dom++;
    }).observe(document, {
      subtree: true, childList: true, attributes: true, characterData: true
    });
    document.addEventListener("scroll", event => {
      if (event.target !== document) changes.nestedScroll++;
    }, true);
    document.fonts.addEventListener("loadingdone", () => changes.fonts++);
  }
  const geometry = [];
  const textGeometry = [];
  const references = [];
  const regions = [];
  const charts = [];
  const headings = [], paragraphs = [];
  let generatedPaint = false;
  const rendered = [];
  const roles = new Map([
    ["main", "main"], ["article", "article"], ["aside", "complementary"], ["nav", "navigation"],
    ["figure", "figure"], ["p", "paragraph"], ["table", "table"], ["img", "img"], ["h1", "heading"],
    ["h2", "heading"], ["h3", "heading"], ["h4", "heading"], ["h5", "heading"], ["h6", "heading"]
  ]);
  const supported = new Set(roles.values());
  // Generated boxes have no DOM client rects. Include their owning node and resolved layout properties,
  // even when the host has no box of its own (display: contents).
  const generated = [];
  function paintsOutsideBox(style) {
    return style.outlineStyle !== "none" || style.boxShadow !== "none" || style.textShadow !== "none" ||
      style.filter !== "none" || style.backdropFilter !== "none";
  }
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
  let nodeIndex = 0;
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (--budget < 0) return null;
      nodeIndex++;
      let fragments;
      if (node.nodeType === Node.TEXT_NODE) {
        range.selectNodeContents(node);
        fragments = range.getClientRects();
      } else {
        if (node.shadowRoot) roots.push(node.shadowRoot);
        fragments = node.getClientRects();
        // No text, selectors, URLs or page-defined role strings leave the isolated world here.
        if (regions.length < 128 && fragments.length === 1) {
          const role = node.getAttribute("role") || roles.get(node.localName);
          if (supported.has(role) && node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
            const box = fragments[0];
            const x = Math.max(0, Math.ceil(box.left)), y = Math.max(0, Math.ceil(box.top));
            const width = Math.min(innerWidth, Math.floor(box.right)) - x;
            const height = Math.min(innerHeight, Math.floor(box.bottom)) - y;
            const clipped = box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight;
            if (width > 0 && height > 0) {
              const region = { role, bounds: { x, y, width, height }, clipped };
              regions.push(region);
              if (publicDocument && !clipped) {
                if (role === "heading") headings.push({ node, region });
                if (role === "paragraph") paragraphs.push({ node, region });
              }
              if (publicDocument && role === "img" && (node instanceof HTMLImageElement || node instanceof SVGSVGElement)) {
                const label = node.getAttribute("aria-label") ?? (node instanceof HTMLImageElement ? node.alt : "");
                if (label && label.length <= 256 && /(?:^|[^\p{L}\p{N}])(?:chart|biểu\s+đồ)(?![\p{L}\p{N}])/iu.test(label)) {
                  charts.push({ node, region, box });
                }
              }
            }
          }
        }
        for (const pseudo of ["::before", "::after"]) {
          const style = getComputedStyle(node, pseudo);
          if (style.content === "none" || style.content === "normal" || style.display === "none") continue;
          if (--budget < 0) return null;
          const values = properties.map(property => style.getPropertyValue(property));
          for (const value of values) {
            styleBudget -= value.length + 1;
            if (styleBudget < 0) return null;
          }
          generated.push([nodeIndex, pseudo, values]);
          // There is no client rectangle for generated paint. Empty, transparent layout
          // boxes are harmless, but any possible paint disables extra space for a retake.
          if (publicDocument && (style.content !== '""' || style.backgroundImage !== "none" ||
              style.backgroundColor !== "rgba(0, 0, 0, 0)" || style.borderWidth !== "0px" ||
              style.borderImageSource !== "none" || paintsOutsideBox(style) || style.display === "list-item")) generatedPaint = true;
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
      if (publicDocument && fragments.length) rendered.push([node, fragments]);
      const boxes = node.nodeType === Node.TEXT_NODE ? textGeometry : geometry;
      boxes.push(nodeIndex, fragments.length);
      for (const rect of fragments) boxes.push(rect.x, rect.y, rect.width, rect.height);
    }
  }
  // A labeled graphic is only a framing hint. Check the complete bounded layout, including
  // unlabeled overlays and controls beyond the action reference limit, before offering a crop.
  function clearChart({ node, region, box }) {
    const excluded = 'nav, aside, [role="navigation"], [role="complementary"], [aria-hidden="true" i], ' +
      '[aria-busy="true" i], a, button, label, summary, [role="button"], [role="link"], [contenteditable], [usemap], [tabindex]';
    // Rounding a fractional edge inward would remove part of the requested graphic.
    // Generated paint has no client rectangles, even for overlays with pointer-events disabled.
    if (generated.length || region.clipped || box.width !== region.bounds.width || box.height !== region.bounds.height ||
        !node.closest('main, [role="main"]') || node.closest(excluded) || node.hasAttribute("aria-labelledby")) return false;
    if (node instanceof HTMLImageElement) {
      const style = getComputedStyle(node);
      if (!node.complete || !node.naturalWidth || !node.naturalHeight ||
          !["fill", "contain", "scale-down"].includes(style.objectFit) || style.objectPosition !== "50% 50%") return false;
    } else if (!node.querySelector("rect, path, line, polyline, polygon, circle, ellipse") ||
        node.querySelector(excluded + ", foreignObject, image, animate, animateTransform, animateMotion, set")) return false;
    for (let parent = node; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.clip !== "auto" || style.clipPath !== "none" || style.maskImage !== "none") return false;
      if (parent === node || style.display === "contents") continue;
      const rect = parent.getBoundingClientRect();
      const x = rect.left + parent.clientLeft, y = rect.top + parent.clientTop;
      if (style.overflowX !== "visible" && (box.left < x || box.right > x + parent.clientWidth)) return false;
      if (style.overflowY !== "visible" && (box.top < y || box.bottom > y + parent.clientHeight)) return false;
    }
    for (const [other, fragments] of rendered) {
      if (node.contains(other) || other.contains(node)) continue;
      for (const rect of fragments) {
        if (rect.width > 0 && rect.height > 0 && rect.left < box.right && rect.right > box.left &&
            rect.top < box.bottom && rect.bottom > box.top) return false;
      }
    }
    return true;
  }
  if (charts.length === 1 && clearChart(charts[0])) charts[0].region.chart = true;
  // The action references omit native controls, plain text and unmarked paint. Only
  // offer margins after checking the rendered fragments around this exact pair.
  function marginNeighbors(title, copy) {
    const a = title.region.bounds, b = copy.region.bounds;
    if (a.x + a.width <= b.x || b.x + b.width <= a.x || (a.y < b.y + b.height && b.y < a.y + a.height)) return;
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    const right = Math.max(a.x + a.width, b.x + b.width), bottom = Math.max(a.y + a.height, b.y + b.height);
    const margin = ${INTRO_MARGIN};
    const neighbors = [];
    for (const [node, fragments] of rendered) {
      for (const rect of fragments) {
        // Also check neighbors just outside the proposed margin. Their effects have no
        // measurable client rectangle, so never infer safe space from their border box.
        if (rect.left >= right + 2 * margin || rect.right < x - 2 * margin ||
            rect.top >= bottom + 2 * margin || rect.bottom < y - 2 * margin) continue;
        if (!rect.width || !rect.height) {
          if (node.nodeType === Node.ELEMENT_NODE && node.matches("canvas, video")) return;
          continue;
        }
        if (rect.left >= x && rect.right <= right && rect.top >= y && rect.bottom <= bottom) continue;
        const text = node.nodeType === Node.TEXT_NODE;
        const element = text ? node.parentElement : node;
        if (!element) return;
        if (!element.closest('a, button, input, select, textarea, summary, label, [tabindex], [contenteditable], [role="button"], [role="link"]')) {
          if (node.contains(title.node) || node.contains(copy.node)) continue;
          if ((title.node.contains(node) || copy.node.contains(node)) &&
              (text || (element.matches("span,em,strong,b,i,small") && getComputedStyle(element).position === "static"))) continue;
          // Ignore only the background layer itself. Its text and children are checked separately.
          if (!text && element.matches('div[aria-hidden="true"]') && getComputedStyle(element).pointerEvents === "none" &&
              rect.left <= 0 && rect.top <= 0 && rect.right >= innerWidth && rect.bottom >= innerHeight) continue;
        }
        if (paintsOutsideBox(getComputedStyle(element))) return;
        if (rect.left >= right + margin || rect.right <= x - margin || rect.top >= bottom + margin || rect.bottom <= y - margin) continue;
        // A fragment crossing an edge already has pixels in the crop. Its visible
        // continuation cannot be separated from the requested content reliably.
        if (rect.left < right && rect.right > x && rect.top < bottom && rect.bottom > y) return;
        if (neighbors.length >= 128) return;
        neighbors.push({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
      }
    }
    return neighbors;
  }
  if (!generatedPaint && headings.length * paragraphs.length <= 64) {
    for (const title of headings) {
      for (const copy of paragraphs) {
        const neighbors = marginNeighbors(title, copy);
        if (neighbors) (title.region.margins ??= []).push({ paragraph: copy.region.bounds, neighbors });
      }
    }
  }
  // How far down the first screen reads as one picture, and whether it is the page at all. Only a height and
  // one of a few fixed words leave the isolated world, never what the page says.
  function firstScreen() {
    const width = innerWidth, view = innerHeight;
    const inView = box => box.width > 0 && box.height > 0 && box.top < view && box.bottom > 0 && box.left < width && box.right > 0;
    const shown = node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const title = Array.from(document.querySelectorAll("h1, h2, h3, [role=heading]")).find(node => {
      const box = node.getBoundingClientRect();
      return shown(node) && inView(box) && box.top >= 0 && box.bottom <= view;
    });
    // Whatever lies over the page ends the picture above it: a cookie bar, a chat button. One that covers the page
    // or its headline leaves no picture. A bar pinned to the top is part of the page.
    let limit = view, loading = false;
    const text = [], cards = [];
    let painted = 0;
    const heading = title?.getBoundingClientRect();
    const seen = new Set();
    for (const [node, fragments] of rendered) {
      if (!fragments.length) continue;
      let element = node;
      if (node.nodeType === Node.TEXT_NODE) {
        if (!node.data.trim() || !Array.from(fragments).some(inView)) continue;
        element = node.parentElement;
        // A paragraph, a heading or a button is kept whole, not only the line that a link stands in.
        while (element?.parentElement && ["inline", "contents"].includes(getComputedStyle(element).display)) element = element.parentElement;
      }
      if (!element || seen.has(element)) continue;
      const box = element.getBoundingClientRect();
      if (!inView(box) || !shown(element)) continue;
      const style = getComputedStyle(element);
      if (element === node && ["fixed", "sticky"].includes(style.position) || element.matches('dialog[open], [role="dialog"], [aria-modal="true"]')) {
        const background = style.pointerEvents === "none" && !element.innerText.trim();
        const top = box.top <= 0 && box.bottom <= view / 3;
        if (!background && !top && style.position !== "sticky") limit = Math.min(limit, box.top);
      }
      const media = element.matches("img, svg, picture, video, canvas, iframe, object, embed");
      if (element.matches("img, video, canvas, iframe, object, embed")) {
        if (element instanceof HTMLImageElement && !element.complete) loading = true;
        // Nothing may stand in for a picture that this page did not get.
        if (!(element instanceof HTMLImageElement) || !element.naturalWidth) limit = Math.min(limit, box.top);
      }
      const control = element.matches('button, input, select, textarea, summary, [role="button"]');
      const large = media && box.height > view / 2;
      if (element !== node || control || (media && !large)) { seen.add(element); text.push(box); continue; }
      if (element === document.body || element === document.documentElement || box.height >= view) {
        if (element !== document.body && element !== document.documentElement &&
            (style.backgroundImage !== "none" || style.backgroundColor !== "rgba(0, 0, 0, 0)")) painted = Math.max(painted, box.bottom);
        continue;
      }
      if (style.backgroundImage !== "none" || style.backgroundColor !== "rgba(0, 0, 0, 0)" || large) painted = Math.max(painted, box.bottom);
      if ((style.borderTopWidth !== "0px" && style.borderBottomWidth !== "0px" && style.borderLeftWidth !== "0px") || style.boxShadow !== "none") cards.push(box);
    }
    const least = heading ? Math.ceil(heading.bottom) : view;
    const cutAbove = boxes => {
      let end = limit;
      for (let moved = true; moved;) {
        moved = false;
        for (const box of boxes) if (box.top < end && box.bottom > end) { end = box.top; moved = true; }
      }
      return end;
    };
    // Rather through the frame of a long card than with nothing of it, but never through a line of text.
    const whole = cutAbove([...text, ...cards]), through = cutAbove(text);
    let end = whole >= through * 0.6 ? whole : through;
    const last = Math.max(least, ...text.filter(box => box.bottom <= end).map(box => box.bottom));
    if (end < limit) end = last + Math.min(48, (end - last) / 2);
    else if (end - last > 160 && painted < end) end = last + 48;
    const height = Math.floor(Math.min(end, view));
    const screen = heading && height >= Math.max(least, 160) ? height : undefined;

    // A page may say in words, with status 200, that it is not there. Only its title and headline count, and only
    // on a page with little else on it, so an article about errors stays an article.
    const words = (document.body?.innerText ?? "").replace(/\s+/g, " ").trim();
    const names = [document.title, document.querySelector("h1")?.innerText ?? "", document.querySelector("h2")?.innerText ?? ""]
      .map(name => name.replace(/\s+/g, " ").trim().toLowerCase().normalize("NFC"));
    const said = pattern => names.some(name => pattern.test(name));
    // A headline that says nothing but that is enough, however much a menu and a footer add around it.
    const only = (names[1] || names[0].split(/ [|–—·-] /)[0]).replace(/[.!…]+$/, "");
    let trouble;
    if (/^(?:(?:http |error |lỗi )?(?:40[0-9]|410|50[0-9]|52[0-9])(?:[ :–—-]+(?:error|(?:page )?not found|forbidden|internal server error|bad gateway|service unavailable|không tìm thấy trang))?|(?:(?:oops|sorry)[!,.…]* )?(?:(?:this|the) )?page (?:was |is |could |can )?not (?:be )?found|not found|something went wrong|không tìm thấy trang|trang (?:này )?không tồn tại)$/.test(only)) trouble = "error";
    else if (words.length < 600) {
      if (said(/just a moment|checking your browser|verif(?:y|ying) (?:that )?you are|are you (?:a )?(?:human|robot)|attention required|security check|captcha|xác minh (?:bạn|rằng)|bạn (?:không )?(?:phải )?là (?:robot|người máy)/)) trouble = "challenge";
      else if (said(/^(?:http |error |lỗi )?(?:40[0-9]|410|429|50[0-9]|52[0-9])(?:$| ?[-–—|:.,]| (?:error|page|not|bad|forbidden|unauthorized|internal|service|gateway|too|lỗi|không))|(?:page|site) (?:was |is |could )?not (?:be )?found|^not found|this page (?:does not|doesn.t) exist|something went wrong|internal (?:server )?error|application error|bad gateway|service unavailable|access denied|^forbidden|không tìm thấy trang|trang (?:này )?không tồn tại|(?:đã )?(?:có|xảy ra) lỗi/)) trouble = "error";
      else if (said(/(?:down for|under|in|scheduled|undergoing) maintenance|^maintenance(?: mode)?$|be (?:right )?back (?:soon|shortly)|(?:đang|được) bảo trì|^bảo trì|(?:sẽ|sớm) (?:quay|trở) lại/)) trouble = "maintenance";
    }
    // With page scripts off, a page that draws its headline with one, or fades it in, shows none here. With them on,
    // the same emptiness means that its code brought nothing to show.
    const headline = document.querySelector("h1, h2");
    if (!trouble && !title && document.scripts.length && (words.length < 40 ||
        (!scripted && words.length < 600 && document.querySelector("noscript")) ||
        (headline?.checkVisibility() && !shown(headline)))) trouble = "scripts";
    // Some of them say so in a headline of their own.
    if (!trouble && !scripted && words.length < 600 &&
        said(/(?:enable|requires?|needs?|turn on|without|bật|cần) (?:java ?script|js)(?: |$|[.,!])|java ?script (?:is )?(?:required|disabled|off)/)) trouble = "scripts";
    // Without any of its own style sheets the page is bare text. A font that did not come is no loss.
    const rules = sheet => { try { return sheet?.cssRules.length ?? 0; } catch { return 0; } };
    const linked = Array.from(document.querySelectorAll('link[rel~="stylesheet"]')).filter(link => !/^https?:\/\/fonts\./i.test(link.href));
    if (!trouble && linked.length && !linked.some(link => rules(link.sheet)) &&
        Array.from(document.styleSheets).reduce((count, sheet) => count + rules(sheet), 0) < 20) trouble = "unstyled";
    return { loading, ...(screen && { screen }), ...(trouble && { trouble }) };
  }
  // Whether the page itself says that more is coming: a spinner, or gray shapes where the content will be.
  function waiting() {
    const marked = '[aria-busy="true" i], [role="progressbar"]:not([aria-valuenow]), progress:not([value]), ' +
      '[class*="skeleton" i], [class*="shimmer" i], [class*="spin" i], [class*="load" i], [class*="pulse" i]';
    return Array.from(document.querySelectorAll(marked)).slice(0, 256).some(node => {
      const box = node.getBoundingClientRect();
      if (!box.width || !box.height || box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth ||
          !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      if (node.matches('[aria-busy="true" i], [role="progressbar"], progress')) return true;
      // A picture says for itself whether it has come. A shape with words in it has its content.
      if (node.matches("img, picture, html, body") || node.querySelector("img")) return false;
      const words = (node.getAttribute("class") ?? "").toLowerCase().split(/[\s_-]+/);
      const named = names => names.some(name => words.includes(name));
      const text = (node.innerText ?? "").trim();
      if (named(["pulse"])) return !text && box.width * box.height > 2000;
      return named(["skeleton", "shimmer", "spinner", "spin", "loader", "loading"]) && text.length < 40;
    });
  }
  // Generated content may include private text. Compare only in this document's isolated world, never send
  // the text or a content digest to the host. A change advances the same revision as a DOM mutation.
  const signature = JSON.stringify(generated);
  if (globalThis.generatedLayout !== signature) {
    globalThis.generatedLayout = signature;
    globalThis.captureChanges.generated++;
  }
  return {
    changes: globalThis.captureChanges, scale: window.devicePixelRatio, geometry, textGeometry, references, regions,
    ...(publicDocument && { firstScreen: firstScreen() }),
    ...(scripted && { waiting: waiting() }),
    stable: !globalThis.captureChanges.passwordMask && document.fonts.status === "loaded" &&
      !document.getAnimations().some(animation => animation.playState === "running")
  };
})`;

/** `static`: a public page with its code off. `scripted`: one that drew itself with its own code first. */
export type PublicLayout = false | "static" | "scripted";

export async function readLayout(session: CDPSession, page: PublicLayout = false) {
  const { frameTree } = await session.send("Page.getFrameTree");
  const { executionContextId } = await session.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: "clarkcant-capture",
  });
  const { result } = await session.send("Runtime.evaluate", {
    contextId: executionContextId,
    expression: `${DOCUMENT_REVISION}(${String(page !== false)}, ${String(page === "scripted")})`,
    returnByValue: true,
    timeout: 1000,
  });
  const sample = result.value as {
    changes: { dom: number; nestedScroll: number; fonts: number; generated: number };
    scale: number;
    stable: boolean;
    geometry: number[];
    textGeometry: number[];
    references: [string, Rect][];
    regions: BrowserCaptureRegion[];
    firstScreen?: FirstScreen;
    waiting?: boolean;
  } | null | undefined;
  if (!sample || !Array.isArray(sample.geometry)) throw new Error("browser layout revision unavailable");
  const fingerprint = createHash("sha256").update(JSON.stringify(sample.geometry)).digest("hex");
  const textFingerprint = createHash("sha256").update(JSON.stringify(sample.textGeometry)).digest("hex");
  const { cssContentSize, cssVisualViewport: view } = await session.send("Page.getLayoutMetrics");
  return {
    elements: new Map(sample.references),
    layout: {
      context: executionContextId,
      changes: sample.changes,
      fingerprint,
      textFingerprint,
      regions: sample.regions,
      ...(sample.firstScreen && { firstScreen: sample.firstScreen }),
      ...(sample.waiting && { waiting: true }),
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
export const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;

export function fitsCaptureSize(width: number, height: number): boolean {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 &&
    width <= 8192 && height <= 8192 && width * height <= 16 * 1024 * 1024;
}

function fits(rect: Rect, area: { width: number; height: number }): boolean {
  const { x, y, width, height } = rect;
  return Number.isSafeInteger(x) && Number.isSafeInteger(y) && x >= 0 && y >= 0 && fitsCaptureSize(width, height) &&
    x + width <= area.width && y + height <= area.height;
}

const PASSWORDS = 'input[type="password"]';
const CHALLENGES = '[autocomplete~="one-time-code" i], [autocomplete~="current-password" i], [autocomplete~="new-password" i]';

// Serialized into the isolated account monitor as well as Playwright's layout check.
export function protectedPasswordFieldsSafe(nodes: Element[], signInPath?: string): boolean {
  return nodes.every((node) => {
    if (!(node instanceof HTMLInputElement) || node.type !== "password" || !node.isConnected ||
      node.matches(":focus, :active, :autofill, [autofocus], [value]") || node.closest("summary, [hidden], details[open]") ||
      (node.required && !node.validity.valueMissing)) return false;
    const box = node.getBoundingClientRect();
    const offscreen = box.width > 0 && box.height > 0 &&
      (box.top >= innerHeight || box.bottom <= 0 || box.left >= innerWidth || box.right <= 0);
    const details = node.closest("details");
    const form = node.form;
    const action = form && URL.parse(form.action);
    if (form && (!action || action.pathname === signInPath)) return false;
    if (!details) return offscreen && node.checkVisibility({ visibilityProperty: true, opacityProperty: true });

    // Chromium can report a single empty rect at the origin before laying out
    // a closed disclosure. Require the native content lock and an empty form.
    if (!(details instanceof HTMLDetailsElement) ||
      getComputedStyle(details, "::details-content").contentVisibility !== "hidden" ||
      node.checkVisibility() || node.getClientRects().length !== 1) return false;
    const style = getComputedStyle(node);
    if (style.visibility !== "visible" || style.opacity !== "1" || style.transform !== "none") return false;
    if (!offscreen) {
      const size = node.computedStyleMap();
      if (box.x !== 0 || box.y !== 0 || box.width !== 0 || box.height !== 0 || style.position !== "static" ||
        size.get("width")?.toString() !== "auto" || size.get("height")?.toString() !== "auto") return false;
    }
    if (!form || !action || !form.getAttribute("action")?.trim() || form !== node.closest("form") || !details.contains(form) ||
      action.origin !== location.origin || action.username || action.password || form.querySelector("[formaction]") ||
      form.method !== "post" || form.autocomplete !== "off" || node.autocomplete || !node.required || !node.willValidate) return false;
    const summaries = details.querySelectorAll(":scope > summary");
    return summaries.length === 1 && [details, summaries[0]].every((element) => {
      if (!element?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || element.hasAttribute("hidden") ||
        element.getClientRects().length !== 1) return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.top >= innerHeight;
    });
  });
}

/** A server-rendered settings page can include unrelated password controls below the viewport. */
export async function protectedInputsSafe(page: Page, signInPath?: string): Promise<boolean> {
  if (await page.locator(CHALLENGES).count()) return false;
  return page.locator(PASSWORDS).evaluateAll(protectedPasswordFieldsSafe, signInPath);
}

export async function capturePng(input: {
  page: Page;
  /** The code of the page is off, so what is missing in it stays missing. */
  staticDocument?: boolean;
  publicLayout?: PublicLayout;
  protectedViewport?: boolean;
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
  const protectedViewport = input.protectedViewport && input.staticDocument && source.kind === "viewport";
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

  const invalid = async (stage: "before" | "after"): Promise<BrowserCaptureResult | undefined> => {
    // Only static reason labels go into a receipt. Never include page values, selectors or measurements.
    const stale = (reason: string) => refuseCapture(`${reason} ${stage} the screenshot; observe again before capturing`);
    if (!stillCurrent()) return stale("the browser session changed");
    // A child frame may contain a credential prompt that the main document cannot inspect.
    // A public page's frames never get a document of their own. One in the picture is refused below.
    if (!input.publicLayout && page.frames().length !== 1) return stale("a nested frame was present");
    const safe = protectedViewport ? await protectedInputsSafe(page) : (await page.locator(PASSWORDS + ", " + CHALLENGES).count()) === 0;
    if (!safe) return stale("a sensitive input was present");
    // Without page scripts a visible canvas can be completely empty while the surrounding text
    // still passes a nonblank pixel check. Ignore missing assets outside the proposed crop.
    if (input.staticDocument && await page.evaluate(({ bounds, fullPage }) => {
      const x = bounds.x - (fullPage ? scrollX : 0);
      const y = bounds.y - (fullPage ? scrollY : 0);
      const nodes = document.querySelectorAll('canvas, video, iframe, object, embed, img, dialog[open], [aria-modal="true"], [aria-busy="true"]');
      return Array.from(nodes).some((node) => {
        if (node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0) return false;
        if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
        const box = node.getBoundingClientRect();
        // Chromium lays out an unscripted canvas as a zero-sized inline fallback.
        if (node instanceof HTMLCanvasElement && (!box.width || !box.height)) {
          return box.left >= x && box.left < x + bounds.width && box.top >= y && box.top < y + bounds.height;
        }
        return box.width > 0 && box.height > 0 && box.left < x + bounds.width && box.right > x &&
          box.top < y + bounds.height && box.bottom > y;
      });
    }, { bounds, fullPage })) return stale("the static view contained incomplete or obscured content");
    if (source.kind === "element") {
      const element = page.locator(`[${REF_ATTRIBUTE}="${source.elementRef}"]`);
      if ((await element.count()) !== 1 || !(await element.isVisible())) return stale("the element was not uniquely visible");
      const box = await element.boundingBox({ timeout: 1000 });
      if (!isDeepStrictEqual(box, observed.elements.get(source.elementRef))) return stale("the element moved");
    }
    const current = await readLayout(session, input.publicLayout);
    if (!stillCurrent()) return stale("the browser session changed");
    const next = current.layout;
    if (next.context !== layout.context) return stale("the document changed");
    if (next.changes.dom !== layout.changes.dom) return stale("the page contents changed");
    if (next.changes.nestedScroll !== layout.changes.nestedScroll) return stale("an inner region scrolled");
    if (next.changes.fonts !== layout.changes.fonts) return stale("the loaded fonts changed");
    if (next.changes.generated !== layout.changes.generated) return stale("generated content changed");
    if (next.stable !== layout.stable) return stale("the page was still rendering");
    if (!isDeepStrictEqual(next.scroll, layout.scroll)) return stale("the page scrolled");
    if (!isDeepStrictEqual(next.viewport, layout.viewport)) return stale("the viewport changed");
    if (!isDeepStrictEqual(next.document, layout.document)) return stale("the document bounds changed");
    if (!isDeepStrictEqual(current.elements, observed.elements)) return stale("the observed elements changed");
    if (next.fingerprint !== layout.fingerprint) return stale("rendered element boxes moved");
    if (next.textFingerprint !== layout.textFingerprint) return stale("rendered text moved");
    if (!isDeepStrictEqual(next, layout)) return stale("the browser layout changed");
    return undefined;
  };
  const before = await invalid("before");
  if (before) return before;
  const mask = protectedViewport && await page.locator(PASSWORDS).count() ? [page.locator(PASSWORDS)] : [];
  if (mask.length) {
    await session.send("Runtime.evaluate", { contextId: layout.context, expression: "globalThis.captureChanges.passwordMask = {}" });
    if (!stillCurrent()) return refuseCapture("the browser session changed");
  }
  const capturedAt = nowInstant();
  const bytes = await page.screenshot({ type: "png", scale: "css", fullPage, clip: bounds, caret: "initial", mask, timeout: 5000 });
  const after = await invalid("after");
  if (after) return after;

  // Check the browser's actual PNG header. Playwright can silently trim a clip to the available area.
  if (
    bytes.length > MAX_CAPTURE_BYTES || bytes.length < 45 ||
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
  const revision = Object.values(layout.changes).reduce((n, count) => n + count, 0);
  const fingerprint = createHash("sha256").update(layout.fingerprint).update(layout.textFingerprint).digest("hex");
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
        layoutRevision: `${layout.context}.${revision}.${fingerprint}`,
      },
    },
  };
}
