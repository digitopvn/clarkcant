import { appearanceSnapshotSchema, type AppearanceSnapshot, type SemanticProposal, type WidgetPerformRequest } from "@clarkcant/contracts";
import {
  ACTIONS_APPROVAL_EXTENSION,
  ACTIONS_PERFORM_EXTENSION,
  ARTIFACTS_EXTENSION,
  JOBS_EXTENSION,
  JOBS_LIST_EXTENSION,
  JOB_LIST_LIMIT,
  TOKENS_EXTENSION,
  APPEARANCE_EXTENSION,
  FAILURE_REPORT_EXTENSION,
  PIN_REQUEST_EXTENSION,
  SUSPEND_EXTENSION,
  localeTagSchema,
  BRIDGE_PROTOCOL,
  BRIDGE_VERSION,
  acceptBridgeMessage,
  type ArtifactRef as WireArtifactRef,
  type ArtifactRequest,
  type BrowserToken,
  type JobRequest,
  type TokenRequest,
  type JobSnapshot,
  type HostToWidgetMessage,
  type WidgetToHostMessage,
} from "@clarkcant/widget-sdk";

import { frameMessageSize } from "./frame-message-size.ts";

/**
 * The host end of one widget frame.
 *
 * A frame is not trusted to say who it is: for an opaque-origin iframe every `origin` is `"null"`, so the
 * per-frame nonce plus the exact source window are the two things that establish which widget is speaking. Both
 * checks live in `acceptBridgeMessage`; what this file adds is what happens *after* a message is believed, and the
 * decisions there are the ones that keep an isolated widget isolated:
 *
 * - **The host executes nothing the widget asks for by name.** An action invocation is checked against a binding
 *   the host already knows about, and a capability request is refused unless the host brokered that exact
 *   capability for this frame. There is no path from a message to a generic call.
 * - **Opening a link is a request.** `openExternal` reaches the host's own chrome, which decides. The frame has no
 *   `window.open`, and a session that called one on the widget's behalf would be the host doing what it was only
 *   asked to consider.
 * - **A stale write is refused, not merged.** An optimistic-concurrency check that quietly accepted an old write
 *   would let two frames' edits interleave in whatever order they arrived.
 * - **A double click produces one effect.** An invocation id already seen returns the first outcome rather than
 *   running the action again.
 *
 * Nothing here holds a port or a window: the caller posts, which keeps this testable as a sequence of messages.
 */

export type FrameRefusal =
  | "SOURCE_MISMATCH"
  | "SCHEMA_INVALID"
  | "JSON_INVALID"
  | "NONCE_MISMATCH"
  | "TOO_LARGE"
  | "MESSAGE_RATE_LIMITED"
  | "NOT_INITIALISED"
  | "STALE_REVISION"
  | "CAPABILITY_NOT_BROKERED"
  | "ACTION_UNKNOWN"
  | "EXTENSION_NOT_OFFERED"
  | "ARTIFACT_BUSY"
  | "ARTIFACT_RATE_LIMITED"
  | "JOB_BUSY"
  | "JOB_RATE_LIMITED"
  | "TOKEN_BUSY"
  | "TOKEN_RATE_LIMITED"
  | "TOKEN_NOT_ALLOWED"
  | "PERFORM_UNKNOWN"
  | "DISPOSED";

/**
 * What the frame answered one perform with (`actions.perform@1`).
 *
 * `done` and a `refused` `by: "widget"` are the frame's own answers. `no-answer` is the host giving up waiting, the frame
 * going away mid-perform, or the widget failing while it performed: the frame was asked and may have done it, so it is
 * never reported as refused. A perform that was never sent — the frame not mounted, not ready, without the extension,
 * or asked for an action it does not offer — is `refused` `by: "host"` with the host's code, and nothing is queued for
 * later.
 */
export type FramePerformOutcome =
  | { status: "done"; output?: string | undefined }
  | { status: "refused"; by: "host" | "widget"; code: string; message: string }
  | { status: "no-answer"; message: string };

export interface FramePerformRequest {
  approvalTarget?: WidgetPerformRequest["approvalTarget"];
  performId: string;
  action: string;
  input: Record<string, unknown>;
}

/** How long a frame has to answer one perform before the host stops waiting. Below the node's own wait. */
export const FRAME_PERFORM_TIMEOUT_MS = 6_000;
/** Performs one frame may be asked at once. The desktop host holds a detached window to the same number. */
export const FRAME_PERFORMS_IN_FLIGHT = 4;

/** The largest message a frame may post, unless its host asks for a smaller ceiling (`maxMessageBytes`). */
export const FRAME_MESSAGE_MAX_BYTES = 64 * 1024;

/**
 * The frame session's own default buckets for the brokered capabilities: how many file, job and token requests a frame
 * may make in a burst, how fast that refills, and how many token requests may wait at once. A desktop host that relays
 * them for a detached window holds them to the same numbers (`DETACHED_RELAY_LIMITS`).
 */
export const FRAME_BROKER_LIMITS = {
  artifacts: { burst: 300, refillPerSecond: 10 },
  // Above what the SDK spends following the most jobs it waits on at once (4 polls a second), so a cancel still fits.
  jobs: { burst: 60, refillPerSecond: 5 },
  tokens: { burst: 10, refillPerSecond: 0.2, inFlight: 2 },
} as const;

/**
 * How often a frame may post everything else (state writes, presses, publishes, events, host requests): a burst, then a
 * rate. A rate rather than a count for the frame's whole life, so a widget used all day keeps saving while a runaway one
 * is slowed to the refill. The refill covers somebody typing fast into a widget that sends a write, a publish and a size
 * for each key.
 */
export const FRAME_MESSAGE_LIMITS = { burst: 200, refillPerSecond: 30 } as const;

/**
 * The limits a desktop host applies when a frame runs in a detached window and every request it makes is relayed
 * through the host's own credential.
 *
 * The frame session already bounds what the frame posts; these bound what the detached window may ask the host to
 * send to the node, because that window is a second renderer the host cannot tell from an honest one. Each relay has a
 * bucket of `burst` requests refilled at `refillPerSecond`, and every relay together has at most `inFlight` calls
 * waiting; a call over either is refused, never queued. Each relay also gives up on a node that does not answer
 * within `timeoutMs` (`NODE_TIMEOUT`), so a silent node cannot hold the in-flight slots. The Electron host cannot load
 * TypeScript, so it keeps its own copy, and a test holds the two equal.
 */
export const DETACHED_RELAY_LIMITS = {
  inFlight: 8,
  "frame.read": { burst: 10, refillPerSecond: 1, timeoutMs: 30_000 },
  "state.save": { maxBytes: 256 * 1024, burst: 20, refillPerSecond: 5, timeoutMs: 30_000 },
  "semantic.publish": { maxBytes: 16 * 1024, burst: 10, refillPerSecond: 4, timeoutMs: 10_000 },
  // A press is a frame message the session has already bounded, so it is held to the same ceiling. It waits longer than
  // the longest deadline the node sets on a service call or a workflow (a workflow's 300 s), so such a press the node
  // is still running is not given up on. An agent button's model turn has no such deadline and can outlast it.
  intent: { maxBytes: FRAME_MESSAGE_MAX_BYTES, burst: 10, refillPerSecond: 2, inFlight: 4, timeoutMs: 330_000 },
  "dev.session": { burst: 5, refillPerSecond: 1, timeoutMs: 30_000 },
  // The frame session's own buckets (`FRAME_BROKER_LIMITS`), applied again at the host, which cannot tell a frame
  // session from a renderer that skips it. Every file verb spends from `artifacts`; the two that open an OS dialog — a
  // pick and an export — also spend from `artifacts.dialog`, so a window can hold one dialog open at a time. The dialog
  // bucket bounds how often, not how long: a pick's node calls take the `artifacts` time limit.
  artifacts: { ...FRAME_BROKER_LIMITS.artifacts, timeoutMs: 30_000 },
  "artifacts.dialog": { burst: 5, refillPerSecond: 0.1, inFlight: 1 },
  jobs: { ...FRAME_BROKER_LIMITS.jobs, timeoutMs: 30_000 },
  tokens: { ...FRAME_BROKER_LIMITS.tokens, timeoutMs: 30_000 },
} as const;

/**
 * What the host answered one artifact request with.
 *
 * `cancelled` is the person saying no in host chrome; `refused` carries the node's code and sentence.
 */
export type FrameArtifactOutcome =
  | { status: "ok"; ref?: WireArtifactRef | undefined; chunkBase64?: string | undefined; eof?: boolean | undefined }
  | { status: "refused"; code: string; message: string }
  | { status: "cancelled"; message?: string | undefined };

/** The host's side of `artifacts@1`: one call per request, each re-checked by the node against this frame's grant. */
export type FrameArtifactBroker = (request: ArtifactRequest) => Promise<FrameArtifactOutcome>;

export type FrameJobOutcome =
  | { status: "ok"; job: JobSnapshot }
  /** The answer to `list`: this frame's jobs, newest first. */
  | { status: "ok"; jobs: JobSnapshot[] }
  | { status: "refused"; code: string; message: string };
export type FrameJobBroker = (request: JobRequest) => Promise<FrameJobOutcome>;

export type FrameTokenOutcome =
  | { status: "ok"; token: BrowserToken }
  | { status: "refused"; code: string; message: string };
/**
 * The host's side of `tokens@1`. `request` asks the node for one token under this frame's session; `release` is called
 * once, when the session is disposed, so the node revokes what this frame was given.
 */
export interface FrameTokenBroker {
  request(request: TokenRequest): Promise<FrameTokenOutcome>;
  release(): void;
}

export type FrameAcceptance =
  | { ok: true; kind: WidgetToHostMessage["kind"]; detail?: string }
  | {
      ok: false;
      code: FrameRefusal;
      message: string;
      /**
       * The widget was sent an answer for this refusal — an artifact request turned away with `artifact-result` — so it
       * is the widget's to handle, like a stale write. A host shows only refusals the widget was never told about.
       */
      answered?: true;
    };

/** What the node answered a state write with. */
export type FrameStateOutcome =
  | { ok: true; stateRevision: number; state: Record<string, unknown> }
  | {
      ok: false;
      code: string;
      message: string;
      /** The committed state and its revision, when the node could say — what the widget should plan against next. */
      stateRevision?: number;
      state?: Record<string, unknown>;
    };

export interface FrameActionOutcome {
  status: "accepted" | "refused" | "failed" | "uncertain";
  message: string;
  /** What a service capability answered, when the binding called one and it ran. */
  output?: string | undefined;
}

/** Whether one service-backed binding can run right now, with the registry's reason when it cannot. */
export interface FrameActionAvailability {
  actionBindingId: string;
  available: boolean;
  reason?: string | undefined;
}

export interface FrameSessionInput {
  instanceId: string;
  appearance?: AppearanceSnapshot;
  /** The language the app is shown in, such as `vi`; told to the frame before `init`, so it can speak it from the start. */
  locale?: string;
  /** Issued by the host, never exposed outside this frame. */
  nonce: string;
  props: Record<string, unknown>;
  state?: Record<string, unknown>;
  /**
   * The instance revision this frame is being shown.
   *
   * Sent in the init message so the widget's first action carries the revision it was actually initialized at. A
   * frame that was never told one speaks revision 0 and has its first action refused as stale, which is a handshake
   * that looks fine and a widget that cannot act.
   */
  revision: number;
  /** The state revision the node holds for `state`. A different counter from `revision`; 0 when never written. */
  stateRevision?: number;
  /**
   * Keys the definition declares as view state. They stay in the frame's own copy and are never handed to
   * `persistState`'s answer to overwrite, because the node never stored them.
   */
  ephemeralStateKeys?: readonly string[];
  /**
   * Where a state write is made durable.
   *
   * Given, a write is answered only after the node has committed it: the frame is told the new state and revision
   * then, and on a refusal it is told the committed state instead, with the reason — its own change is not thrown
   * away by the host, it is simply not what was saved. Absent (the dev host, the conformance harness), a write is
   * applied to this session's copy, which is all those hosts have.
   */
  persistState?: (input: { expectedRevision: number; patch: Record<string, unknown> }) => Promise<FrameStateOutcome>;
  /**
   * Where what the frame says it shows is sent, for the next model turn and for voice.
   *
   * Absent (the dev host, the conformance harness), a publish is only recorded in the transcript. Called at most as
   * often as the frame publishes; a host that sends it over the network should settle a burst into one request.
   */
  publishSemantic?: (proposal: SemanticProposal) => void;
  /** Capabilities the host is willing to broker for this frame, and no others. */
  brokeredCapabilities: readonly string[];
  /** Origins this frame may reach, enforced by CSP and stated here for the init message. */
  allowedOrigins: readonly string[];
  /** Bindings the host has already accepted for this instance; an unknown id is refused. */
  knownActionBindings: readonly string[];
  invokeAction: (input: {
    actionBindingId: string;
    input: Record<string, unknown>;
    expectedRevision: number;
    invocationId: string;
  }) => Promise<FrameActionOutcome>;
  /** The host's own chrome. The frame asks; the host decides and shows its own UI. */
  chrome: {
    focus: () => void;
    resize: (height: number) => void;
    /** Ask the person whether to pin. It never pins by itself. */
    requestPin?: (() => void) | undefined;
    openExternal: (url: string) => void;
    /** Given, the frame is offered `failures@1`; called at most once per load when the frame's own script fails. */
    scriptFailed?: (reason: string) => void;
  };
  post: (message: HostToWidgetMessage) => void;
  /** This host asks the person when the frame asks to be pinned (`chrome.requestPin`). Advertised as `pin.request@1`. */
  pinRequests?: boolean | undefined;
  /** This host suspends the frames it keeps loaded and resumes them (`session.suspend`). Advertised as `suspend@1`. */
  suspends?: boolean | undefined;
  /**
   * The `artifacts@1` extension. Given, it is advertised in `init` and each request is handed here; absent (a host
   * that has no broker, an older dev host), it is not advertised and a request is refused with an answer, so the
   * widget is never left waiting.
   */
  artifacts?: FrameArtifactBroker;
  /** The versioned `jobs@1` bridge. Every request is checked again by the trusted node route. */
  jobs?: FrameJobBroker;
  /**
   * The `tokens@1` extension, given only for a frame whose package declared browser tokens. Every request is checked
   * again by the node against that declaration and the provider's support.
   */
  tokens?: FrameTokenBroker;
  /**
   * The names of the actions this widget's definition offers (`offeredActions`). Non-empty, `actions.perform@1` is
   * advertised in `init` and `perform` may ask for one of these, and no other.
   */
  offeredActions?: readonly string[];
  /** How long `perform` waits for the frame's answer. */
  performTimeoutMs?: number;
  /** Overridable so a test can drive the budget without sending thousands of messages. */
  maxMessageBytes?: number;
  /** The rate of messages that have no rate of their own: a bucket of `messageBurst` refilled at `messageRefillPerSecond`. */
  messageBurst?: number;
  messageRefillPerSecond?: number;
  /**
   * The ceiling for one artifact request, which carries up to one 256 KiB chunk as base64 and is therefore larger
   * than every other message. Applied only to a message that says it is one, and the schema still bounds the chunk.
   */
  maxArtifactMessageBytes?: number;
  /**
   * The rate of artifact requests, counted apart from other messages because a 25 MiB file is a hundred chunks: a bucket
   * of `artifactBurst` requests that refills at `artifactRefillPerSecond`. A rate rather than a lifetime budget, so a
   * widget that autosaves for hours keeps working while one that floods the host is slowed to the refill.
   */
  artifactBurst?: number;
  artifactRefillPerSecond?: number;
  /** Artifact requests a frame may have unanswered at once. */
  maxArtifactInFlight?: number;
  maxJobInFlight?: number;
  /**
   * The rate of job requests, counted apart from other messages for the same reason as artifacts: a widget that watches a
   * job for half an hour reads it many times. A bucket of `jobBurst` requests refilled at `jobRefillPerSecond`.
   */
  jobBurst?: number;
  jobRefillPerSecond?: number;
  /**
   * The rate of token requests: a bucket of `tokenBurst` refilled at `tokenRefillPerSecond`. A frame needs a token when
   * it starts and again as one nears its expiry, so the default is a handful, not a stream.
   */
  tokenBurst?: number;
  tokenRefillPerSecond?: number;
  /** Refusals kept for `refused()`, newest last. Older ones are dropped, so a frame that keeps failing cannot grow it. */
  maxRecordedRefusals?: number;
  /**
   * Entries kept for `transcript()`, newest last. Older ones are dropped: a widget that autosaves for hours sends
   * thousands of file requests, and each is an entry.
   */
  maxTranscriptEntries?: number;
  /** The clock the rate is measured on, in milliseconds. */
  now?: () => number;
}

export interface FrameSession {
  /** The init message, sent once. Returns it rather than posting, so a caller can see what it advertised. */
  init(): Extract<HostToWidgetMessage, { kind: "init" }>;
  accept(event: { data: unknown; sourceMatchesExpectedWindow: boolean }): FrameAcceptance;
  suspend(reason: string): void;
  /**
   * Tell the frame which of its service-backed bindings can run right now.
   *
   * Held until the frame is initialized and sent only when the answer changed, so a host can call this on every read
   * of the node without the widget hearing the same thing twice. An empty list is never sent: a widget with no
   * service-backed binding has nothing to be told.
   */
  announceActions(actions: readonly FrameActionAvailability[]): void;
  /** Restyle the existing frame without changing its instance or semantic revisions. */
  announceAppearance(appearance: AppearanceSnapshot): void;
  /** The app's language changed; a tag that is not one is ignored. */
  announceLocale(locale: string): void;
  /**
   * Ask the frame to perform an action its definition offers, with input the node has already checked, and wait —
   * bounded — for its answer. Refused at once, with nothing sent or queued, when the frame cannot be asked now.
   */
  perform(request: FramePerformRequest): Promise<FramePerformOutcome>;
  dispose(): void;
  status(): "awaiting-init" | "ready" | "suspended" | "disposed";
  /** What the frame said, in order — the latest `maxTranscriptEntries` of it. What a session records is what it is willing to be held to. */
  transcript(): readonly { kind: string; detail: string }[];
  refused(): readonly FrameRefusal[];
}

/** A message the frame waits on an answer to: a state write, or a press. */
type AwaitedMessage = { kind: "write" } | { kind: "press"; actionBindingId: string; invocationId: string };

/**
 * Which answer a turned-away message is owed, read without parsing the rest of it: only under this frame's own nonce,
 * and for a press only with ids in the answer's bounds.
 */
function awaitedMessage(raw: unknown, nonce: string): AwaitedMessage | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const said = raw as { kind?: unknown; nonce?: unknown; actionBindingId?: unknown; invocationId?: unknown };
  if (said.nonce !== nonce) return undefined;
  if (said.kind === "state.update") return { kind: "write" };
  const id = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128;
  if (said.kind !== "action.invoke" || !id(said.actionBindingId) || !id(said.invocationId)) return undefined;
  return { kind: "press", actionBindingId: said.actionBindingId, invocationId: said.invocationId };
}

/**
 * The request id to answer a rate-limited artifact request under, read without parsing the rest of it: only under this
 * frame's own nonce, and in the id's own bounds. Anything else is refused without an answer. (A message from another
 * window never gets this far: it is turned away before anything is counted.)
 */
function answerableRequestId(raw: unknown, nonce: string): string | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { nonce: said, requestId } = raw as { nonce?: unknown; requestId?: unknown };
  if (said !== nonce || typeof requestId !== "string" || requestId.length === 0 || requestId.length > 128) return undefined;
  return requestId;
}

function pickEphemeral(patch: Record<string, unknown>, keys: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(patch).filter(([key]) => keys.has(key)));
}

export function createFrameSession(input: FrameSessionInput): FrameSession {
  const maxMessageBytes = input.maxMessageBytes ?? FRAME_MESSAGE_MAX_BYTES;
  const messageBurst = input.messageBurst ?? FRAME_MESSAGE_LIMITS.burst;
  const messageRefillPerSecond = input.messageRefillPerSecond ?? FRAME_MESSAGE_LIMITS.refillPerSecond;
  const maxArtifactMessageBytes = input.maxArtifactMessageBytes ?? 512 * 1024;
  const artifactBurst = input.artifactBurst ?? FRAME_BROKER_LIMITS.artifacts.burst;
  const artifactRefillPerSecond = input.artifactRefillPerSecond ?? FRAME_BROKER_LIMITS.artifacts.refillPerSecond;
  const maxArtifactInFlight = input.maxArtifactInFlight ?? 4;
  const maxRecordedRefusals = input.maxRecordedRefusals ?? 64;
  const maxTranscriptEntries = input.maxTranscriptEntries ?? 500;
  const clock = input.now ?? ((): number => Date.now());
  const jobBurst = input.jobBurst ?? FRAME_BROKER_LIMITS.jobs.burst;
  const jobRefillPerSecond = input.jobRefillPerSecond ?? FRAME_BROKER_LIMITS.jobs.refillPerSecond;
  /** A request bucket that refills for the time since its last request; `take` spends one, or says it is empty. */
  const bucket = (burst: number, refillPerSecond: number): (() => boolean) => {
    let tokens = burst;
    let refilledAt = clock();
    return () => {
      const at = clock();
      tokens = Math.min(burst, tokens + (Math.max(0, at - refilledAt) / 1000) * refillPerSecond);
      refilledAt = at;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    };
  };
  const takeMessageToken = bucket(messageBurst, messageRefillPerSecond);
  const takeArtifactToken = bucket(artifactBurst, artifactRefillPerSecond);
  const takeJobToken = bucket(jobBurst, jobRefillPerSecond);
  const tokenBurst = input.tokenBurst ?? FRAME_BROKER_LIMITS.tokens.burst;
  const tokenRefillPerSecond = input.tokenRefillPerSecond ?? FRAME_BROKER_LIMITS.tokens.refillPerSecond;
  const takeTokenRequest = bucket(tokenBurst, tokenRefillPerSecond);
  const artifactsInFlight = new Set<string>();
  const jobsInFlight = new Set<string>();
  const tokensInFlight = new Set<string>();
  /**
   * Token values this frame was given. A message that carries one back out verbatim — into state the node stores, a
   * publish the model reads, an action's input a service receives, a file it writes, a link it asks the host to open —
   * is refused. This guards against a widget leaking a token by accident; a widget that transforms the value first
   * (encodes, splits or reverses it) is not caught, so the guarantee is the host's own: it never places a token in
   * props, state, logs or model context. Bounded: a frame given more than this many tokens has its oldest forgotten,
   * and those have long expired.
   */
  const issuedTokens: string[] = [];
  const carriesToken = (value: unknown): boolean => {
    if (issuedTokens.length === 0) return false;
    let text: string;
    try {
      text = JSON.stringify(value) ?? "";
    } catch {
      return false;
    }
    return issuedTokens.some((token) => text.includes(token));
  };
  const TOKEN_LEAK =
    "a browser token stays in its frame; it may not be saved in state, published, sent with an action, written to a file or opened as a link";
  /** A file chunk as text, so a token written into a file is found as it would be read back. */
  const chunkText = (chunkBase64: string): string => {
    try {
      return atob(chunkBase64);
    } catch {
      return "";
    }
  };
  const transcript: { kind: string; detail: string }[] = [];
  /** Record what the frame said, dropping the oldest entries past the bound. */
  const record = (entry: { kind: string; detail: string }): void => {
    transcript.push(entry);
    if (transcript.length > maxTranscriptEntries) transcript.splice(0, transcript.length - maxTranscriptEntries);
  };
  const refusals: FrameRefusal[] = [];
  /**
   * Invocations seen, whether or not they have answered yet.
   *
   * `pending` is the important half: a double click is two messages in quick succession, so keying dedup on the
   * *answer* let both run — the exact case this exists to prevent. The entry is written when the message is
   * accepted, not when the action finishes.
   */
  const invocations = new Map<string, "pending" | FrameActionOutcome>();
  let state = input.state ?? {};
  let stateRevision = input.stateRevision ?? 0;
  let writeInFlight = false;
  const ephemeral = new Set(input.ephemeralStateKeys ?? []);
  /** The frame's view-state keys, which the node's answer has no copy of. */
  const viewState = (): Record<string, unknown> =>
    Object.fromEntries(Object.entries(state).filter(([key]) => ephemeral.has(key)));
  let status: "awaiting-init" | "ready" | "suspended" | "disposed" = "awaiting-init";
  let availability: readonly FrameActionAvailability[] = [];
  let announced = "";
  let appearance = input.appearance === undefined ? undefined : appearanceSnapshotSchema.parse(input.appearance);
  let appearanceRevision = "";
  let locale = localeTagSchema.safeParse(input.locale).data;
  const offeredActions = new Set(input.offeredActions ?? []);
  let selectionRef: string | null = null;
  let selectedIds: string[] = [];
  let semanticSequence = 0;
  const performTimeoutMs = input.performTimeoutMs ?? FRAME_PERFORM_TIMEOUT_MS;
  /** Performs asked and not yet answered, by id. Only one of these may be answered. */
  const performs = new Map<string, { resolve: (outcome: FramePerformOutcome) => void; timer: ReturnType<typeof setTimeout> }>();
  /** Whether the widget has said `ready`: before that, nothing in the frame is listening for a perform. */
  let frameReady = false;
  let supportsApprovalTarget = false;
  const settlePerform = (performId: string, outcome: FramePerformOutcome): void => {
    const waiting = performs.get(performId);
    if (waiting === undefined) return;
    performs.delete(performId);
    clearTimeout(waiting.timer);
    waiting.resolve(outcome);
  };
  const initExtensions = [
    ...(offeredActions.size === 0 ? [] : [ACTIONS_PERFORM_EXTENSION, ACTIONS_APPROVAL_EXTENSION]),
    ...(input.artifacts === undefined ? [] : [ARTIFACTS_EXTENSION]),
    // `jobs.list@1` is answered by the same broker, so it is offered with `jobs@1`; a widget asks `list` only when it sees it.
    ...(input.jobs === undefined ? [] : [JOBS_EXTENSION, JOBS_LIST_EXTENSION]),
    ...(input.tokens === undefined ? [] : [TOKENS_EXTENSION]),
    ...(appearance === undefined ? [] : [APPEARANCE_EXTENSION]),
    ...(input.chrome.scriptFailed === undefined ? [] : [FAILURE_REPORT_EXTENSION]),
    ...(input.pinRequests === true ? [PIN_REQUEST_EXTENSION] : []),
    ...(input.suspends === true ? [SUSPEND_EXTENSION] : []),
  ];
  let scriptFailureReported = false;
  const postActions = (): void => {
    if (availability.length === 0) return;
    const key = JSON.stringify(availability);
    if (key === announced) return;
    announced = key;
    input.post({
      kind: "actions",
      nonce: input.nonce,
      actions: availability.slice(0, 64).map((entry) => ({
        actionBindingId: entry.actionBindingId,
        available: entry.available,
        ...(entry.reason === undefined || entry.reason === "" ? {} : { reason: entry.reason.slice(0, 600) }),
      })),
    });
  };
  /** An action result, carrying the service's answer only when there is one, so an older runtime still parses it. */
  const postResult = (actionBindingId: string, invocationId: string, outcome: FrameActionOutcome): void => {
    input.post({
      kind: "action-result",
      nonce: input.nonce,
      actionBindingId,
      invocationId,
      status: outcome.status,
      // Bounded as the bridge bounds it: a longer or empty message would fail the frame's schema, and the widget would
      // wait for an answer it had already been sent.
      message: (outcome.message === "" ? outcome.status : outcome.message).slice(0, 1000),
      ...(outcome.output === undefined ? {} : { output: outcome.output.slice(0, 16_000) }),
    });
  };

  const refuse = (code: FrameRefusal, message: string): FrameAcceptance => {
    refusals.push(code);
    if (refusals.length > maxRecordedRefusals) refusals.splice(0, refusals.length - maxRecordedRefusals);
    return { ok: false, code, message };
  };
  /** A refusal the widget has already been answered for, so the host leaves it to the widget. */
  const refuseAnswered = (code: FrameRefusal, message: string): FrameAcceptance => {
    refuse(code, message);
    return { ok: false, code, message, answered: true };
  };

  /** A state write that was not applied, answered with the committed state so the widget's write settles. */
  const postRefusedWrite = (code: string, message: string): void => {
    input.post({
      kind: "state",
      nonce: input.nonce,
      state,
      revision: stateRevision,
      refused: { code: code.slice(0, 60), message: message.slice(0, 600) },
    });
  };
  /**
   * Turn a message away before it is dispatched, answering one the widget is waiting on: a write or a press left
   * unanswered never settles, and the widget can neither say it was not saved nor write again.
   */
  const answerTurnedAway = (raw: unknown, code: FrameRefusal, reason: string): boolean => {
    const awaited = awaitedMessage(raw, input.nonce);
    if (awaited === undefined) return false;
    if (awaited.kind === "write") postRefusedWrite(code, reason);
    // A press already running or answered keeps the answer that one gets.
    else if (!invocations.has(awaited.invocationId)) {
      postResult(awaited.actionBindingId, awaited.invocationId, { status: "refused", message: `${code}: ${reason}` });
    }
    return true;
  };

  /** Answer one artifact request, bounded as the bridge bounds it so the frame's schema accepts the answer. */
  const postArtifactResult = (requestId: string, outcome: FrameArtifactOutcome): void => {
    if (status === "disposed") return;
    const base = { kind: "artifact-result" as const, nonce: input.nonce, requestId, status: outcome.status };
    if (outcome.status === "ok") {
      input.post({
        ...base,
        ...(outcome.ref === undefined ? {} : { ref: outcome.ref }),
        ...(outcome.chunkBase64 === undefined ? {} : { chunkBase64: outcome.chunkBase64 }),
        ...(outcome.eof === undefined ? {} : { eof: outcome.eof }),
      });
    } else if (outcome.status === "refused") {
      input.post({
        ...base,
        code: (outcome.code === "" ? "ARTIFACT_REFUSED" : outcome.code).slice(0, 60),
        message: (outcome.message === "" ? "refused" : outcome.message).slice(0, 600),
      });
    } else {
      input.post({ ...base, ...(outcome.message === undefined || outcome.message === "" ? {} : { message: outcome.message.slice(0, 600) }) });
    }
  };

  const postJobResult = (requestId: string, outcome: FrameJobOutcome): void => {
    if (status === "disposed") return;
    if (outcome.status === "ok") {
      input.post(
        "jobs" in outcome
          ? { kind: "job-result", nonce: input.nonce, requestId, status: "ok", jobs: outcome.jobs.slice(0, JOB_LIST_LIMIT) }
          : { kind: "job-result", nonce: input.nonce, requestId, status: "ok", job: outcome.job },
      );
      return;
    }
    input.post({
      kind: "job-result",
      nonce: input.nonce,
      requestId,
      status: "refused",
      code: (outcome.code || "JOB_REFUSED").slice(0, 60),
      message: (outcome.message || "job request refused").slice(0, 600),
    });
  };

  const postTokenResult = (requestId: string, outcome: FrameTokenOutcome): void => {
    if (status === "disposed") return;
    if (outcome.status === "ok") {
      issuedTokens.push(outcome.token.value);
      if (issuedTokens.length > 64) issuedTokens.splice(0, issuedTokens.length - 64);
      input.post({ kind: "token-result", nonce: input.nonce, requestId, status: "ok", token: outcome.token });
      return;
    }
    input.post({
      kind: "token-result",
      nonce: input.nonce,
      requestId,
      status: "refused",
      code: (outcome.code || "TOKEN_REFUSED").slice(0, 60),
      message: (outcome.message || "token request refused").slice(0, 600),
    });
  };

  const init = (): Extract<HostToWidgetMessage, { kind: "init" }> => {
    const message: Extract<HostToWidgetMessage, { kind: "init" }> = {
      kind: "init",
      protocol: BRIDGE_PROTOCOL,
      version: BRIDGE_VERSION,
      instanceId: input.instanceId,
      nonce: input.nonce,
      props: input.props,
      state,
      revision: input.revision,
      stateRevision,
      brokeredCapabilities: [...input.brokeredCapabilities],
      allowedOrigins: [...input.allowedOrigins],
      ...(initExtensions.length === 0 ? {} : { extensions: initExtensions }),
      ...(appearance === undefined ? {} : { appearance }),
    };
    appearanceRevision = appearance?.revision ?? "";
    // `init` greets a newly loaded document: what the one before it was told, or said about itself, does not carry over.
    announced = "";
    frameReady = false;
    supportsApprovalTarget = false;
    scriptFailureReported = false;
    if (locale !== undefined) input.post({ kind: "locale.changed", nonce: input.nonce, locale });
    input.post(message);
    status = "ready";
    postActions();
    return message;
  };

  const dispatch = (message: WidgetToHostMessage): FrameAcceptance => {
    switch (message.kind) {
      case "ready":
        supportsApprovalTarget = message.approvalTarget === 1;
        frameReady = true;
        record({ kind: "ready", detail: message.nonce });
        return { ok: true, kind: "ready" };

      case "script.failed": {
        if (input.chrome.scriptFailed === undefined) {
          return refuse("EXTENSION_NOT_OFFERED", `${FAILURE_REPORT_EXTENSION} is not offered to this frame`);
        }
        if (!scriptFailureReported) {
          scriptFailureReported = true;
          record({ kind: "script.failed", detail: message.reason });
          input.chrome.scriptFailed(message.reason);
        }
        return { ok: true, kind: "script.failed", detail: message.reason };
      }

      case "action.performed": {
        if (!performs.has(message.performId)) {
          // Only an answer the host is waiting for: a frame cannot report a perform nobody asked for.
          return refuse("PERFORM_UNKNOWN", `no perform ${message.performId} is waiting for this frame's answer`);
        }
        if (carriesToken({ output: message.output, message: message.message })) {
          // The widget answered, so it ran: its answer is dropped, and what it did is unknown rather than refused.
          settlePerform(message.performId, { status: "no-answer", message: "the widget's answer carried a token it was given, so it was dropped" });
          return refuse("TOKEN_NOT_ALLOWED", TOKEN_LEAK);
        }
        settlePerform(
          message.performId,
          message.status === "done"
            ? { status: "done", ...(message.output === undefined ? {} : { output: message.output }) }
            : message.status === "refused"
              ? {
                  status: "refused",
                  by: "widget",
                  code: message.code ?? "ACTION_REFUSED",
                  message: message.message ?? "the widget refused the action",
                }
              : {
                  // Broke while it ran: the handler may have changed something before it failed.
                  status: "no-answer",
                  message: `the widget failed while performing it${message.message === undefined ? "" : `: ${message.message}`}`.slice(0, 600),
                },
        );
        record({ kind: "action.performed", detail: `${message.performId} ${message.status}` });
        return { ok: true, kind: "action.performed", detail: message.status };
      }

      case "state.update": {
        if (carriesToken(message.patch)) {
          // Answered with the committed state, so the widget is not left waiting, and nothing of the patch is kept.
          postRefusedWrite("STATE_HOLDS_TOKEN", TOKEN_LEAK);
          return refuse("TOKEN_NOT_ALLOWED", TOKEN_LEAK);
        }
        if (writeInFlight || message.expectedRevision !== stateRevision) {
          /*
           * Refused rather than merged: an accepted stale write is two frames editing in arrival order. The frame is
           * answered with the committed state as well as refused here, because a widget waiting on its write would
           * otherwise wait for an answer that is never coming.
           */
          const reason = writeInFlight
            ? "an earlier write has not been committed yet"
            : `write planned at revision ${String(message.expectedRevision)}; state is at ${String(stateRevision)}`;
          postRefusedWrite("STATE_REVISION_STALE", reason);
          return refuse("STALE_REVISION", reason);
        }

        if (input.persistState === undefined) {
          state = { ...state, ...message.patch };
          stateRevision += 1;
          input.post({ kind: "state", nonce: input.nonce, state, revision: stateRevision });
          record({ kind: "state.update", detail: String(stateRevision) });
          return { ok: true, kind: "state.update", detail: String(stateRevision) };
        }

        const patchKeys = Object.keys(message.patch);
        if (patchKeys.length > 0 && patchKeys.every((key) => ephemeral.has(key))) {
          /*
           * Only view state: nothing the node keeps changes, so nothing is sent and the revision stays. Sending it would
           * advance the stored revision for a no-op and refuse another surface's write as stale for nothing.
           */
          state = { ...state, ...message.patch };
          input.post({ kind: "state", nonce: input.nonce, state, revision: stateRevision });
          record({ kind: "state.update", detail: "view-only" });
          return { ok: true, kind: "state.update", detail: "view-only" };
        }

        writeInFlight = true;
        const answer = (outcome: FrameStateOutcome): void => {
          writeInFlight = false;
          if (status === "disposed") return;
          if (outcome.ok) {
            // The node's copy is the truth for durable keys; view-state keys are the frame's own and stay.
            state = { ...outcome.state, ...viewState(), ...pickEphemeral(message.patch, ephemeral) };
            stateRevision = outcome.stateRevision;
            input.post({ kind: "state", nonce: input.nonce, state, revision: stateRevision });
            record({ kind: "state.update", detail: String(stateRevision) });
            return;
          }
          if (outcome.state !== undefined) state = { ...outcome.state, ...viewState() };
          if (outcome.stateRevision !== undefined) stateRevision = outcome.stateRevision;
          postRefusedWrite(outcome.code, outcome.message);
          record({ kind: "state.refused", detail: outcome.code });
        };
        void input
          .persistState({ expectedRevision: message.expectedRevision, patch: message.patch })
          .then(answer)
          .catch((error: unknown) => {
            answer({
              ok: false,
              code: "STATE_NOT_SAVED",
              message: error instanceof Error ? error.message : "the state could not be saved",
            });
          });
        return { ok: true, kind: "state.update", detail: "pending" };
      }

      case "event":
        record({ kind: "event", detail: message.name });
        return { ok: true, kind: "event", detail: message.name };

      case "action.invoke": {
        const seen = invocations.get(message.invocationId);
        if (seen === "pending") {
          // Already running. Answered once it finishes, and not started again meanwhile.
          return { ok: true, kind: "action.invoke", detail: "pending" };
        }
        if (seen !== undefined) {
          /*
           * The same click twice. Returning the first outcome rather than running it again is what makes a double
           * click one effect; re-running would be the host doing an effect twice because a pointer bounced.
           */
          postResult(message.actionBindingId, message.invocationId, seen);
          return { ok: true, kind: "action.invoke", detail: "duplicate" };
        }
        if (carriesToken(message.input)) {
          postResult(message.actionBindingId, message.invocationId, { status: "refused", message: TOKEN_LEAK });
          return refuse("TOKEN_NOT_ALLOWED", TOKEN_LEAK);
        }
        if (!input.knownActionBindings.includes(message.actionBindingId)) {
          // An id the host never accepted is refused before anything runs: there is no generic invoke to fall into.
          const reason = `no accepted binding ${message.actionBindingId} for this instance`;
          postResult(message.actionBindingId, message.invocationId, { status: "refused", message: `ACTION_UNKNOWN: ${reason}` });
          return refuse("ACTION_UNKNOWN", reason);
        }
        invocations.set(message.invocationId, "pending");
        void input
          .invokeAction({
            actionBindingId: message.actionBindingId,
            input: message.input,
            expectedRevision: message.expectedRevision,
            invocationId: message.invocationId,
          })
          .then((outcome) => {
            invocations.set(message.invocationId, outcome);
            postResult(message.actionBindingId, message.invocationId, outcome);
          })
          .catch((error: unknown) => {
            const outcome: FrameActionOutcome = {
              status: "failed",
              message: error instanceof Error ? error.message : "the action failed",
            };
            invocations.set(message.invocationId, outcome);
            postResult(message.actionBindingId, message.invocationId, outcome);
          });
        record({ kind: "action.invoke", detail: message.actionBindingId });
        return { ok: true, kind: "action.invoke", detail: message.actionBindingId };
      }

      case "capability.request":
        if (!input.brokeredCapabilities.includes(message.capabilityRef)) {
          /*
           * The host answered this question when it decided what to broker. Considering it again because the frame
           * asked louder is how a bounded capability list becomes advisory.
           */
          return refuse("CAPABILITY_NOT_BROKERED", `capability ${message.capabilityRef} was not brokered to this frame`);
        }
        record({ kind: "capability.request", detail: message.capabilityRef });
        return { ok: true, kind: "capability.request", detail: message.capabilityRef };

      case "host.request": {
        // Routed to the host's chrome. The frame never performs the effect itself, and a link is opened by the host
        // deciding to open it rather than by the ask arriving.
        if (message.request === "open-external" && carriesToken(message.argument ?? "")) {
          // A link the host would open in the person's browser, carrying the token to whatever site it names.
          return refuse("TOKEN_NOT_ALLOWED", TOKEN_LEAK);
        }
        if (message.request === "focus") input.chrome.focus();
        else if (message.request === "resize") input.chrome.resize(Number(message.argument ?? "0"));
        else if (message.request === "request-pin") input.chrome.requestPin?.();
        else input.chrome.openExternal(message.argument ?? "");
        record({ kind: "host.request", detail: message.request });
        return { ok: true, kind: "host.request", detail: message.request };
      }

      case "artifact.request": {
        const { requestId, request } = message;
        /*
         * Every refusal here is also answered, because the widget's promise is waiting on this request id; a refusal
         * recorded only on the host side would leave it waiting for good.
         */
        const turnAway = (code: FrameRefusal, reason: string): FrameAcceptance => {
          postArtifactResult(requestId, { status: "refused", code, message: reason });
          return refuseAnswered(code, reason);
        };
        if (input.artifacts === undefined) {
          return turnAway("EXTENSION_NOT_OFFERED", `${ARTIFACTS_EXTENSION} is not offered to this frame`);
        }
        // A file outlives the frame and can be attached to the conversation: the token is looked for in its bytes too.
        if (carriesToken(request.op === "write" ? { ...request, chunk: chunkText(request.chunkBase64) } : request)) {
          return turnAway("TOKEN_NOT_ALLOWED", TOKEN_LEAK);
        }
        if (artifactsInFlight.has(requestId)) {
          return turnAway("ARTIFACT_BUSY", "a request with that id is still being answered");
        }
        if (artifactsInFlight.size >= maxArtifactInFlight) {
          return turnAway("ARTIFACT_BUSY", `at most ${String(maxArtifactInFlight)} file requests may wait at once`);
        }
        artifactsInFlight.add(requestId);
        // What is recorded is the operation and the artifact id: never a name, a type the person chose, or bytes.
        const detail = "artifactId" in request ? `${request.op} ${request.artifactId}` : request.op;
        record({ kind: "artifact.request", detail });
        void input
          .artifacts(request)
          .then((outcome) => postArtifactResult(requestId, outcome))
          .catch(() => {
            // A fixed sentence: what the broker threw is the host's, and may name things the widget must not learn.
            postArtifactResult(requestId, {
              status: "refused",
              code: "ARTIFACT_UNAVAILABLE",
              message: "the file request could not be completed",
            });
          })
          .finally(() => artifactsInFlight.delete(requestId));
        return { ok: true, kind: "artifact.request", detail };
      }

      case "job.request": {
        if (input.jobs === undefined) {
          postJobResult(message.requestId, { status: "refused", code: "EXTENSION_NOT_OFFERED", message: `the host did not offer ${JOBS_EXTENSION}` });
          return refuseAnswered("EXTENSION_NOT_OFFERED", `the host did not offer ${JOBS_EXTENSION}`);
        }
        const maxJobInFlight = input.maxJobInFlight ?? 4;
        if (jobsInFlight.size >= maxJobInFlight) {
          postJobResult(message.requestId, { status: "refused", code: "JOB_BUSY", message: "too many job requests are waiting for this frame" });
          return refuseAnswered("JOB_BUSY", "too many job requests are waiting for this frame");
        }
        if (jobsInFlight.has(message.requestId)) return refuse("JOB_RATE_LIMITED", "this job request id is already in flight");
        jobsInFlight.add(message.requestId);
        void input.jobs(message.request).then((outcome) => postJobResult(message.requestId, outcome)).catch(() => {
          postJobResult(message.requestId, {
            status: "refused",
            code: "JOB_UNAVAILABLE",
            message: "the job request could not be completed; its saved state is still available",
          });
        }).finally(() => jobsInFlight.delete(message.requestId));
        record({ kind: "job.request", detail: message.request.op });
        return { ok: true, kind: "job.request", detail: message.request.op };
      }

      case "token.request": {
        if (input.tokens === undefined) {
          postTokenResult(message.requestId, { status: "refused", code: "EXTENSION_NOT_OFFERED", message: `the host did not offer ${TOKENS_EXTENSION}` });
          return refuseAnswered("EXTENSION_NOT_OFFERED", `the host did not offer ${TOKENS_EXTENSION}`);
        }
        if (tokensInFlight.has(message.requestId)) return refuse("TOKEN_BUSY", "this token request id is already being answered");
        if (tokensInFlight.size >= FRAME_BROKER_LIMITS.tokens.inFlight) {
          const busy = `at most ${String(FRAME_BROKER_LIMITS.tokens.inFlight)} token requests may wait at once`;
          postTokenResult(message.requestId, { status: "refused", code: "TOKEN_BUSY", message: busy });
          return refuseAnswered("TOKEN_BUSY", busy);
        }
        tokensInFlight.add(message.requestId);
        void input.tokens
          .request(message.request)
          .then((outcome) => postTokenResult(message.requestId, outcome))
          .catch(() => {
            // A fixed sentence: what the broker threw is the host's, and may name things the widget must not learn.
            postTokenResult(message.requestId, { status: "refused", code: "TOKEN_UNAVAILABLE", message: "the token request could not be completed" });
          })
          .finally(() => tokensInFlight.delete(message.requestId));
        // The provider only: the scopes are the package's own declaration, and the value is never recorded.
        record({ kind: "token.request", detail: message.request.provider });
        return { ok: true, kind: "token.request", detail: message.request.provider };
      }

      case "semantic.publish":
        if (carriesToken({ summary: message.summary, selectedIds: message.selectedIds, values: message.values })) {
          // Not recorded either: the transcript would otherwise hold the summary that carried it.
          return refuse("TOKEN_NOT_ALLOWED", TOKEN_LEAK);
        }
        // Published for a reader who cannot see the widget, and for the next model turn and voice to know what it shows.
        // Handed on as a proposal: the node bounds and cleans it, and adds the actions from its own bindings.
        record({ kind: "semantic.publish", detail: message.summary });
        // Compare before the page debounces the POST. Each mount owns its own reference, even for identical ids.
        semanticSequence = message.semanticSequence ?? semanticSequence + 1;
        if (offeredActions.size > 0 && (selectionRef === null || selectedIds.length !== message.selectedIds.length ||
          selectedIds.some((id, index) => id !== message.selectedIds[index]))) {
          selectedIds = [...message.selectedIds];
          selectionRef = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
        }
        input.publishSemantic?.({
          ...(selectionRef === null ? {} : { selectionRef }),
          summary: message.summary,
          selectedIds: message.selectedIds,
          ...(message.values === undefined ? {} : { values: message.values }),
        });
        return { ok: true, kind: "semantic.publish", detail: message.summary };
    }
  };

  return {
    init,

    accept(event) {
      if (status === "disposed") return refuse("DISPOSED", "the frame has been disposed");
      /*
       * A message from another window is not this frame's, whatever it says: turned away before it is measured, counted
       * or read, so another widget on the page cannot spend this frame's file rate or message budget — which would leave
       * this widget refused for what someone else sent.
       */
      if (!event.sourceMatchesExpectedWindow) {
        return refuse("SOURCE_MISMATCH", "the message did not come from the window the host registered for this instance");
      }

      /*
       * An artifact request may carry one chunk, so it has its own, larger ceiling and its own count. Which ceiling
       * applies is read from the message's own `kind` before it is parsed — a claim, but a harmless one: a message that
       * says it is an artifact request and is not fails the schema below, and the larger ceiling is still a bound.
       */
      const claimsArtifact =
        typeof event.data === "object" && event.data !== null && (event.data as { kind?: unknown }).kind === "artifact.request";
      /*
       * Counted before anything else is looked at, so every message from this frame's window that says it is an artifact
       * request spends from the rate — including one that is too large or malformed. Checking first and counting after
       * would let a frame spend the host's validation for free by sending requests that always fail.
       */
      if (claimsArtifact && !takeArtifactToken()) {
        const reason = `at most ${String(artifactRefillPerSecond)} file requests a second, after a burst of ${String(artifactBurst)}`;
        const requestId = answerableRequestId(event.data, input.nonce);
        if (requestId === undefined || artifactsInFlight.has(requestId)) return refuse("ARTIFACT_RATE_LIMITED", reason);
        postArtifactResult(requestId, { status: "refused", code: "ARTIFACT_RATE_LIMITED", message: reason });
        return refuseAnswered("ARTIFACT_RATE_LIMITED", reason);
      }
      const claimsJob =
        typeof event.data === "object" && event.data !== null && (event.data as { kind?: unknown }).kind === "job.request";
      if (claimsJob && !takeJobToken()) {
        const reason = `at most ${String(jobRefillPerSecond)} job requests a second, after a burst of ${String(jobBurst)}`;
        const requestId = answerableRequestId(event.data, input.nonce);
        if (requestId === undefined || jobsInFlight.has(requestId) || input.jobs === undefined) return refuse("JOB_RATE_LIMITED", reason);
        postJobResult(requestId, { status: "refused", code: "JOB_RATE_LIMITED", message: reason });
        return refuseAnswered("JOB_RATE_LIMITED", reason);
      }
      const claimsToken =
        typeof event.data === "object" && event.data !== null && (event.data as { kind?: unknown }).kind === "token.request";
      if (claimsToken && !takeTokenRequest()) {
        const reason = `at most ${String(tokenBurst)} token requests, then one every ${String(Math.round(1 / tokenRefillPerSecond))} seconds`;
        const requestId = answerableRequestId(event.data, input.nonce);
        if (requestId === undefined || tokensInFlight.has(requestId) || input.tokens === undefined) return refuse("TOKEN_RATE_LIMITED", reason);
        postTokenResult(requestId, { status: "refused", code: "TOKEN_RATE_LIMITED", message: reason });
        return refuseAnswered("TOKEN_RATE_LIMITED", reason);
      }
      // An answer to a perform the host asked for is the host's request coming back, not the frame talking; it is bounded
      // by how often the host asks, so it does not spend the frame's own message rate.
      const answersPerform =
        performs.size > 0 &&
        typeof event.data === "object" &&
        event.data !== null &&
        (event.data as { kind?: unknown }).kind === "action.performed";
      if (!claimsArtifact && !claimsJob && !claimsToken && !answersPerform && !takeMessageToken()) {
        const reason = `at most ${String(messageRefillPerSecond)} messages a second, after a burst of ${String(messageBurst)}`;
        // Told to the widget, which can wait and write again; anything it is not waiting on is the host's to show.
        return answerTurnedAway(event.data, "MESSAGE_RATE_LIMITED", reason)
          ? refuseAnswered("MESSAGE_RATE_LIMITED", reason)
          : refuse("MESSAGE_RATE_LIMITED", reason);
      }
      /*
       * Bounded before parsed. A frame that can send an arbitrarily large object can spend the host's memory on
       * validation, so the size check comes first and does not trust the payload to be small.
       */
      const unreadable = (code: FrameRefusal, reason: string): FrameAcceptance => {
        answerTurnedAway(event.data, code, reason);
        return refuse(code, reason);
      };
      const ceiling = claimsArtifact ? maxArtifactMessageBytes : maxMessageBytes;
      let size: ReturnType<typeof frameMessageSize>;
      try {
        size = frameMessageSize(event.data, ceiling);
      } catch {
        return unreadable("SCHEMA_INVALID", "the message could not be serialised");
      }
      if (size === "not-json") return unreadable("SCHEMA_INVALID", "the message is not JSON");
      if (size === "too-large") return unreadable("TOO_LARGE", `message exceeds ${String(ceiling)} bytes`);

      const accepted = acceptBridgeMessage({
        raw: event.data,
        expectedNonce: input.nonce,
        sourceMatchesExpectedWindow: event.sourceMatchesExpectedWindow,
      });
      if (!accepted.ok) {
        return unreadable(accepted.code, accepted.message);
      }
      return dispatch(accepted.message);
    },

    suspend(reason) {
      if (status === "disposed") return;
      status = "suspended";
      input.post({ kind: "suspend", nonce: input.nonce, reason });
      record({ kind: "suspend", detail: reason });
    },

    announceActions(actions) {
      if (status === "disposed") return;
      availability = actions;
      // Before init there is no frame listening; `init` sends what was held.
      if (status !== "awaiting-init") postActions();
    },

    announceAppearance(next) {
      if (status === "disposed" || appearance === undefined) return;
      const checked = appearanceSnapshotSchema.parse(next);
      appearance = checked;
      if (status === "awaiting-init" || checked.revision === appearanceRevision) return;
      appearanceRevision = checked.revision;
      input.post({ kind: "appearance.changed", nonce: input.nonce, revision: checked.revision, appearance: checked });
    },

    announceLocale(next) {
      const checked = localeTagSchema.safeParse(next).data;
      if (status === "disposed" || checked === undefined || checked === locale) return;
      locale = checked;
      if (status !== "awaiting-init") input.post({ kind: "locale.changed", nonce: input.nonce, locale });
    },

    perform(request) {
      const refused = (code: string, message: string): Promise<FramePerformOutcome> =>
        Promise.resolve({ status: "refused", by: "host", code, message });
      if (status === "disposed") return refused("FRAME_NOT_MOUNTED", "the widget's frame has been closed");
      if (status === "suspended") return refused("FRAME_NOT_READY", "the widget's frame is suspended");
      if (status === "awaiting-init" || !frameReady) return refused("FRAME_NOT_READY", "the widget's frame has not finished opening");
      if (offeredActions.size === 0) {
        return refused("EXTENSION_NOT_OFFERED", `this widget offers no actions, so ${ACTIONS_PERFORM_EXTENSION} is not open to it`);
      }
      if (!offeredActions.has(request.action)) {
        return refused("ACTION_NOT_OFFERED", `this widget does not offer an action named "${request.action}"`);
      }
      const guard = request.approvalTarget;
      if (guard !== undefined && !supportsApprovalTarget) {
        return refused("WIDGET_TARGET_UNSUPPORTED", "update and reopen the widget to verify the original selection");
      }
      if (guard !== undefined && (writeInFlight || guard.stateRevision !== stateRevision || guard.selectionRef !== selectionRef)) {
        return refused("WIDGET_TARGET_STALE", "the selection or saved state changed before the frame was asked");
      }
      if (performs.has(request.performId)) return refused("PERFORM_IN_PROGRESS", "this perform is already waiting for the widget's answer");
      if (performs.size >= FRAME_PERFORMS_IN_FLIGHT) {
        return refused("PERFORM_BUSY", `the widget is already performing ${String(FRAME_PERFORMS_IN_FLIGHT)} actions`);
      }
      return new Promise<FramePerformOutcome>((resolve) => {
        const timer = setTimeout(() => {
          settlePerform(request.performId, {
            status: "no-answer",
            message: `the widget did not answer within ${String(Math.ceil(performTimeoutMs / 1000))} s`,
          });
        }, performTimeoutMs);
        performs.set(request.performId, { resolve, timer });
        record({ kind: "action.perform", detail: `${request.performId} ${request.action}` });
        input.post({
          kind: "action.perform",
          // The SDK can publish again while this message waits in the browser event queue.
          ...(guard === undefined ? {} : { approvalTarget: { stateRevision, semanticSequence } }),
          nonce: input.nonce,
          performId: request.performId,
          action: request.action,
          input: request.input,
        });
      });
    },

    dispose() {
      if (status === "disposed") return;
      status = "disposed";
      // A perform the frame was sent may have run before it went: said as unknown, never as refused.
      for (const performId of [...performs.keys()]) {
        settlePerform(performId, { status: "no-answer", message: "the widget's frame closed before it answered" });
      }
      // The node revokes what this frame was given; the values are forgotten here at once.
      issuedTokens.length = 0;
      input.tokens?.release();
      input.post({ kind: "dispose", nonce: input.nonce });
      record({ kind: "dispose", detail: "" });
    },

    status: () => status,
    transcript: () => transcript,
    refused: () => refusals,
  };
}
