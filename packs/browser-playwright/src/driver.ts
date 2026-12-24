/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import {
  type AutomationAction,
  type AutomationTarget,
  type Observation,
  automationActionSchema,
  observationIdSchema,
} from "@clarkcant/contracts";
import {
  chromium,
  type BrowserContext,
  type CDPSession,
  type Locator,
  type Page,
  type Request,
  type Response,
} from "playwright";

import {
  REF_ATTRIBUTE,
  capturePng,
  readLayout,
  refuseCapture,
  type BrowserCaptureRegion,
  type BrowserCaptureResult,
  type CaptureObservation,
  type FirstScreen,
  type PublicLayout,
} from "./capture.ts";
import { PublicScripts, stopEndlessMotion, withoutPeerConnections, type PublicPageState } from "./public-scripts.ts";
import { SUPPORTED_OPERATIONS, managedProfileDescriptor, resolveLocator, reviewAction } from "./index.ts";
import { captureInProcess, protectedPage, type ProtectedDocumentInput } from "./protected-process.ts";

export { PUBLIC_SCRIPT_LIMITS, type PublicPageState } from "./public-scripts.ts";
export type { BrowserCaptureArtifact, BrowserCaptureRegion, BrowserCaptureResult, BrowserCaptureSource, FirstScreen } from "./capture.ts";

/** Trusted host only. The operator owns sign-in. Handback never authorizes retention or transfer. */
export function captureProtectedDocument(input: ProtectedDocumentInput): Promise<BrowserCaptureResult> {
  return captureInProcess(input, new URL("./protected-child.ts", import.meta.url));
}

/**
 * Playwright-backed browser driver.
 *
 * The control contract lives in `@clarkcant/contracts` and the policy in this pack: this file
 * is only the mechanics. Three decisions are worth reading.
 *
 * 1. **A managed profile, never the user's browser.** `launchPersistentContext` with a
 *    profile directory this driver owns. Attaching to the operator's Chrome would inherit
 *    every logged-in session, which is the opposite of least privilege.
 * 2. **Element references are attributes this driver stamps, not coordinates.** An action
 *    targets `[data-cc-ref="…"]`. If the attribute is gone at action time the element has
 *    been replaced and the plan is stale, which turns "the page moved" from a wrong click
 *    into an explicit re-observation.
 * 3. **Navigation is checked against the profile's declared origins** before it happens, the
 *    page's own included: a link or a form pointing elsewhere is stopped before its request
 *    leaves, a document the page or a frame is about to load from elsewhere (a script's
 *    navigation, a redirect's hop) is answered on the spot inside the browser so the page
 *    stays put, a script cannot open a window and a new tab is closed, and a page that still
 *    ends up elsewhere (where a `goto` landed, or where an observation finds it) is taken
 *    back to a blank page. The model does
 *    not get to name a new destination, directly or by clicking one.
 * 4. **A click's outcome is the answer to what it sent.** A submit that was dispatched but
 *    never answered is `unknown`, not `applied` (`watchClickRequests`).
 */

export interface DriverProfile {
  target: AutomationTarget;
  allowedOrigins: string[];
  /** Exactly one public document. No cookies from another session, input, active content or foreign assets. */
  publicDocument?: string;
  /** Let that document run its own code while it opens, for a page that shows nothing without it. See `PublicScripts`. */
  publicScripts?: boolean;
  downloadRoot?: string;
  /** Ask sites for their reduced-motion layout before the first navigation. */
  reducedMotion?: boolean;
  /** Device pixels per CSS pixel in the managed browser. */
  deviceScaleFactor?: number;
}

/**
 * One element an observation stamped, as a planner can name it.
 *
 * Everything here except `ref` is read from the page, so it is the page's own words: data to plan with, never an
 * instruction to follow. `submits` is the driver's reading of the markup (a submit control, or a button that would
 * submit its form), which is what a caller classifies a click as consequential from.
 */
export interface ObservedElement {
  ref: string;
  tag: string;
  role: string | null;
  /** The accessible name, as far as the markup says: `aria-label`, then `name`, then the visible text. */
  name: string;
  /** The `type` attribute, for inputs and buttons. */
  type: string | null;
  submits: boolean;
}

export interface ObserveResult {
  observation: Observation;
  /** Bounded, untrusted hints in viewport CSS pixels. Use only with this observation's screenshot action. */
  captureRegions?: BrowserCaptureRegion[];
  /** Control boxes from the same layout, used only to avoid cropping through a button or link. */
  captureControls?: BrowserCaptureRegion["bounds"][];
  /** What the first screen of a public document shows, from the same layout. */
  firstScreen?: FirstScreen;
  /** What each stamped reference is, in the order the page lists them. */
  elements: ObservedElement[];
  /** Where the page is now, so a caller can hold it to the declared origins. */
  url: string;
  title: string;
}

export interface ActResult {
  status: "applied" | "refused" | "failed" | "unknown";
  verification: "observed-applied" | "observed-absent" | "not-observed" | "not-applicable";
  message: string;
  requiresReobservation: boolean;
  /**
   * Whether the action sent something that can carry an effect outside: a request other than a read. Set by a click,
   * whatever the caller classified it as, so a click nobody marked consequential that turned out to submit is still
   * known to have submitted.
   */
  sentEffect?: boolean;
}

/** How long a click waits for the answers to the requests it sent, unless the profile says otherwise. */
const DEFAULT_ANSWER_TIMEOUT_MS = 5000;
/** How long after a click returns a request it started is still counted as the click's. */
const REQUEST_GRACE_MS = 250;

/** What came back for the requests one click sent. */
type ClickAnswer =
  | { kind: "none" }
  | { kind: "answered"; statuses: number[] }
  | { kind: "no-answer"; pending: number }
  | { kind: "failed"; reason: string };

/**
 * Follow the requests one click sends, and hear whether each was answered.
 *
 * A click resolves when the browser has dispatched it, not when the form it submitted was answered: a plain form POST
 * or a script's `fetch` returns control at once and the request is still on its way. "The click landed" then says
 * nothing about the submission, and a server that never answers would read as done. So the requests that can carry an
 * effect — anything but a read, and the page's own navigation — are followed until each has an answer or the deadline
 * passes, and one still waiting at the deadline, or one that broke after it left, is what the driver calls unknown.
 */
function watchClickRequests(
  page: Page,
  /** Requests the driver stops before they leave (`BrowserDriver.#blocks`): they send nothing and are not waited on. */
  blocks: (request: Request) => boolean,
  current: () => boolean,
): {
  settle: (timeoutMs: number) => Promise<ClickAnswer>;
  stop: () => void;
  /** Whether the click started a navigation of the page itself, which replaces every stamped reference. */
  navigated: () => boolean;
  /** How many requests other than reads the click started, answered or not. */
  sent: () => number;
  /** Where the click tried to take the page or one of its frames outside the declared origins, and was stopped. */
  blocked: () => string[];
} {
  const pending = new Set<Request>();
  let sent = 0;
  const statuses: number[] = [];
  const failures: string[] = [];
  const blocked: string[] = [];
  const mainFrame = page.mainFrame();
  let navigated = false;
  const isPageNavigation = (request: Request): boolean => {
    try {
      return request.isNavigationRequest() && request.frame() === mainFrame;
    } catch {
      // A service worker's request has no frame, and it is not the page's navigation.
      return false;
    }
  };
  const onRequest = (request: Request): void => {
    if (!current()) return;
    // A redirect is the same submission answered with "go there": the first request has its answer.
    const from = request.redirectedFrom();
    if (from !== null && pending.delete(from)) statuses.push(302);
    if (blocks(request)) {
      if (blocked.length < 5) blocked.push(request.url().slice(0, 200));
      return;
    }
    const pageNavigation = isPageNavigation(request);
    if (pageNavigation) navigated = true;
    const writes = !["GET", "HEAD", "OPTIONS"].includes(request.method());
    if (pageNavigation || writes) pending.add(request);
    // A redirect's follow-up is the same submission; a page's GET navigation is a read.
    if (writes && from === null) sent += 1;
  };
  // The status line is the site's answer. A body that is cut off after it (Chromium aborts a 204's) changes nothing.
  const onResponse = (response: Response): void => {
    if (pending.delete(response.request())) statuses.push(response.status());
  };
  const onFinished = (request: Request): void => {
    pending.delete(request);
  };
  const onFailed = (request: Request): void => {
    if (!current() || blocks(request)) return;
    if (pending.delete(request)) failures.push(request.failure()?.errorText ?? "the request failed");
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfinished", onFinished);
  page.on("requestfailed", onFailed);
  const stop = (): void => {
    page.off("request", onRequest);
    page.off("response", onResponse);
    page.off("requestfinished", onFinished);
    page.off("requestfailed", onFailed);
  };
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  return {
    stop,
    navigated: () => navigated,
    sent: () => sent,
    blocked: () => [...blocked],
    async settle(timeoutMs) {
      await sleep(REQUEST_GRACE_MS);
      const deadline = Date.now() + timeoutMs;
      while (current() && pending.size > 0 && Date.now() < deadline) await sleep(50);
      stop();
      if (pending.size > 0) return { kind: "no-answer", pending: pending.size };
      const [failure] = failures;
      if (failure !== undefined) return { kind: "failed", reason: failure };
      return statuses.length === 0 ? { kind: "none" } : { kind: "answered", statuses };
    },
  };
}

export class BrowserDriver {
  readonly #profile: DriverProfile;
  readonly #profileDir: string;
  readonly #protected: boolean;
  #context: BrowserContext | undefined;
  #page: Page | undefined;
  #session: CDPSession | undefined;
  #captureObservation: CaptureObservation | undefined;
  #captureGeneration = 0;
  #publicLoaded = false;
  readonly #scripts: PublicScripts | undefined;
  #publicState: PublicPageState | undefined;
  /** The browser start under way, shared by every caller that needs the page meanwhile and awaited by `close`. */
  #launching: Promise<Page> | undefined;
  #closed = false;
  #epoch = 0;
  #commands = new AbortController();
  readonly #pendingDocuments = new Set<string>();
  #leaseActive = false;
  #observations = new Map<string, Observation>();
  #stopped = false;
  #humanTakeover = false;
  /**
   * Action ids whose outcome is genuinely unknown.
   *
   * A timed-out click may or may not have landed. Retrying it is the one thing that turns
   * "maybe it submitted" into "it submitted twice", and a double submit is not a retry — it is a
   * second application, order or payment. An entry here is cleared only by a fresh observation,
   * which is the act of finding out what actually happened.
   */
  readonly #unresolved = new Set<string>();
  readonly #answerTimeoutMs: number;
  readonly #hostResolverRules: readonly string[];
  #targetVersion = "1";

  constructor(input: {
    profile: DriverProfile;
    profileDir: string;
    [protectedPage]?: { page: Page; session: CDPSession };
    answerTimeoutMs?: number;
    /** Chromium `--host-resolver-rules` entries (`MAP host address`) that fix where a named site is found. */
    hostResolverRules?: readonly string[];
  }) {
    this.#profile = input.profile;
    this.#profileDir = input.profileDir;
    this.#scripts = input.profile.publicDocument && input.profile.publicScripts ? new PublicScripts() : undefined;
    const bound = input[protectedPage];
    this.#protected = !!bound;
    if (bound) {
      this.#page = bound.page;
      this.#context = bound.page.context();
      this.#session = bound.session;
      bound.page.on("framenavigated", () => this.#invalidateCapture());
    }
    this.#answerTimeoutMs = input.answerTimeoutMs ?? DEFAULT_ANSWER_TIMEOUT_MS;
    this.#hostResolverRules = input.hostResolverRules ?? [];
  }

  get target(): AutomationTarget {
    return this.#profile.target;
  }

  get leaseEpoch(): number {
    return this.#epoch;
  }

  /** Bumped on navigation or return from human control, when the page may have changed. */
  get targetVersion(): string {
    return this.#targetVersion;
  }

  #originAllowed(parsed: URL): boolean {
    return this.#profile.allowedOrigins.some((origin) => parsed.origin === origin || parsed.hostname === origin);
  }

  /** Whether a page the browser is on, or is going to, is somewhere the profile declared. `about:blank` is nowhere. */
  #pageAllowed(url: string): boolean {
    if (url === "about:blank") return true;
    try {
      return this.#originAllowed(new URL(url));
    } catch {
      return false;
    }
  }

  /** Refuse to navigate anywhere the profile did not declare. */
  #assertOriginAllowed(url: string): void {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(`${url} is not an absolute URL`);
    }
    if (!this.#originAllowed(parsed)) {
      throw new Error(
        `navigation to ${parsed.origin} is outside this profile's declared origins [${this.#profile.allowedOrigins.join(", ")}]`,
      );
    }
  }

  get #publicLayout(): PublicLayout {
    return !this.#profile.publicDocument ? false : this.#scripts ? "scripted" : "static";
  }

  /** Whether the page is still the public document that was asked for. Its own code may have added a place within it. */
  #onPublicDocument(page: Page): boolean {
    const url = page.url();
    return (this.#scripts ? url.replace(/#.*$/s, "") : url) === this.#profile.publicDocument;
  }

  /** What a public page that ran its own code is known to lack, once it has settled. */
  get publicState(): PublicPageState | undefined {
    return this.#publicState && { ...this.#publicState };
  }

  /** Whether a document may load: somewhere declared, or a frame's own inline document. */
  #documentAllowed(url: string): boolean {
    return url === "about:srcdoc" || this.#pageAllowed(url);
  }

  /**
   * Whether the browser stopped this request before it left (`#stopForeignDocuments`): a document the page or one of its
   * frames was about to load from somewhere undeclared, a redirect's next hop included.
   */
  #blocks(request: Request): boolean {
    if (this.#documentAllowed(request.url())) return false;
    try {
      return request.isNavigationRequest() && request.frame().page() === this.#page;
    } catch {
      // A service worker's request has no frame, and is not a navigation of anything.
      return false;
    }
  }

  /**
   * Hold every document this page or its frames load at the browser, before it leaves, and answer one bound for
   * somewhere undeclared with `204 No Content`: a navigation answered that way does not happen, so the page stays where
   * it was. Only documents are held, through the page's own DevTools session, so a page's other requests are never
   * waited on — Playwright's `route` holds every request until the page's own thread is free to describe it, which
   * delays a submission a busy page sent. Redirect hops are held too. The public-document profile cannot
   * submit anything. Hold its subresources too, permitting only static assets from this exact origin, and for one that
   * draws itself its own scripts and what they read there.
   */
  async #stopForeignDocuments(page: Page, context: BrowserContext): Promise<void> {
    const session: CDPSession = await context.newCDPSession(page);
    const document = this.#profile.publicDocument ? new URL(this.#profile.publicDocument) : undefined;
    const scripts = document && this.#scripts;
    const assets = new Set(["Stylesheet", "Font", "Image", ...(scripts ? ["Script", "XHR", "Fetch"] : [])]);
    let started = false;
    session.on("Fetch.requestPaused", (event) => {
      const { requestId } = event;
      if (event.responseStatusCode !== undefined || event.responseErrorReason !== undefined) {
        // An interrupted navigation can race stopLoading. A stale response must never replace the
        // person's page, even if the server has already received the request.
        const current = this.#pendingDocuments.delete(requestId);
        const status = event.responseStatusCode;
        const answer = !current ? session.send("Fetch.fulfillRequest", { requestId, responseCode: 204 })
          : !scripts || status === undefined ? session.send("Fetch.continueRequest", { requestId })
          // Any other answer is not the page. Its code would run before the navigation is refused, with no policy on it.
          : status !== 200 ? session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
          : scripts.answerDocument(session, requestId, event.responseHeaders ?? [], document.origin);
        answer.catch(() => undefined);
        return;
      }
      let allowed = this.#documentAllowed(event.request.url);
      if (document) {
        const url = URL.parse(event.request.url);
        const main = event.resourceType === "Document";
        allowed = !event.redirectedRequestId && !!url && !url.username && !url.password && url.origin === document.origin &&
          event.request.method === "GET" && (main ? !started && url.href === document.href : assets.has(event.resourceType)) &&
          // A page that listens for news holds the line open. The browser counts it among the ordinary reads.
          !Object.entries(event.request.headers).some(([name, value]) => name.toLowerCase() === "accept" && value.includes("text/event-stream"));
        if (main && allowed) started = true;
        if (scripts) {
          if (!allowed) scripts.refused();
          else if (!scripts.admit(event.networkId)) allowed = false;
        }
      }
      const interceptResponse = allowed && event.resourceType === "Document" && !this.#humanTakeover && !this.#stopped;
      if (interceptResponse) this.#pendingDocuments.add(requestId);
      // A document that runs its code only ever arrives with its policy, so one that cannot be given it does not arrive.
      else if (scripts && event.resourceType === "Document") allowed = false;
      const answer = allowed
        ? session.send("Fetch.continueRequest", { requestId, interceptResponse })
        // A page that asks to move on stays where it is, instead of giving way to the browser's own error page.
        : document && !(scripts && event.resourceType === "Document") ? session.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" })
        : session.send("Fetch.fulfillRequest", { requestId: event.requestId, responseCode: 204 });
      // A request whose page closed or navigated on meanwhile has nobody left to answer.
      answer.catch(() => undefined);
    });
    await session.send("Fetch.enable", {
      patterns: [{ urlPattern: "*", ...(document ? {} : { resourceType: "Document" as const }), requestStage: "Request" }],
    });
    await scripts?.watch(session);
    this.#session = session;
    // Even a page-initiated reload at the same URL replaces the document the host saw.
    page.on("framenavigated", () => {
      this.#publicLoaded = false;
      this.#invalidateCapture();
    });
  }

  /**
   * The page, starting the browser the first time. Callers that arrive while it is starting share that one start, and
   * `close` waits for it: a browser still starting when the driver was closed is closed as soon as it is up, never
   * handed out, and nothing is started after a close.
   */
  #ensurePage(): Promise<Page> {
    if (this.#closed) return Promise.reject(new Error("this browser driver was closed; no browser will be started"));
    if (this.#page) return Promise.resolve(this.#page);
    this.#launching ??= this.#launch().finally(() => {
      this.#launching = undefined;
    });
    return this.#launching;
  }

  async #launch(): Promise<Page> {
    const isolated = this.#profile.publicDocument !== undefined;
    const site = this.#profile.publicDocument ? new URL(this.#profile.publicDocument) : undefined;
    // One site only. A name or port nobody checked is never looked up, whatever asks for it.
    const at = site && `${site.hostname}:${site.port || (site.protocol === "https:" ? "443" : "80")}`;
    const rules = !site ? this.#hostResolverRules : [
      ...(this.#hostResolverRules.length
        ? this.#hostResolverRules.map((rule) => rule.replace(`MAP ${site.hostname} `, `MAP ${at} `)) : [`MAP ${at} ${site.hostname}`]),
      "MAP * ~NOTFOUND",
    ];
    if (!isolated) mkdirSync(this.#profileDir, { recursive: true });
    const context = await chromium.launchPersistentContext(isolated ? "" : this.#profileDir, {
      headless: true,
      ...(isolated ? {
        chromiumSandbox: true, javaScriptEnabled: this.#scripts !== undefined, serviceWorkers: "block" as const,
        acceptDownloads: false, reducedMotion: "reduce" as const, timeout: 10_000,
      } : {}),
      ...(this.#profile.reducedMotion ? { reducedMotion: "reduce" as const } : {}),
      ...(this.#profile.deviceScaleFactor === undefined ? {} : { deviceScaleFactor: this.#profile.deviceScaleFactor }),
      args: [
        // An HTTP proxy would resolve the hostname itself instead of using the checked address.
        ...(isolated ? ["--proxy-server=direct://"] : []),
        ...(rules.length ? [`--host-resolver-rules=${rules.join(",")}`] : []),
      ],
    });
    this.#context = context;
    let page: Page;
    /*
     * One page. A script cannot open a window, and a new tab that opens anyway (a link's `target`) is closed at once.
     * The page's documents are held to the declared sites before they load; where the page ended up is still checked
     * after every navigation and before every observation. A page these could not be set up on is never handed out,
     * and a browser whose page could not even be opened is closed here, so it does not keep holding the profile while
     * the next call starts another one on it.
     */
    try {
      const [existing] = context.pages();
      page = existing ?? (await context.newPage());
      await context.addInitScript(() => {
        window.open = () => null;
      });
      if (this.#scripts) await context.addInitScript(withoutPeerConnections);
      context.on("page", (opened) => {
        if (opened !== page) void opened.close().catch(() => undefined);
      });
      await this.#stopForeignDocuments(page, context);
      // Closed while it was starting: the close is waiting on this start, so the browser is shut here, before it
      // returns, rather than left running with nobody holding it.
      if (this.#closed) throw new Error("this browser driver was closed while its browser was starting");
    } catch (cause) {
      this.#context = undefined;
      await context.close().catch(() => undefined);
      throw cause;
    }
    this.#page = page;
    return page;
  }

  /**
   * Take the page back to a blank one when it ended up somewhere undeclared, however it got there. Returns where it was.
   * Nothing is read from or done on a page this profile was never allowed to be on.
   */
  async #leaveIfOutside(page: Page): Promise<string | undefined> {
    const url = page.url();
    if (this.#pageAllowed(url)) return undefined;
    await page.goto("about:blank").catch(() => undefined);
    this.#bumpTargetVersion();
    return url;
  }

  /** Cancel both Playwright's wait and the load on this managed page. */
  async #navigate(page: Page, url: string, signal: AbortSignal): Promise<Response | null> {
    const session = this.#session;
    if (!session) throw new Error("the managed browser session is unavailable");
    const cancel = () => {
      void session.send("Page.stopLoading").catch(() => undefined);
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await page.goto(url, this.#profile.publicDocument
        // What a page with its own code still does after its first answer is `PublicScripts`' to wait for.
        ? { waitUntil: this.#scripts ? "commit" : "load", timeout: 15_000, signal }
        : { waitUntil: "domcontentloaded", signal });
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  /**
   * Start a fresh lease epoch.
   *
   * Bumping the epoch invalidates every outstanding observation, which is what makes a
   * local stop effective against a plan that was captured before it.
   */
  startLease(): number {
    this.#stopped = false;
    this.#leaseActive = true;
    this.#advanceEpoch();
    return this.#epoch;
  }

  /**
   * Stop. Local and immediate: it does not wait for a remote acknowledgement, and no
   * subsequent action can be sent under the previous epoch.
   */
  stop(reason: string): { epoch: number; reason: string } {
    this.#stopped = true;
    this.#leaseActive = false;
    this.#advanceEpoch();
    return { epoch: this.#epoch, reason };
  }

  /** Fence both sides of the handoff. A request made while paused must not become valid on release. */
  setHumanTakeover(active: boolean): void {
    if (this.#humanTakeover === active) return;
    this.#humanTakeover = active;
    this.#advanceEpoch();
    if (!active) this.#bumpTargetVersion();
  }

  #advanceEpoch(): void {
    this.#epoch += 1;
    this.#pendingDocuments.clear();
    this.#observations.clear();
    this.#invalidateCapture();
    // Cancel Playwright's own waits as well as invalidating their results. A disabled button could
    // otherwise become actionable and submit while the person is already in control.
    this.#commands.abort();
    this.#commands = new AbortController();
  }

  #controlRefusal(epoch: number): ActResult | undefined {
    let message: string;
    if (this.#closed) message = "this browser driver was closed";
    else if (this.#stopped) message = "a stop was requested on this target";
    else if (this.#humanTakeover) message = "the user has takeover of this target";
    else if (epoch !== this.#epoch) message = "the browser lease changed; observe again";
    else return;
    return { status: "refused", verification: "not-applicable", message, requiresReobservation: false };
  }

  #assertControl(epoch: number): void {
    const refusal = this.#controlRefusal(epoch);
    if (refusal) throw new Error(refusal.message);
  }

  /** After dispatch a missing observation is not evidence that nothing was sent. */
  #interruptedAction(actionId: string, sentEffect = false): ActResult {
    this.#unresolved.add(actionId);
    return {
      status: "unknown",
      verification: "not-observed",
      message: "the browser could not verify the action; the page must be observed before retrying",
      requiresReobservation: true,
      ...(sentEffect && { sentEffect: true }),
    };
  }

  /** Check between page operations and before releasing either data or a browser error to the caller. */
  async #readPage<T>(read: (page: Page, check: () => void) => Promise<T>): Promise<T> {
    const epoch = this.#epoch;
    const check = () => this.#assertControl(epoch);
    check();
    try {
      const page = await this.#ensurePage();
      check();
      return await read(page, check);
    } finally {
      check();
    }
  }

  #invalidateCapture(): void {
    this.#captureGeneration += 1;
    this.#captureObservation = undefined;
  }

  /**
   * Capture an observation.
   *
   * Element references are stamped onto the live DOM so an action can prove the element is
   * still the one that was planned against. The screenshot is a reference, not bytes: the
   * policy layer decides retention, and raw frames never enter the event log.
   */
  observe(): Promise<ObserveResult> {
    return this.#readPage((page, check) => this.#observe(page, check));
  }

  async #observe(page: Page, check: () => void): Promise<ObserveResult> {
    await this.#leaveIfOutside(page);
    check();
    if (this.#profile.publicDocument && !this.#publicLoaded && page.url() !== "about:blank") {
      await page.goto("about:blank");
      check();
    }

    if (this.#profile.publicDocument && this.#session) await stopEndlessMotion(this.#session).catch(() => undefined);
    this.#invalidateCapture();
    const generation = this.#captureGeneration;
    // Bracket reference collection so a concurrent layout change never becomes the baseline for an earlier view.
    // A page too large to verify can still be observed for ordinary DOM actions.
    const measure = () => this.#session && readLayout(this.#session, this.#publicLayout).catch(() => undefined);
    const before = await measure();
    check();
    // Protected captures need only viewport geometry. Never collect labels or stamp input references there.
    const elements = this.#protected ? [] : await page.evaluate((attribute: string) => {
      const selector = 'a[href], button, input, select, textarea, [role], [data-testid]';
      const nodes = [...document.querySelectorAll(selector)].slice(0, 500);
      let index = 0;
      return nodes.map((node) => {
        index += 1;
        const ref = `el_${Date.now().toString(36)}_${index}`;
        node.setAttribute(attribute, ref);
        const element = node as HTMLElement;
        const tag = element.tagName.toLowerCase();
        const type = element.getAttribute("type");
        const name = (
          element.getAttribute("aria-label") ??
          element.getAttribute("name") ??
          (element instanceof HTMLInputElement && (type === "submit" || type === "button") ? element.value : null) ??
          (element.textContent ?? "")
        )
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 80);
        // What pressing it would submit: an input or button that is a submit control, where a button with no type is
        // one when it sits in a form. A script can make anything submit, which is why a caller may still say a click
        // is consequential when this says it is not; it can never say the opposite.
        const lowerType = (type ?? "").toLowerCase();
        const submits =
          (tag === "input" && (lowerType === "submit" || lowerType === "image")) ||
          (tag === "button" && (lowerType === "submit" || (lowerType === "" && element.closest("form") !== null)));
        return { ref, tag, role: element.getAttribute("role"), name, type, submits };
      });
    }, REF_ATTRIBUTE);
    check();

    const refs = elements.map((element) => element.ref);
    const containsSensitiveInput = await page.evaluate(() => {
      const active = document.activeElement;
      if (active === null) return false;
      return active.getAttribute("type") === "password";
    });
    check();

    const observation: Observation = {
      observationId: observationIdSchema.parse(`obs_${randomUUID()}`),
      targetId: this.#profile.target.targetId,
      leaseEpoch: this.#epoch,
      capturedAt: new Date().toISOString() as Observation["capturedAt"],
      screenshotRef: `screenshot:${this.#profile.target.targetId}:${Date.now().toString(36)}`,
      viewport: await page.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
        scale: window.devicePixelRatio,
      })),
      elementRefs: refs,
      // While a secret is on screen the driver stops capturing and stops accepting input,
      // rather than observing a password field on the model's behalf.
      containsSensitiveInput,
    };

    check();
    const after = before && await measure();
    check();
    const title = this.#protected ? "" : await page.title();
    check();
    // Only a completed observation can clear the retry block for an unknown outcome.
    this.#unresolved.clear();
    this.#observations.set(observation.observationId, observation);
    if (
      before && after && generation === this.#captureGeneration &&
      (!this.#profile.publicDocument || (this.#publicLoaded && this.#onPublicDocument(page))) &&
      isDeepStrictEqual(before.layout, after.layout)
    ) {
      // Retain only the latest geometry, separate from the mutable observation returned to the caller.
      this.#captureObservation = {
        observation: structuredClone(observation),
        version: this.#targetVersion,
        ...after,
      };
    }
    const current = this.#captureObservation;
    const settled = current?.observation.observationId === observation.observationId &&
      current.layout.stable && !containsSensitiveInput &&
      // A public page's frames are never given a document. One that shows ends the picture above it.
      (this.#profile.publicDocument !== undefined || page.frames().length === 1);
    const captureRegions = settled ? structuredClone(current.layout.regions) : [];
    const captureControls = this.#profile.publicDocument && current && captureRegions.length
      ? elements.flatMap(({ ref, tag, role }) => {
          const bounds = current.elements.get(ref);
          return bounds && (tag === "a" || tag === "button" || role === "button" || role === "link") &&
            bounds.width > 0 && bounds.height > 0 ? [{ ...bounds }] : [];
        })
      : undefined;
    const firstScreen = settled ? current.layout.firstScreen : undefined;
    return {
      observation, elements, url: page.url(), title, captureRegions, ...(captureControls && { captureControls }),
      ...(firstScreen && { firstScreen: { ...firstScreen } }),
    };
  }

  /**
   * Capture the frame as bytes.
   *
   * Deliberately separate from `observe`, and for the reason that function's own comment gives: raw frames never
   * enter the event log, so an observation carries a reference and the bytes are fetched only when somebody is
   * actually looking at a screen. A person can preview the page before taking control. Once they do, no preview
   * may expose what they see or enter.
   */
  capturePreview(): Promise<{
    bytes: Uint8Array;
    contentType: "image/png";
    viewport: { width: number; height: number };
  }> {
    if (this.#profile.publicDocument) return Promise.reject(new Error("Public capture requires an artifact grant."));
    return this.#readPage(async (page, check) => {
      const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
      check();
      const bytes = await page.screenshot({ type: "png", signal: this.#commands.signal });
      return { bytes, contentType: "image/png", viewport };
    });
  }

  /**
   * Trusted host only. A capture grant applies to this screenshot action, independently of input approval.
   * Bytes stay in memory for local review. Never put this result on the worker channel or in an event.
   */
  async captureArtifact(
    action: AutomationAction,
    options: { approvalGranted: boolean; captureAllowed: boolean },
  ): Promise<BrowserCaptureResult> {
    if (options.captureAllowed !== true) return refuseCapture("the host has not granted capture", false);
    const parsed = automationActionSchema.safeParse(action);
    if (!parsed.success || parsed.data.operation !== "screenshot") return refuseCapture("invalid screenshot action", false);
    const request = parsed.data;
    const observed = this.#captureObservation;
    const decision = reviewAction(request, {
      observation: observed?.observation,
      currentLeaseEpoch: this.#epoch,
      currentTargetVersion: this.#targetVersion,
      humanTakeover: this.#humanTakeover,
      stopRequested: this.#stopped,
      approvalGranted: options.approvalGranted === true,
    });
    if (!decision.allowed) {
      // These two contract messages quote caller-supplied values. Keep them out of screenshot receipts.
      if (decision.code === "TARGET_STALE" || decision.code === "OBSERVATION_EXPIRED") {
        return refuseCapture("this screenshot no longer refers to the current observation; observe again");
      }
      return refuseCapture(decision.message, decision.code !== "STALE_LEASE_EPOCH");
    }
    const page = this.#page;
    const session = this.#session;
    if (
      !observed || !page || !session || this.#closed || !this.#leaseActive ||
      observed.version !== this.#targetVersion || this.#unresolved.has(request.actionId)
    ) {
      return refuseCapture("a current observation and active lease are required for capture");
    }
    const url = page.url();
    if (!/^https?:\/\//.test(url) || !this.#pageAllowed(url)) return refuseCapture("no declared origin is available for capture");
    const stillCurrent = () =>
      this.#captureObservation === observed && this.#targetVersion === observed.version &&
      !this.#closed && !page.isClosed() && page.url() === url && this.#pageAllowed(url) && options.captureAllowed === true;
    try {
      const result = await capturePng({
        page, session, observed, args: request.arguments, origin: new URL(url).origin, stillCurrent,
        staticDocument: this.#profile.publicDocument !== undefined || this.#protected,
        publicLayout: this.#publicLayout,
        protectedViewport: this.#protected,
      });
      return stillCurrent() ? result : refuseCapture("capture was interrupted; observe again");
    } catch {
      // Playwright errors can include the page URL, selectors, or text.
      return { ok: false, status: "failed", message: "the browser could not verify the screenshot", requiresReobservation: true };
    }
  }

  async act(action: AutomationAction, options: { approvalGranted: boolean; captureAllowed?: boolean }): Promise<ActResult> {
    if (this.#profile.publicDocument && action.operation !== "screenshot" &&
      (action.operation !== "navigate" || action.arguments.url !== this.#profile.publicDocument)) {
      return { status: "refused", verification: "not-applicable", message: "Public capture is read-only.", requiresReobservation: false };
    }
    if (action.operation === "screenshot") {
      const result = await this.captureArtifact(action, {
        approvalGranted: options.approvalGranted,
        captureAllowed: options.captureAllowed === true,
      });
      if (!result.ok) {
        return {
          status: result.status,
          verification: "not-observed",
          message: result.message,
          requiresReobservation: result.requiresReobservation,
        };
      }
      return {
        status: "applied",
        verification: "observed-applied",
        message: "screenshot captured for the observation",
        requiresReobservation: false,
      };
    }
    // Navigation has no observation. It must still belong to the same lease, even after a quick handoff.
    const epoch = action.leaseEpoch;
    const paused = this.#controlRefusal(epoch);
    if (paused) return paused;
    const { signal } = this.#commands;

    if (this.#unresolved.has(action.actionId)) {
      return {
        status: "refused",
        verification: "not-observed",
        message: `${action.actionId} timed out earlier and may already have taken effect; observe the page to find out before sending it again`,
        requiresReobservation: true,
      };
    }

    if (action.operation === "navigate") {
      if (action.expectedTargetVersion !== this.#targetVersion) {
        return {
          status: "refused",
          verification: "not-applicable",
          message: `the plan expects target version ${action.expectedTargetVersion} but the target is at ${this.#targetVersion}; re-observe`,
          requiresReobservation: true,
        };
      }
      // The origin is checked before the browser is started. Validation that can be done without
      // launching anything belongs first: doing it after left a refused navigation waiting on a
      // cold Chromium start, which is slow enough under load to look like a hang.
      const url = String(action.arguments.url ?? "");
      try {
        this.#assertOriginAllowed(url);
      } catch (cause) {
        return {
          status: "refused",
          verification: "not-applicable",
          message: cause instanceof Error ? cause.message : String(cause),
          requiresReobservation: false,
        };
      }

      let dispatched = false;
      try {
        const page = await this.#ensurePage();
        this.#assertControl(epoch);
        dispatched = true;
        if (this.#profile.publicDocument) {
          this.#publicLoaded = false;
          this.#invalidateCapture();
        }
        const response = await this.#navigate(page, url, signal);
        this.#assertControl(epoch);
        if (this.#profile.publicDocument) {
          if (response?.status() !== 200 || page.url() !== url ||
            !/^text\/html(?:;|$)/i.test(response.headers()["content-type"] ?? "")) {
            throw new Error("The requested public page was unavailable.");
          }
          if (this.#scripts && this.#session) {
            this.#publicState = await this.#scripts.settle(this.#session, signal);
            this.#assertControl(epoch);
            if (!this.#publicState || !this.#onPublicDocument(page)) {
              return {
                status: "failed", verification: "observed-absent", requiresReobservation: true,
                message: "The page did not come to rest within its limits.",
              };
            }
          }
          this.#publicLoaded = true;
        }
        // Navigation replaces every reference stamped on the previous document.
        this.#bumpTargetVersion();
        // Where the page ended, not where it was sent: a redirect or a script may have moved it on.
        const left = await this.#leaveIfOutside(page);
        this.#assertControl(epoch);
        if (left !== undefined) {
          return {
            status: "refused",
            verification: "not-applicable",
            message: `${url} ended on ${left.slice(0, 200)}, outside this profile's declared origins; the page was taken back to a blank page`,
            requiresReobservation: true,
          };
        }
        return {
          status: "applied",
          verification: "not-applicable",
          message: `navigated to ${url}`,
          requiresReobservation: true,
        };
      } catch (cause) {
        if (dispatched && signal.aborted) return this.#interruptedAction(action.actionId);
        return this.#controlRefusal(epoch) ?? {
          status: "refused",
          verification: "not-applicable",
          message: cause instanceof Error ? cause.message : String(cause),
          requiresReobservation: false,
        };
      }
    }

    const observation = this.#observations.get(action.observationId);
    if (!observation) {
      return {
        status: "refused",
        verification: "not-observed",
        message: `observation ${action.observationId} is no longer retained; observe again before acting`,
        requiresReobservation: true,
      };
    }

    const decision = reviewAction(action, {
      observation,
      currentLeaseEpoch: this.#epoch,
      currentTargetVersion: this.#targetVersion,
      humanTakeover: this.#humanTakeover,
      stopRequested: this.#stopped,
      approvalGranted: options.approvalGranted,
    });

    if (!decision.allowed) {
      return {
        status: "refused",
        verification: "not-applicable",
        message: decision.message,
        requiresReobservation: decision.code !== "STALE_LEASE_EPOCH",
      };
    }

    if (!SUPPORTED_OPERATIONS.includes(action.operation)) {
      return {
        status: "refused",
        verification: "not-applicable",
        message: `operation ${action.operation} is not implemented by this driver`,
        requiresReobservation: false,
      };
    }

    let filling = false;
    try {
      const page = await this.#ensurePage();
      this.#assertControl(epoch);
      switch (action.operation) {
        case "read-dom": {
          const left = await this.#leaveIfOutside(page);
          this.#assertControl(epoch);
          if (left !== undefined) {
            return {
              status: "refused",
              verification: "not-applicable",
              message: `the page had moved to ${left.slice(0, 200)}, outside this profile's declared origins, and was taken back to a blank page; nothing was read`,
              requiresReobservation: true,
            };
          }
          const text = (await page.textContent("body", { signal })) ?? "";
          return this.#controlRefusal(epoch) ?? {
            status: "applied",
            verification: "observed-applied",
            message: text.slice(0, 2000),
            requiresReobservation: false,
          };
        }
        case "click":
        case "fill": {
          const locatorHint: { elementRef?: string; text?: string } = {};
          if (action.arguments.elementRef !== undefined) locatorHint.elementRef = String(action.arguments.elementRef);
          if (action.arguments.text !== undefined) locatorHint.text = String(action.arguments.text);
          const resolution = resolveLocator(observation, locatorHint);
          if (resolution.status === "needs-reobservation") {
            return {
              status: "refused",
              verification: "not-observed",
              message: resolution.reason,
              requiresReobservation: true,
            };
          }
          const locator = page.locator(`[${REF_ATTRIBUTE}="${resolution.elementRef}"]`);
          // The count check is the staleness guard: a ref that is no longer in the document
          // means the element was replaced and the plan must be re-derived.
          const count = await locator.count();
          this.#assertControl(epoch);
          if (count === 0) {
            return {
              status: "refused",
              verification: "not-observed",
              message: `element ${resolution.elementRef} is no longer in the document; observe again`,
              requiresReobservation: true,
            };
          }
          if (action.operation === "click") {
            return await this.#click(page, locator, action, resolution.elementRef, epoch);
          }
          filling = true;
          await locator.first().fill(String(action.arguments.value ?? ""), { timeout: 5000, signal });
          this.#assertControl(epoch);
          // Reading the page back is what turns "the click landed" into an outcome claim.
          const stillThere = (await locator.count()) > 0;
          this.#assertControl(epoch);
          return {
            status: "applied",
            verification: stillThere ? "observed-applied" : "not-observed",
            message: `${action.operation} on ${resolution.elementRef} completed`,
            requiresReobservation: false,
          };
        }
        default:
          return {
            status: "refused",
            verification: "not-applicable",
            message: `operation ${action.operation} has no implementation yet`,
            requiresReobservation: false,
          };
      }
    } catch (cause) {
      const interrupted = this.#controlRefusal(epoch);
      if (interrupted) return filling ? this.#interruptedAction(action.actionId) : interrupted;
      const message = cause instanceof Error ? cause.message : String(cause);
      // A timeout is an unknown outcome, never a failed one: the action may have landed.
      const timedOut = /timeout/i.test(message);
      if (timedOut) this.#unresolved.add(action.actionId);
      return {
        status: timedOut ? "unknown" : "failed",
        verification: "not-observed",
        message: timedOut
          ? `${action.operation} timed out; the outcome is unknown and must be observed before retrying`
          : message,
        requiresReobservation: true,
      };
    }
  }

  /**
   * Click, and hear what the click sent.
   *
   * The outcome is the answer to the requests the click started, not the click's own return (see
   * `watchClickRequests`): no answer by the deadline, or a request that broke after it left, is `unknown`, and the
   * action joins the ones that may not be sent again until the page is observed. A server that answered with a client
   * error refused it; one that answered with a server error or a 408 may have done part of it, so that is unknown as
   * well. A click that broke after it sent something is unknown whatever the error said; one that broke before sending
   * anything is thrown to the caller's handler, which calls a timeout unknown and anything else failed.
   */
  async #click(
    page: Page,
    locator: Locator,
    action: AutomationAction,
    elementRef: string,
    epoch: number,
  ): Promise<ActResult> {
    /*
     * Where the click would take the page, when the markup says: a link's address, or the address a submit control
     * sends its form to. Held to the declared origins before anything is pressed, so a link or a form on an allowed
     * page cannot become the model naming a destination by other means. A script can still send anywhere, which is
     * why the page is also checked after the click.
     */
    const destination = await locator
      .first()
      .evaluate((node: Element): string | null => {
        const anchor = node.closest("a[href]");
        if (anchor instanceof HTMLAnchorElement) return anchor.href;
        if (!(node instanceof HTMLButtonElement || node instanceof HTMLInputElement) || node.form === null) return null;
        const type = (node.getAttribute("type") ?? "").toLowerCase();
        const submits =
          node instanceof HTMLInputElement ? type === "submit" || type === "image" : type === "submit" || type === "";
        if (!submits) return null;
        const override = node.getAttribute("formaction");
        return override !== null && override !== "" ? new URL(override, document.baseURI).href : node.form.action;
      })
      .catch(() => null);
    this.#assertControl(epoch);
    if (destination !== null && !destination.startsWith("javascript:") && !this.#pageAllowed(destination)) {
      return {
        status: "refused",
        verification: "not-applicable",
        message: `click on ${elementRef} would go to ${destination.slice(0, 200)}, which is outside this profile's declared origins; nothing was pressed`,
        requiresReobservation: false,
      };
    }

    const current = () => !this.#controlRefusal(epoch);
    const watch = watchClickRequests(page, (request) => this.#blocks(request), current);
    try {
      await locator.first().click({ timeout: 5000, signal: this.#commands.signal });
    } catch (cause) {
      watch.stop();
      if (!current()) return this.#interruptedAction(action.actionId, watch.sent() > 0);
      // Broken after it sent something: whatever the error says, the submission left, and nothing says it was not kept.
      if (watch.sent() > 0) {
        this.#unresolved.add(action.actionId);
        const reason = cause instanceof Error ? cause.message : String(cause);
        return {
          status: "unknown",
          verification: "not-observed",
          message: `click on ${elementRef} sent a request and then broke (${reason.split("\n")[0]?.slice(0, 200) ?? ""}); the outcome is unknown and must be observed before retrying`,
          requiresReobservation: true,
          sentEffect: true,
        };
      }
      throw cause;
    }
    const answer = await watch.settle(this.#answerTimeoutMs);
    const sentEffect = watch.sent() > 0;
    if (!current()) return this.#interruptedAction(action.actionId, sentEffect);
    const left = this.#pageAllowed(page.url()) ? undefined : page.url();
    if (left !== undefined) {
      // The page got somewhere undeclared some way the browser did not stop. It is taken back, so nothing further is
      // read from or done on a page this profile was never allowed to be on.
      await page.goto("about:blank").catch(() => undefined);
      if (!current()) return this.#interruptedAction(action.actionId, sentEffect);
    }
    // A new document replaced every reference the plan was made against.
    if (watch.navigated() || left !== undefined) this.#bumpTargetVersion();
    const [firstBlocked] = watch.blocked();
    const leftNote =
      (left === undefined
        ? ""
        : `; the page ended on ${left.slice(0, 200)}, outside this profile's declared origins, and was taken back to a blank page`) +
      (firstBlocked === undefined
        ? ""
        : `; it tried to open ${firstBlocked}, outside this profile's declared origins, which was stopped before it left`);
    const unknown = (why: string): ActResult => {
      this.#unresolved.add(action.actionId);
      return {
        status: "unknown",
        verification: "not-observed",
        message: `click on ${elementRef} ${why}; the outcome is unknown and must be observed before retrying${leftNote}`,
        requiresReobservation: true,
        sentEffect,
      };
    };
    switch (answer.kind) {
      case "no-answer":
        return unknown(
          `sent ${String(answer.pending)} request(s) that had no answer after ${String(this.#answerTimeoutMs)} ms`,
        );
      case "failed":
        return unknown(`sent a request that broke after it left (${answer.reason.slice(0, 200)})`);
      case "answered": {
        const worst = Math.max(...answer.statuses);
        // A server error, or a timeout some server on the way answered with, does not say what the site kept.
        if (worst >= 500 || answer.statuses.includes(408)) {
          const status = worst >= 500 ? worst : 408;
          return unknown(`was answered with HTTP ${String(status)}, which does not say what was kept`);
        }
        if (worst >= 400) {
          return {
            status: "failed",
            verification: "observed-absent",
            message: `click on ${elementRef} was refused by the site with HTTP ${String(worst)}${leftNote}`,
            requiresReobservation: true,
            sentEffect,
          };
        }
        return {
          status: "applied",
          verification: "observed-applied",
          message: `click on ${elementRef} completed and the site answered (HTTP ${String(worst)})${leftNote}`,
          requiresReobservation: true,
          sentEffect,
        };
      }
      case "none": {
        const count = left === undefined ? await locator.count().catch(() => undefined) : 0;
        if (count === undefined || !current()) return this.#interruptedAction(action.actionId, sentEffect);
        return {
          status: "applied",
          verification: count > 0 ? "observed-applied" : "not-observed",
          message: `click on ${elementRef} completed; it sent nothing that carries an effect${leftNote}`,
          requiresReobservation: left !== undefined,
          sentEffect: false,
        };
      }
    }
  }

  #bumpTargetVersion(): void {
    this.#targetVersion = `${Number.parseInt(this.#targetVersion, 10) + 1}`;
  }

  /**
   * Find the stamped reference for an element by its accessible name.
   *
   * A convenience for callers that plan in terms of what the user sees. It returns the
   * reference from the given observation, so a name that matches a different element after a
   * re-render simply will not be found and the caller re-observes.
   */
  findRefByName(observation: Observation, name: string): Promise<string> {
    const retained = this.#observations.get(observation.observationId);
    if (!retained) return Promise.reject(new Error("the observation is no longer retained; observe again"));
    return this.#readPage(async (page, check) => {
      const ref = await page.evaluate(
        (input: { attribute: string; wanted: string }) => {
          const nodes = [...document.querySelectorAll(`[${input.attribute}]`)];
          for (const node of nodes) {
            const element = node as HTMLElement;
            const label =
              element.getAttribute("aria-label") ??
              element.getAttribute("name") ??
              (element.textContent ?? "").trim();
            if (label.includes(input.wanted)) return element.getAttribute(input.attribute);
          }
          return null;
        },
        { attribute: REF_ATTRIBUTE, wanted: name },
      );
      check();
      if (ref === null) throw new Error(`no element matching "${name}" is present in this observation`);
      if (!retained.elementRefs.includes(ref)) {
        throw new Error(`"${name}" now resolves to ${ref}, which is not part of observation ${retained.observationId}; observe again`);
      }
      return ref;
    });
  }

  /**
   * Close the browser, and for good: a start still under way is waited for and its browser closed, and nothing is
   * started afterwards. A closed driver is not reopened; a caller that needs a browser again makes a new driver.
   */
  async close(): Promise<void> {
    this.#closed = true;
    this.#pendingDocuments.clear();
    this.#commands.abort();
    this.#invalidateCapture();
    await this.#launching?.catch(() => undefined);
    await this.#context?.close();
    this.#context = undefined;
    this.#page = undefined;
    this.#session = undefined;
  }
}

/** Build a driver for a profile, or a refusal explaining why it cannot be used. */
export function createDriver(input: {
  profileName: string;
  nodeId: string;
  allowedOrigins: string[];
  profileDir: string;
  /** Use a fresh disposable profile that can only load this document and its own passive assets. */
  publicDocument?: string;
  /** Let that document run its own code while it opens, within `PUBLIC_SCRIPT_LIMITS`. */
  publicScripts?: boolean;
  downloadRoot?: string;
  reducedMotion?: boolean;
  deviceScaleFactor?: number;
  /** How long a click waits for the answers to what it sent before calling the outcome unknown. */
  answerTimeoutMs?: number;
  /** Chromium `--host-resolver-rules` entries (`MAP host address`) that pin where each named site is found. */
  hostResolverRules?: readonly string[];
}): { ok: true; driver: BrowserDriver } | { ok: false; refused: string } {
  const scale = input.deviceScaleFactor;
  if (input.publicDocument !== undefined) {
    const page = URL.parse(input.publicDocument);
    if (!page || !["http:", "https:"].includes(page.protocol) || page.username || page.password || page.search || page.hash ||
      input.allowedOrigins.length !== 1 || input.allowedOrigins[0] !== page.origin || page.href !== input.publicDocument) {
      return { ok: false, refused: "Choose one exact public document on the approved origin." };
    }
  }
  if (scale !== undefined && (!Number.isFinite(scale) || scale < 1 || scale > 3)) {
    return { ok: false, refused: "the managed device scale must be between 1 and 3" };
  }
  for (const rule of input.hostResolverRules ?? []) {
    // One rule each, never a list smuggled into one: the switch takes a comma-separated list.
    if (!/^MAP [A-Za-z0-9.-]+ (?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:.]+\])$/u.test(rule)) {
      return { ok: false, refused: `${rule.slice(0, 120)} is not a host mapping this driver accepts` };
    }
  }
  const target = managedProfileDescriptor({
    profileName: input.profileName,
    nodeId: input.nodeId,
    allowedOrigins: input.allowedOrigins,
  });
  if ("refused" in target) return { ok: false, refused: target.refused };
  return {
    ok: true,
    driver: new BrowserDriver({
      profile: {
        target,
        allowedOrigins: input.allowedOrigins,
        ...(input.publicDocument === undefined ? {} : { publicDocument: input.publicDocument, publicScripts: input.publicScripts === true }),
        ...(input.reducedMotion === true ? { reducedMotion: true } : {}),
        ...(scale === undefined ? {} : { deviceScaleFactor: scale }),
        ...(input.downloadRoot === undefined ? {} : { downloadRoot: input.downloadRoot }),
      },
      profileDir: input.profileDir,
      ...(input.answerTimeoutMs === undefined ? {} : { answerTimeoutMs: input.answerTimeoutMs }),
      ...(input.hostResolverRules === undefined ? {} : { hostResolverRules: input.hostResolverRules }),
    }),
  };
}
