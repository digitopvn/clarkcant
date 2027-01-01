/// <reference lib="dom" />
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import { protectedInputsSafe, protectedPasswordFieldsSafe, type BrowserCaptureArtifact } from "./capture.ts";
import { dashboardContentBounds } from "./content-frame.ts";
import { BrowserDriver } from "./driver.ts";
import { managedProfileDescriptor } from "./index.ts";
import { maskProtectedPng } from "./inspect-captures.ts";
import { approved, protectedPage, refused, type ProtectedCaptureResult, type ProtectedDocumentInput } from "./protected-process.ts";

export type { ProtectedDocumentInput } from "./protected-process.ts";

/**
 * Which check refused, for this pack's own tests. The result a caller gets stays one generic sentence; these are fixed
 * words and the driver's static capture labels, never anything read from the page, its address or the sign-in.
 */
type Trace = (check: string) => void;

// A context route catches the very first request of a new tab. Chromium's Fetch domain also sees
// redirect hops, and lets us discard responses to requests that were pending at handback.
async function restrictPage(page: Page, session: CDPSession, login: URL, view: URL, signal: AbortSignal, deny: (check: string) => void, trace: Trace) {
  let owner = true;
  let read = false;
  const pending = new Map<string, boolean>();
  const { frameTree } = await session.send("Page.getFrameTree");
  const mainId = frameTree.frame.id;
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame() || (frame.url() !== view.href && (!owner || frame.url() !== login.href))) deny("navigation");
  });
  await page.context().route("**/*", (route) => {
    try {
      if (!signal.aborted && route.request().frame() === page.mainFrame()) return route.continue();
    } catch {
      // A new tab's document request can precede creation of its frame.
    }
    deny("context-request");
    return route.abort();
  });
  session.on("Fetch.requestPaused", (event) => {
    const { requestId, request, resourceType } = event;
    const document = resourceType === "Document";
    const response = event.responseStatusCode !== undefined || event.responseErrorReason !== undefined;
    let allowed = false;
    if (response) {
      allowed = pending.delete(requestId);
    } else {
      const url = URL.parse(request.url);
      if (event.frameId === mainId && url?.origin === view.origin && !url.username && !url.password) {
        if (!document) {
          allowed = request.method === "GET" && !event.redirectedRequestId &&
            ["Stylesheet", "Font", "Image"].includes(resourceType);
        } else if (owner) {
          allowed = (request.method === "GET" && (url.href === login.href || url.href === view.href)) ||
            (request.method === "POST" && !event.redirectedRequestId && url.pathname === login.pathname &&
              (!url.search || url.search === login.search));
        } else {
          allowed = read && request.method === "GET" && url.href === view.href && !event.redirectedRequestId;
          read = false;
        }
      }
      if (allowed) pending.set(requestId, document);
    }
    if (!allowed && document) deny("document-request");
    const answer = allowed && !signal.aborted
      ? session.send("Fetch.continueRequest", { requestId, interceptResponse: !response })
      : session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    answer.catch(() => deny("request-answer"));
  });
  await session.send("Network.setCacheDisabled", { cacheDisabled: true });
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });

  return {
    async handback() {
      owner = false;
      if ([...pending.values()].includes(true)) deny("handback-pending");
      pending.clear();
      signal.throwIfAborted();
      await session.send("Input.setIgnoreInputEvents", { ignore: true });
      await session.send("Page.stopLoading");
      await session.send("DOM.enable");
    },
    async refresh() {
      signal.throwIfAborted();
      read = true;
      const loaded = await load(page, view.href, signal);
      if (!loaded || read || signal.aborted) {
        trace(!loaded ? "refresh-response" : read ? "refresh-request-unseen" : "refresh-aborted");
        return false;
      }
      // Chromium searches inside open and closed author roots. Refuse elements our light-DOM
      // checks cannot inspect. The search also matches literal text, so use a unique universal selector.
      const { searchId, resultCount } = await session.send("DOM.performSearch", {
        query: `:is(*, .cc-${randomUUID()})`, includeUserAgentShadowDOM: false,
      });
      await session.send("DOM.discardSearchResults", { searchId });
      const light = await page.evaluate((count) => document.querySelectorAll("*").length === count, resultCount);
      if (signal.aborted || !light) trace(light ? "refresh-aborted" : "refresh-hidden-elements");
      return !signal.aborted && light;
    },
  };
}

async function load(page: Page, address: string, signal: AbortSignal) {
  const response = await page.goto(address, { waitUntil: "load", timeout: 15_000, signal });
  return response?.status() === 200 && !response.request().redirectedFrom() && !response.fromServiceWorker() &&
    response.url() === address && page.url() === address && /^text\/html(?:;|$)/i.test(response.headers()["content-type"] ?? "");
}

type Bounds = BrowserCaptureArtifact["provenance"]["bounds"];
type LabelRegion = { box: Bounds; line: Bounds; mask: Bounds; extraMasks: Bounds[] };

// The marker attests only to what this trusted server rendered. Its geometry stays in the driver.
function monitorLabel(input: Pick<ProtectedDocumentInput,
  "accountSelector" | "expectedAccount" | "signedOutSelector" | "documentUrl"> & { signInPath: string },
  fieldsSafe: typeof protectedPasswordFieldsSafe,
) {
  const { accountSelector, expectedAccount, signedOutSelector, documentUrl, signInPath } = input;
  function measure(overlay?: Element): LabelRegion | string {
    if (location.href !== documentUrl || document.querySelector(signedOutSelector) ||
      !fieldsSafe(Array.from(document.querySelectorAll('input[type="password"]')), signInPath) ||
      document.querySelector('iframe, frame, object, embed, [data-sitekey], input[name*="captcha" i], [autocomplete~="username" i]') ||
      Array.from(document.forms).some((form) => new URL(form.action).pathname === signInPath)) return "page-state";
    const markers = document.querySelectorAll(accountSelector);
    const marker = markers[0];
    if (markers.length !== 1 || !(marker instanceof HTMLElement) ||
      !marker.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
      marker.innerText.trim() !== expectedAccount || marker.textContent?.trim() !== expectedAccount ||
      marker.childNodes.length !== 1 || !(marker.firstChild instanceof Text)) return "marker";

    // Require a single plain label. Client rects describe layout, not displaced ink, generated
    // copies, reflections or the arbitrary glyph outlines of downloaded fonts.
    if (document.fonts.size || document.fonts.status !== "loaded" || scrollX || scrollY ||
      innerWidth !== 1280 || innerHeight !== 720 || devicePixelRatio !== 1 || visualViewport?.scale !== 1) return "viewport";
    const ink = getComputedStyle(marker).webkitTextFillColor;
    let background: string | undefined;
    for (let node: Element | null = marker; node; node = node.parentElement) {
      if (!(node instanceof HTMLElement)) return "ancestor-element";
      const style = getComputedStyle(node);
      if (!background && style.backgroundColor !== "rgba(0, 0, 0, 0)") background = style.backgroundColor;
      if (style.transform !== "none" || style.scale !== "none" || style.translate !== "none" || style.rotate !== "none" ||
        style.clipPath !== "none" || style.clip !== "auto" || style.maskImage !== "none" || style.opacity !== "1") return "ancestor-style";
      for (const paint of [style, getComputedStyle(node, "::first-letter"), getComputedStyle(node, "::first-line")]) {
        if (paint.webkitTextFillColor !== style.webkitTextFillColor ||
          (paint !== style && paint.backgroundColor !== "rgba(0, 0, 0, 0)" && paint.backgroundColor !== style.backgroundColor) ||
          paint.textShadow !== "none" || paint.webkitTextStrokeWidth !== "0px" ||
          parseFloat(paint.letterSpacing) < 0 || parseFloat(paint.wordSpacing) < 0 ||
          paint.textEmphasisStyle !== "none" || paint.fontSize !== style.fontSize) return "ancestor-paint";
      }
    }
    if (!ink.startsWith("rgb(") || ink === background) return "ink";
    const range = document.createRange();
    range.selectNodeContents(marker);
    const boxes = marker.getClientRects(), lines = range.getClientRects();
    const box = boxes[0], line = lines[0];
    if (boxes.length !== 1 || lines.length !== 1 || !box || !line ||
      !(box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
        line.width >= 1 && line.height >= 1 && line.left >= box.left && line.top >= box.top &&
        line.right <= box.right && line.bottom <= box.bottom)) return "text-geometry";
    for (const x of [line.left + 0.5, line.left + line.width / 2, line.right - 0.5]) {
      for (const y of [line.top + 0.5, line.top + line.height / 2, line.bottom - 0.5]) {
        if (document.elementFromPoint(x, y) !== marker) return "hit-test";
      }
    }

    // Hit testing skips pointer-events:none. Check the actual text strip against other
    // fragments, including bare text. Generated boxes and backdrop sampling have no reliable
    // bounds. Only the driver's temporary overlay for offscreen password fields is exempt.
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    const extraMasks: Bounds[] = [];
    const labelText = expectedAccount.toLowerCase();
    let maskedSidebar = false;
    let budget = 16384;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (--budget < 0) return "node-budget";
      if (node === overlay || node === marker.firstChild) continue;
      let rects: DOMRectList;
      if (node instanceof Element) {
        const style = getComputedStyle(node);
        if (style.backdropFilter !== "none") {
          // A sidebar backing the marker paints before its children. Cover the whole column.
          // A sibling or overlay could sample the account pixels and spread them elsewhere.
          const panel = node.getBoundingClientRect();
          if (maskedSidebar || node === marker || !node.contains(marker) || !node.matches("header, aside, nav") ||
            !/^blur\(\d+(?:\.\d+)?px\)(?: saturate\(\d+(?:\.\d+)?\))?$/u.test(style.backdropFilter) ||
            node.getClientRects().length !== 1 || panel.width > innerWidth / 3 ||
            panel.left < 0 || panel.right > innerWidth || (panel.left !== 0 && panel.right !== innerWidth) ||
            panel.left > line.left || panel.right < line.right || panel.top > line.top || panel.bottom < line.bottom) return "backdrop-filter";
          extraMasks.push({ x: panel.left, y: 0, width: panel.width, height: innerHeight });
          maskedSidebar = true;
        }
        if (style.mixBlendMode !== "normal" ||
          style.filter !== "none" || style.getPropertyValue("-webkit-box-reflect") !== "none") return "node-effect";
        for (const pseudo of ["::before", "::after"]) {
          if (!["none", "normal"].includes(getComputedStyle(node, pseudo).content)) return "generated-content";
        }
        if (node.contains(marker)) continue;
        rects = node.getClientRects();
      } else {
        // A range includes the logical width of assistive text even when its absolutely
        // positioned parent clips all ink. Any visible part still participates in overlap checks.
        const span = node.parentElement;
        if (span instanceof HTMLSpanElement && span.childNodes.length === 1) {
          const style = getComputedStyle(span);
          if (style.position === "absolute" && style.clip === "rect(0px, 0px, 0px, 0px)" &&
            style.overflow === "hidden" && style.width === "1px" && style.height === "1px") continue;
        }
        range.selectNodeContents(node);
        rects = range.getClientRects();
      }
      budget -= rects.length;
      if (budget < 0) return "rect-budget";
      // Other labels cannot attest identity. Cover each matching text run in full, with
      // space for italic overhang. Never include their text or geometry in the receipt.
      const repeats = node instanceof Text && node.data.toLowerCase().includes(labelText);
      if (repeats && rects.length) {
        const parent = node.parentElement;
        if (!(parent instanceof HTMLElement)) return "repeat-element";
        for (let el: HTMLElement | null = parent; el; el = el.parentElement) {
          const paint = getComputedStyle(el);
          if (paint.transform !== "none" || paint.scale !== "none" || paint.rotate !== "none" || paint.translate !== "none") return "repeat-transform";
          for (const ink of [paint, getComputedStyle(el, "::first-letter"), getComputedStyle(el, "::first-line")]) {
            if (ink.textShadow !== "none" || ink.webkitTextStrokeWidth !== "0px" ||
              ink.textEmphasisStyle !== "none" || ink.fontSize !== paint.fontSize) return "repeat-paint";
          }
        }
        for (const rect of rects) {
          if (rect.width <= 0 || rect.height <= 0 || extraMasks.length >= 126) return "repeat-rect";
          const pad = Math.max(rect.height, parseFloat(getComputedStyle(parent).fontSize));
          const x = Math.max(0, rect.left - pad), y = Math.max(0, rect.top - pad);
          const width = Math.min(innerWidth, rect.right + pad) - x, height = Math.min(innerHeight, rect.bottom + pad) - y;
          if (width > 0 && height > 0) extraMasks.push({ x, y, width, height });
        }
      }
      for (const rect of rects) {
        if (rect.width > 0 && rect.height > 0 && rect.right > line.left && rect.left < line.right &&
          rect.bottom > line.top && rect.top < line.bottom) return "overlap";
      }
    }

    // Allow for glyph overhang without blacking out the rest of a full-width header.
    // Keep unrounded positions for stability checks even if two masks would round alike.
    const pad = Math.max(line.height, parseFloat(getComputedStyle(marker).fontSize));
    const x = Math.max(0, line.left - pad), y = Math.max(0, line.top - pad);
    const bounds = ({ x, y, width, height }: DOMRect) => ({ x, y, width, height });
    return {
      box: bounds(box), line: bounds(line), extraMasks,
      mask: { x, y, width: Math.min(innerWidth, line.right + pad) - x, height: Math.min(innerHeight, line.bottom + pad) - y },
    };
  }

  const region = measure();
  const matches = (overlay?: Element) => typeof region !== "string" && JSON.stringify(region) === JSON.stringify(measure(overlay));
  // The password overlay is a temporary sibling of <body>. Selectors such as :last-child
  // can displace the label only while it is mounted, between the driver's two layout reads.
  let overlayChecked = !document.querySelector('input[type="password"]');
  if (typeof region !== "string" && !overlayChecked) {
    const observer = new MutationObserver(([record]) => {
      observer.disconnect();
      const overlay = record?.addedNodes[0];
      overlayChecked = overlay instanceof Element && overlay.isConnected &&
        overlay.matches('x-pw-glass[popover="manual"]') && matches(overlay) && !document.getAnimations().length;
    });
    observer.observe(document.documentElement, { childList: true });
  }
  return (captured: boolean): LabelRegion | string => {
    if (typeof region === "string") return region;
    if (captured && !overlayChecked) return "overlay-unchecked";
    return matches() ? region : "layout-changed";
  };
}

// The main world has scripts disabled, including MutationObserver callbacks. Run the monitor
// in a private world like the layout observer. Refresh destroys its handle and its measurements.
async function watchAccount(page: Page, session: CDPSession, input: ProtectedDocumentInput, login: URL, trace: Trace) {
  const { accountSelector, expectedAccount, signedOutSelector, documentUrl } = input;
  const safe = async () => page.frames().length === 1 && page.url() === documentUrl && await protectedInputsSafe(page, login.pathname);
  if (!await safe()) {
    trace("account-inputs");
    return;
  }
  const { frameTree } = await session.send("Page.getFrameTree");
  const { executionContextId } = await session.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id, worldName: "clarkcant-account",
  });
  const { result: monitor } = await session.send("Runtime.callFunctionOn", {
    executionContextId,
    // Pass trusted functions into the isolated world. Page data is always a separate argument.
    functionDeclaration: `function(input) { return (${monitorLabel.toString()})(input, ${protectedPasswordFieldsSafe.toString()}); }`,
    arguments: [{ value: { accountSelector, expectedAccount, signedOutSelector, documentUrl, signInPath: login.pathname } }],
  });
  const { objectId } = monitor;
  if (monitor.type !== "function" || !objectId) {
    trace("account-monitor");
    return;
  }
  const read = async (captured: boolean) => {
    const { result, exceptionDetails } = await session.send("Runtime.callFunctionOn", {
      objectId, functionDeclaration: "function (captured) { return this(captured); }",
      arguments: [{ value: captured }], returnByValue: true,
    });
    if (exceptionDetails) return "account-read";
    return result.value as LabelRegion | string;
  };
  const region = await read(false);
  // A trace may return anything; refusing must not hand its value back as an account.
  if (typeof region === "string") {
    trace("account-" + region);
    return;
  }
  const current = async (captured: boolean) => {
    if (!await safe()) {
      trace("recheck-inputs");
      return false;
    }
    const now = await read(captured);
    if (isDeepStrictEqual(region, now)) return true;
    trace("recheck-" + (typeof now === "string" ? now : "region"));
    return false;
  };
  return { region, current };
}

type Operator = (page: Page) => Promise<void>;

/** Only pack-internal integration tests supply an operator, using a disposable account on a local server. */
export async function captureProtectedDocumentWithOperator(
  request: ProtectedDocumentInput & { sessionId?: string },
  operator?: Operator,
  trace: Trace = () => undefined,
): Promise<ProtectedCaptureResult> {
  const input = { ...request };
  let browser: Browser | undefined;
  let result: ProtectedCaptureResult = refused();
  let stage = "input";
  const refuse = (check: string) => {
    trace(check);
    return refused();
  };
  try {
    const urls = approved(input);
    if (!urls || input.captureAllowed !== true || input.signal.aborted || typeof input.handback !== "function") return refuse("input");
    const { login, view } = urls;
    const target = managedProfileDescriptor({
      profileName: `protected_${request.sessionId ?? randomUUID()}`, nodeId: input.nodeId, allowedOrigins: [view.origin],
    });
    if ("refused" in target) return refuse("target");
    stage = "launch";
    browser = await chromium.launch({
      chromiumSandbox: true, headless: !!operator, timeout: 10_000,
      args: ["--proxy-server=direct://", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    });
    input.signal.throwIfAborted();
    const context = await browser.newContext({
      javaScriptEnabled: false, serviceWorkers: "block", acceptDownloads: false, reducedMotion: "reduce",
      viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    const driver = new BrowserDriver({
      profile: { target, allowedOrigins: [view.origin] }, profileDir: "", [protectedPage]: { page, session },
    });
    driver.startLease();
    driver.setHumanTakeover(true);
    const denied = new AbortController();
    let closing = false;
    const deny = (check: string) => {
      // Closing the session trips the same watches, and would bury the check that refused.
      if (!closing) trace("denied-" + check);
      denied.abort();
    };
    const signal = AbortSignal.any([input.signal, denied.signal, AbortSignal.timeout(5 * 60_000)]);
    page.once("close", () => deny("page-close"));
    page.once("crash", () => deny("page-crash"));
    page.once("frameattached", () => deny("frame"));
    page.once("download", () => deny("download"));
    context.once("page", () => deny("new-page"));
    const canceled = new Promise<false>((resolve) => {
      signal.addEventListener("abort", () => {
        driver.stop("The protected session ended.");
        resolve(false);
      }, { once: true });
    });
    try {
      signal.throwIfAborted();
      stage = "sign-in";
      const gate = await restrictPage(page, session, login, view, signal, deny, trace);
      if (!await load(page, login.href, signal) || signal.aborted) return refuse("sign-in-load");
      if (operator) await Promise.race([operator(page), canceled]);
      if (signal.aborted || await Promise.race([input.handback(), canceled]) !== true) return refuse("handback");
      stage = "refresh";
      await gate.handback();
      signal.throwIfAborted();
      driver.setHumanTakeover(false);
      if (!await gate.refresh()) return refused();
      stage = "account";
      const account = await watchAccount(page, session, input, login, trace);
      if (!account) return refused();
      const allowed = () => !signal.aborted && request.captureAllowed === true;
      stage = "observe";
      const { observation, captureRegions } = await driver.observe();
      if (!allowed() || !await account.current(false)) return refuse("before-capture");
      stage = "capture";
      const capture = await driver.captureArtifact({
        targetId: target.targetId, observationId: observation.observationId, leaseEpoch: observation.leaseEpoch,
        actionId: `act_${randomUUID()}`, expectedTargetVersion: driver.targetVersion,
        operation: "screenshot", arguments: { kind: "viewport" }, consequential: false,
      }, { approvalGranted: false, captureAllowed: request.captureAllowed });
      if (!capture.ok) return refuse("capture: " + capture.message);
      if (!allowed() || !await account.current(true)) return refuse("after-capture");
      stage = "mask";
      const artifact = await maskProtectedPng(capture.artifact, account.region, signal);
      // A stable DOM cannot prove the server still accepts the session. Refresh after the offline
      // work and release only the verified masked frame, never the original or the mask coordinates.
      if (!artifact || !allowed()) return refuse(artifact ? "disallowed" : "mask");
      stage = "final-refresh";
      if (!await gate.refresh()) return refused();
      const fresh = await watchAccount(page, session, input, login, trace);
      if (allowed() && isDeepStrictEqual(account.region, fresh?.region)) {
        // The reviewed 1280 × 720 viewport has one image pixel per observed CSS pixel.
        // The final server read verifies the account only. Never use its layout for this frame.
        const { observationId, zoom, viewport } = artifact.provenance;
        const withoutSidebar = observationId === observation.observationId && zoom === 1 && viewport.scale === 1
          ? dashboardContentBounds(captureRegions) : undefined;
        result = { ok: true, artifact, ...(withoutSidebar && { withoutSidebar }) };
      } else trace("final-account");
    } finally {
      closing = true;
      await driver.close();
    }
  } catch {
    // A browser or callback error may quote page content, credentials, or a URL.
    return refuse("threw-at-" + stage);
  } finally {
    await browser?.close().catch(() => { result = refuse("close"); });
  }
  return input.signal.aborted || request.captureAllowed !== true ? refuse("withdrawn") : result;
}
