import type { CDPSession } from "playwright";

import { readLayout } from "./capture.ts";

/**
 * A public page that draws itself with its own code, opened for one picture.
 *
 * The code runs in a browser nobody is signed in to. It may read from its own address and nothing else: whatever it
 * tries beyond that is refused by the page's own policy (`PAGE_POLICY`) or at the request gate, and counted here so the
 * person can be told that something may be missing. What the browser reads ahead for the page (link prefetch,
 * speculation rules) is outside the gate and its counts; the resolver rules still keep it to the page's own site.
 * It gets a bounded number of requests, bytes and seconds. Once the
 * page has come to rest its code is switched off, so the picture is taken of a page that can no longer change.
 */
export const PUBLIC_SCRIPT_LIMITS = { requests: 200, bytes: 32 * 1024 * 1024, settleMs: 12_000 } as const;

/** How long the page must look the same with nothing on its way. */
const CALM_MS = 600;
/** A page that never stops moving is stopped after this long, once everything it asked for has arrived. */
const MOVING_MS = 4_000;
/** A request without an answer for this long is a listener the page keeps open, not content on its way. */
const OPEN_REQUEST_MS = 4_000;
const POLL_MS = 150;

/** What a settled page is still known to lack. */
export interface PublicPageState {
  /** Something the page asked for was refused: another address, a live connection, or anything but a plain read. */
  partial: boolean;
  /** The page never stopped moving, so the picture shows one moment of it. */
  moving: boolean;
}

/**
 * The policy added to the page's own answer. Naming the exact origin, rather than 'self', keeps a socket to the same
 * host out. The sandbox takes away forms, windows, dialogs, downloads and leaving the page.
 */
function pagePolicy(origin: string): string {
  return `sandbox allow-scripts allow-same-origin; connect-src ${origin}; worker-src 'none'; frame-src 'none'; ` +
    "object-src 'none'; media-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'self'; webrtc 'block'";
}

/** Runs before the page's own code in every frame. A peer connection obeys neither the policy nor the request gate. */
export function withoutPeerConnections(): void {
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "WebTransport", "WebSocketStream"]) {
    Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
  }
}

// Runs in the capture's isolated world. Motion without an end is put back to where the element stands without it.
const STOP_ENDLESS = String.raw`(() => {
  for (const animation of document.getAnimations()) {
    if (animation.effect?.getComputedTiming().endTime === Infinity) animation.cancel();
  }
})()`;
const FINISH_MOTION = String.raw`(() => {
  for (const animation of document.getAnimations()) {
    try { animation.finish(); } catch { animation.cancel(); }
  }
})()`;

async function inCaptureWorld(session: CDPSession, expression: string): Promise<void> {
  const { frameTree } = await session.send("Page.getFrameTree");
  const { executionContextId } = await session.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "clarkcant-capture" });
  await session.send("Runtime.evaluate", { contextId: executionContextId, expression, returnByValue: true, timeout: 1000 });
}

/** Decorative motion that never ends would keep a page from ever holding still. */
export const stopEndlessMotion = (session: CDPSession): Promise<void> => inCaptureWorld(session, STOP_ENDLESS);

export class PublicScripts {
  readonly #open = new Map<string, number>();
  #requests = 0;
  #bytes = 0;
  #partial = false;

  /** Follow what the page's requests bring, so an endless answer is cut off as well as endless asking. */
  async watch(session: CDPSession): Promise<void> {
    session.on("Network.dataReceived", ({ dataLength }) => {
      this.#bytes += dataLength;
      if (this.#exhausted) void session.send("Page.stopLoading").catch(() => undefined);
    });
    session.on("Network.loadingFinished", ({ requestId }) => this.#open.delete(requestId));
    session.on("Network.loadingFailed", ({ requestId }) => this.#open.delete(requestId));
    // What the page's policy refuses never becomes a request.
    session.on("Audits.issueAdded", ({ issue }) => {
      if (issue.code === "ContentSecurityPolicyIssue") this.#partial = true;
    });
    await session.send("Network.enable");
    await session.send("Audits.enable");
    await session.send("Page.setPrerenderingAllowed", { isAllowed: false });
  }

  get #exhausted(): boolean {
    return this.#requests > PUBLIC_SCRIPT_LIMITS.requests || this.#bytes > PUBLIC_SCRIPT_LIMITS.bytes;
  }

  /** Whether one more request may leave. */
  admit(networkId: string | undefined): boolean {
    this.#requests++;
    if (this.#exhausted) return false;
    if (networkId) this.#open.set(networkId, Date.now());
    return true;
  }

  /**
   * Hand the page its document with `pagePolicy` added. The browser takes a policy only from an answer the gate gives
   * itself, so the document is read here first, up to the same limit as everything else.
   */
  async answerDocument(
    session: CDPSession, requestId: string, headers: readonly { name: string; value: string }[], origin: string,
  ): Promise<void> {
    const { stream } = await session.send("Fetch.takeResponseBodyAsStream", { requestId });
    const parts: Buffer[] = [];
    let size = 0;
    for (let eof = false; !eof;) {
      const part = await session.send("IO.read", { handle: stream, size: 1024 * 1024 });
      const bytes = Buffer.from(part.data, part.base64Encoded ? "base64" : "utf8");
      parts.push(bytes);
      size += bytes.length;
      eof = part.eof;
      if (size > PUBLIC_SCRIPT_LIMITS.bytes) {
        await session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
        return;
      }
    }
    await session.send("IO.close", { handle: stream });
    await session.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200, body: Buffer.concat(parts).toString("base64"),
      responseHeaders: [
        // The bytes are already unpacked, and what a page asks of the browser itself would pass no gate.
        ...headers.filter(({ name }) => !/^(?:content-encoding|content-length|transfer-encoding|speculation-rules|link|refresh|report-to|reporting-endpoints|nel)$/i.test(name)),
        { name: "Content-Security-Policy", value: pagePolicy(origin) },
      ],
    });
  }

  refused(): void {
    this.#partial = true;
  }

  /** Wait until the page holds still, then switch its code off. `undefined`: it did not get there within its limits. */
  async settle(session: CDPSession, signal: AbortSignal): Promise<PublicPageState | undefined> {
    const deadline = Date.now() + PUBLIC_SCRIPT_LIMITS.settleMs;
    // A page whose own code never yields cannot answer either.
    const inTime = <T>(work: Promise<T>): Promise<T | undefined> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now())); });
      return Promise.race([work.catch(() => undefined), late]).finally(() => clearTimeout(timer));
    };
    const freeze = async (moving: boolean): Promise<PublicPageState | undefined> => {
      const stopped = await inTime(session.send("Emulation.setScriptExecutionDisabled", { value: true }).then(() => true));
      if (!stopped) return undefined;
      if (moving) await inTime(inCaptureWorld(session, FINISH_MOTION));
      return { partial: this.#partial || this.#open.size > 0, moving };
    };
    let last = "", still = Date.now(), arrived: number | undefined;
    while (Date.now() < deadline && !signal.aborted && !this.#exhausted) {
      await inTime(stopEndlessMotion(session));
      const now = await inTime(readLayout(session, "scripted"));
      const busy = [...this.#open.values()].some((since) => Date.now() - since < OPEN_REQUEST_MS);
      const { layout } = now ?? {};
      const look = layout ? JSON.stringify([layout.changes, layout.fingerprint, layout.textFingerprint, layout.stable]) : "";
      if (!layout || layout.waiting || busy) {
        arrived = undefined;
        still = Date.now();
      } else {
        arrived ??= Date.now();
        if (look !== last || !layout.stable) still = Date.now();
        else if (Date.now() - still >= CALM_MS) return freeze(false);
        // Nothing is on its way any more and a headline is there: what still moves will keep moving.
        if (Date.now() - arrived >= MOVING_MS && layout.firstScreen?.screen) return freeze(true);
      }
      last = look;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    return undefined;
  }
}
