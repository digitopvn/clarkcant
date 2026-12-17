/// <reference lib="dom" />
import { randomUUID } from "node:crypto";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import { protectedInputsSafe, refuseCapture, type BrowserCaptureResult } from "./capture.ts";
import { BrowserDriver } from "./driver.ts";
import { managedProfileDescriptor } from "./index.ts";

export interface ProtectedDocumentInput {
  nodeId: string;
  signInUrl: string;
  documentUrl: string;
  accountSelector: string;
  expectedAccount: string;
  signedOutSelector: string;
  signal: AbortSignal;
  captureAllowed: boolean;
  handback: () => Promise<boolean>;
}

// Pack-private binding. Never expose the operator's Page, session, or driver to a host callback.
export const protectedPage = Symbol("protectedPage");
const refused = () => refuseCapture("The protected view or account could not be verified. No image was returned.");

function approved(input: ProtectedDocumentInput) {
  const login = URL.parse(input.signInUrl);
  const view = URL.parse(input.documentUrl);
  return login && view && view.protocol === "http:" && view.hostname === "127.0.0.1" && view.port && view.port !== "0" &&
    view.origin + view.pathname === input.documentUrl && login.origin === view.origin &&
    login.origin + login.pathname + login.search === input.signInUrl && login.pathname !== view.pathname &&
    input.nodeId.trim() && input.accountSelector.trim() && input.signedOutSelector.trim() && input.expectedAccount.trim()
    ? { login, view } : undefined;
}

// A context route catches the very first request of a new tab. Chromium's Fetch domain also sees
// redirect hops, and lets us discard responses to requests that were pending at handback.
async function restrictPage(page: Page, session: CDPSession, login: URL, view: URL, signal: AbortSignal, deny: () => void) {
  let owner = true;
  let read = false;
  const pending = new Map<string, boolean>();
  const { frameTree } = await session.send("Page.getFrameTree");
  const mainId = frameTree.frame.id;
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame() || (frame.url() !== view.href && (!owner || frame.url() !== login.href))) deny();
  });
  await page.context().route("**/*", (route) => {
    try {
      if (!signal.aborted && route.request().frame() === page.mainFrame()) return route.continue();
    } catch {
      // A new tab's document request can precede creation of its frame.
    }
    deny();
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
    if (!allowed && document) deny();
    const answer = allowed && !signal.aborted
      ? session.send("Fetch.continueRequest", { requestId, interceptResponse: !response })
      : session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    answer.catch(deny);
  });
  await session.send("Network.setCacheDisabled", { cacheDisabled: true });
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });

  return {
    async handback() {
      owner = false;
      if ([...pending.values()].includes(true)) deny();
      pending.clear();
      signal.throwIfAborted();
      await session.send("Input.setIgnoreInputEvents", { ignore: true });
      await session.send("Page.stopLoading");
    },
    async refresh() {
      signal.throwIfAborted();
      read = true;
      const loaded = await load(page, view.href, signal);
      return loaded && !read && !signal.aborted;
    },
  };
}

async function load(page: Page, address: string, signal: AbortSignal) {
  const response = await page.goto(address, { waitUntil: "load", timeout: 15_000, signal });
  return response?.status() === 200 && !response.request().redirectedFrom() && !response.fromServiceWorker() &&
    response.url() === address && page.url() === address && /^text\/html(?:;|$)/i.test(response.headers()["content-type"] ?? "");
}

// The marker attests only to what this trusted server rendered. Return a boolean, never account text.
async function matches(page: Page, input: ProtectedDocumentInput, login: URL) {
  const { accountSelector, expectedAccount, signedOutSelector, documentUrl } = input;
  if (page.frames().length !== 1 || page.url() !== documentUrl || !await protectedInputsSafe(page)) return false;
  return page.evaluate(({ accountSelector, expectedAccount, signedOutSelector, documentUrl, signInPath }) => {
    if (location.href !== documentUrl || document.querySelector(signedOutSelector) ||
      document.querySelector('iframe, frame, object, embed, [data-sitekey], input[name*="captcha" i], [autocomplete~="username" i]') ||
      Array.from(document.forms).some((form) => new URL(form.action).pathname === signInPath)) return false;
    const markers = document.querySelectorAll(accountSelector);
    const marker = markers[0];
    if (markers.length !== 1 || !(marker instanceof HTMLElement) ||
      !marker.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
      marker.innerText.trim() !== expectedAccount || marker.textContent?.trim() !== expectedAccount) return false;
    const range = document.createRange();
    range.selectNodeContents(marker);
    const box = range.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0 &&
      box.right <= innerWidth && box.bottom <= innerHeight &&
      marker.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }, { accountSelector, expectedAccount, signedOutSelector, documentUrl, signInPath: login.pathname });
}

type Operator = (page: Page) => Promise<void>;

/** Only pack-internal integration tests supply an operator, using a disposable account on a local server. */
export async function captureProtectedDocumentWithOperator(
  request: ProtectedDocumentInput,
  operator?: Operator,
): Promise<BrowserCaptureResult> {
  const input = { ...request };
  let browser: Browser | undefined;
  let result = refused();
  try {
    const urls = approved(input);
    if (!urls || input.captureAllowed !== true || input.signal.aborted || typeof input.handback !== "function") return refused();
    const { login, view } = urls;
    const target = managedProfileDescriptor({
      profileName: `protected_${randomUUID()}`, nodeId: input.nodeId, allowedOrigins: [view.origin],
    });
    if ("refused" in target) return refused();
    browser = await chromium.launch({
      chromiumSandbox: true, headless: !!operator, timeout: 10_000,
      args: ["--proxy-server=direct://", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    });
    input.signal.throwIfAborted();
    const context = await browser.newContext({
      javaScriptEnabled: false, serviceWorkers: "block", acceptDownloads: false, reducedMotion: "reduce",
    });
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    const driver = new BrowserDriver({
      profile: { target, allowedOrigins: [view.origin] }, profileDir: "", [protectedPage]: { page, session },
    });
    driver.startLease();
    driver.setHumanTakeover(true);
    const denied = new AbortController();
    const deny = () => denied.abort();
    const signal = AbortSignal.any([input.signal, denied.signal, AbortSignal.timeout(5 * 60_000)]);
    page.once("close", deny);
    page.once("crash", deny);
    page.once("frameattached", deny);
    page.once("download", deny);
    context.once("page", deny);
    const canceled = new Promise<false>((resolve) => {
      signal.addEventListener("abort", () => {
        driver.stop("The protected session ended.");
        resolve(false);
      }, { once: true });
    });
    try {
      signal.throwIfAborted();
      const gate = await restrictPage(page, session, login, view, signal, deny);
      if (!await load(page, login.href, signal) || signal.aborted) return refused();
      if (operator) await Promise.race([operator(page), canceled]);
      if (signal.aborted || await Promise.race([input.handback(), canceled]) !== true) return refused();
      await gate.handback();
      signal.throwIfAborted();
      driver.setHumanTakeover(false);
      if (!await gate.refresh() || !await matches(page, input, login)) return refused();
      const { observation } = await driver.observe();
      if (!await matches(page, input, login)) return refused();
      const capture = await driver.captureArtifact({
        targetId: target.targetId, observationId: observation.observationId, leaseEpoch: observation.leaseEpoch,
        actionId: `act_${randomUUID()}`, expectedTargetVersion: driver.targetVersion,
        operation: "screenshot", arguments: { kind: "viewport" }, consequential: false,
      }, { approvalGranted: false, captureAllowed: request.captureAllowed });
      // A stable DOM cannot prove the server still accepts the session. Recheck before releasing pixels.
      if (capture.ok && await matches(page, input, login) && await gate.refresh() &&
        await matches(page, input, login) && !signal.aborted) result = capture;
    } finally {
      await driver.close();
    }
  } catch {
    // A browser or callback error may quote page content, credentials, or a URL.
    return refused();
  } finally {
    await browser?.close().catch(() => { result = refused(); });
  }
  return input.signal.aborted || request.captureAllowed !== true ? refused() : result;
}
