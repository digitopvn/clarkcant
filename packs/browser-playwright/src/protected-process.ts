import { fork, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { automationTargetIdSchema, digestSchema, instantSchema, observationIdSchema } from "@clarkcant/contracts";
import { MAX_CAPTURE_BYTES, refuseCapture, type BrowserCaptureArtifact, type BrowserCaptureResult } from "./capture.ts";
import { completePng } from "./inspect-captures.ts";

export type DashboardScope = {
  signInUrl: string;
  documentUrl: string;
  accountSelector: string;
  signedOutSelector: string;
};

type Scope = DashboardScope & { nodeId: string; expectedAccount: string };

export interface ProtectedDocumentInput extends Scope {
  signal: AbortSignal;
  captureAllowed: boolean;
  handback: () => Promise<boolean>;
}

// The only records on this single-use channel. No Playwright objects, callbacks, errors or free-form replies.
type Start = { type: "start"; session: string; scope: Scope };
type Allow = { type: "allow"; session: string; permit: string };
type Bounds = BrowserCaptureArtifact["provenance"]["bounds"];
export type ProtectedCaptureResult = BrowserCaptureResult & { withoutSidebar?: Bounds };
type Frame = {
  type: "frame"; session: string; permit: string; png: string; digest: string;
  observationId: string; capturedAt: string; layoutRevision: string;
  withoutSidebar?: { sourceDigest: string; rectangle: Bounds };
};
type Reply = { type: "handback"; session: string } | { type: "refused" } | Frame;
const LIMIT_MS = 5 * 60_000;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const protectedPage = Symbol("protectedPage");
export const refused = () => refuseCapture("The protected view or account could not be verified. No image was returned.");

function scopeOf({ nodeId, signInUrl, documentUrl, accountSelector, expectedAccount, signedOutSelector }: Scope): Scope {
  return { nodeId, signInUrl, documentUrl, accountSelector, expectedAccount, signedOutSelector };
}

function validText(s: string) {
  return typeof s === "string" && s.length <= 2048 && !!s.trim();
}

// The host can check the configured location without collecting the operator's account label.
export function approvedDashboardScope(input: DashboardScope) {
  if (![input.signInUrl, input.documentUrl, input.accountSelector, input.signedOutSelector].every(validText)) return;
  const login = URL.parse(input.signInUrl);
  const view = URL.parse(input.documentUrl);
  return login && view && view.protocol === "http:" && view.hostname === "127.0.0.1" && view.port && view.port !== "0" &&
    view.origin + view.pathname === input.documentUrl && login.origin === view.origin &&
    login.origin + login.pathname + login.search === input.signInUrl && login.pathname !== view.pathname
    ? { login, view } : undefined;
}

export function approved(input: Scope) {
  if (!validText(input.nodeId) || input.nodeId.length > 128 || !validText(input.expectedAccount)) return;
  return approvedDashboardScope(input);
}

// Keep layout hints local to the exact masked image. They are neither part of a public
// capture receipt nor passed to the runtime when the person shares a reviewed revision.
const suggestions = new WeakMap<BrowserCaptureArtifact, NonNullable<Frame["withoutSidebar"]>>();

export function suggestedDashboardCrop(artifact: BrowserCaptureArtifact) {
  const hint = suggestions.get(artifact);
  return hint && hint.sourceDigest === artifact.digest ? { ...hint.rectangle } : undefined;
}

// Reconstruct the fixed viewport provenance on both sides. Only release a frame that matches the
// driver's original receipt exactly, including the target allocated before login and a fresh observation.
export function checkedFrame(value: unknown, start: Start, permit: string, since: number): BrowserCaptureArtifact | undefined {
  if (!value || typeof value !== "object") return;
  const { png, digest, observationId, capturedAt, layoutRevision, withoutSidebar } = value as Frame;
  const frame: Frame = { type: "frame", session: start.session, permit, png, digest, observationId, capturedAt, layoutRevision };
  const width = 1280, height = 720;
  if (withoutSidebar !== undefined) {
    if (!withoutSidebar?.rectangle) return;
    const { x, y, width: w, height: h } = withoutSidebar.rectangle;
    if (![x, y, w, h].every(Number.isSafeInteger) || x < 0 || y < 0 || w < 2 || h < 2 ||
        x + w > width || y + h > height || w >= width) return;
    frame.withoutSidebar = { sourceDigest: digest, rectangle: { x, y, width: w, height: h } };
  }
  if (!isDeepStrictEqual(value, frame) || typeof png !== "string" || png.length > 4 * Math.ceil(MAX_CAPTURE_BYTES / 3) ||
    typeof observationId !== "string" || !observationId.startsWith("obs_") || !UUID.test(observationId.slice(4)) ||
    typeof capturedAt !== "string" || capturedAt.length !== 24 || !instantSchema.safeParse(capturedAt).success ||
    Date.parse(capturedAt) < since || Date.parse(capturedAt) > Date.now() ||
    typeof layoutRevision !== "string" || !/^\d{1,10}\.\d{1,10}\.[a-f0-9]{64}$/.test(layoutRevision)) return;
  const bytes = Buffer.from(png, "base64");
  if (bytes.length > MAX_CAPTURE_BYTES || bytes.toString("base64") !== png || !completePng(bytes, width, height) ||
    "sha256:" + createHash("sha256").update(bytes).digest("hex") !== digest) return;
  const artifact: BrowserCaptureArtifact = {
    bytes, width, height, contentType: "image/png", digest: digestSchema.parse(digest),
    provenance: {
      targetId: automationTargetIdSchema.parse("tgt_protected_" + start.session),
      observationId: observationIdSchema.parse(observationId), capturedAt: instantSchema.parse(capturedAt),
      leaseEpoch: 3, targetVersion: "2", origin: new URL(start.scope.documentUrl).origin, source: "viewport",
      space: "viewport-css", bounds: { x: 0, y: 0, width, height }, viewport: { width, height, scale: 1 },
      scroll: { x: 0, y: 0 }, zoom: 1, layoutRevision,
    },
  };
  if (frame.withoutSidebar) suggestions.set(artifact, frame.withoutSidebar);
  return artifact;
}

export function protectedWorkerEnvironment(): NodeJS.ProcessEnv {
  // Node can forward coverage even with a custom environment unless explicitly disabled.
  const env: NodeJS.ProcessEnv = { NODE_V8_COVERAGE: "" };
  for (const key of [
    "SystemRoot", "windir", "TEMP", "TMP", "TMPDIR", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "HOME",
    "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "PLAYWRIGHT_BROWSERS_PATH",
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

export function launchProtectedWorker(entry: URL): ChildProcess {
  return fork(entry, [], {
    env: protectedWorkerEnvironment(), execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "json",
  });
}

/** The public driver supplies a fixed entry. Integration tests can launch their own local operator process. */
export function captureInProcess(input: ProtectedDocumentInput, entry: URL): Promise<BrowserCaptureResult> {
  let child: ChildProcess;
  let start: Start;
  let signal: AbortSignal;
  try {
    start = { type: "start", session: randomUUID(), scope: scopeOf(input) };
    signal = AbortSignal.any([input.signal, AbortSignal.timeout(LIMIT_MS)]);
    if (input.captureAllowed !== true || signal.aborted || typeof input.handback !== "function" ||
      !approved(start.scope)) return Promise.resolve(refused());
    child = launchProtectedWorker(entry);
  } catch {
    return Promise.resolve(refused());
  }

  return new Promise((resolve) => {
    let state: "starting" | "waiting" | "allowed" | "received" | "canceled" = "starting";
    let permit = "";
    let since = 0;
    let artifact: BrowserCaptureArtifact | undefined;
    let kill: NodeJS.Timeout | undefined;
    const cancel = () => {
      if (state === "canceled") return;
      state = "canceled";
      artifact = undefined;
      // Disconnect aborts the driver's Playwright waits. Bound cleanup if the process itself is stuck.
      if (child.connected) child.disconnect();
      kill = setTimeout(() => child.kill("SIGKILL"), 5_000);
    };
    const send = (message: Start | Allow) => {
      if (!child.connected || signal.aborted || input.captureAllowed !== true) return cancel();
      child.send(message, (error) => { if (error) cancel(); });
    };
    const authorize = async () => {
      state = "waiting";
      if (await input.handback() !== true || state !== "waiting") return cancel();
      permit = randomUUID();
      since = Date.now();
      state = "allowed";
      send({ type: "allow", session: start.session, permit });
    };
    child.on("message", (message, handle) => {
      if (handle || signal.aborted) return cancel();
      if (state === "starting" && isDeepStrictEqual(message, { type: "handback", session: start.session })) {
        void authorize().catch(cancel);
        return;
      }
      if (state !== "allowed") return cancel();
      artifact = checkedFrame(message, start, permit, since);
      if (!artifact) return cancel();
      state = "received";
    });
    child.once("error", cancel);
    child.once("disconnect", () => { if (state !== "received") cancel(); });
    const finish = (code: number | null) => {
      clearTimeout(kill);
      signal.removeEventListener("abort", cancel);
      resolve(code === 0 && state === "received" && artifact && !signal.aborted && input.captureAllowed === true
        ? { ok: true, artifact } : refused());
    };
    // A parent-initiated IPC disconnect can omit the child's close event on Windows. Only
    // canceled sessions may finish on exit alone. Success waits for every queued message.
    child.once("exit", (code) => { if (state === "canceled") finish(code); });
    child.once("close", finish);
    signal.addEventListener("abort", cancel, { once: true });
    send(start);
  });
}

/** Lives only in the browser process. A disconnect or invalid transition destroys this session. */
export function serveProtectedSession(
  capture: (input: ProtectedDocumentInput & { sessionId: string }) => Promise<ProtectedCaptureResult>,
): void {
  if (!process.connected) return;
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(LIMIT_MS)]);
  let started: Start | undefined;
  let release: ((approved: boolean) => void) | undefined;
  let permit: string | undefined;
  const cancel = () => stop.abort();
  const disconnect = () => { if (process.connected) process.disconnect(); };
  signal.addEventListener("abort", disconnect, { once: true });
  process.once("disconnect", cancel);
  const reply = (message: Reply) => {
    if (!process.connected || signal.aborted) return;
    process.send?.(message, (error: Error | null) => {
      if (error) cancel();
      else if (message.type !== "handback") disconnect();
    });
  };
  async function run(start: Start) {
    const since = Date.now();
    const result = await capture({
      ...start.scope, sessionId: start.session, signal, captureAllowed: true,
      handback: () => new Promise((resolve) => {
        if (release || permit || signal.aborted) return cancel();
        release = resolve;
        reply({ type: "handback", session: start.session });
      }),
    });
    if (result.ok && permit && result.artifact.bytes.length <= MAX_CAPTURE_BYTES && !signal.aborted) {
      const { bytes, digest, provenance: { observationId, capturedAt, layoutRevision } } = result.artifact;
      const frame: Frame = {
        type: "frame", session: start.session, permit, png: Buffer.from(bytes).toString("base64"),
        digest, observationId, capturedAt, layoutRevision,
        ...(result.withoutSidebar && { withoutSidebar: { sourceDigest: digest, rectangle: result.withoutSidebar } }),
      };
      if (isDeepStrictEqual(checkedFrame(frame, start, permit, since), result.artifact)) return reply(frame);
    }
    reply({ type: "refused" });
  }
  process.on("message", (message, handle) => {
    if (handle || signal.aborted || !message || typeof message !== "object") return cancel();
    if (!started) {
      const { session, scope } = message as Start;
      if (!scope || typeof session !== "string" || !UUID.test(session) || !approved(scope) ||
        !isDeepStrictEqual(message, { type: "start", session, scope: scopeOf(scope) })) return cancel();
      started = { type: "start", session, scope };
      void run(started).catch(() => reply({ type: "refused" }));
    } else {
      const token = (message as Allow).permit;
      if (!release || typeof token !== "string" || !UUID.test(token) ||
        !isDeepStrictEqual(message, { type: "allow", session: started.session, permit: token })) return cancel();
      permit = token;
      release(true);
      release = undefined;
    }
  });
}
