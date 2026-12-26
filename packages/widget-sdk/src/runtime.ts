import { randomUuid } from "@clarkcant/contracts";

import {
  ACTIONS_APPROVAL_EXTENSION,
  ACTIONS_PERFORM_EXTENSION,
  PERFORM_OUTPUT_MAX_CHARS,
  APPEARANCE_EXTENSION,
  EVENTS_EXTENSION,
  PIN_REQUEST_EXTENSION,
  SUSPEND_EXTENSION,
  ARTIFACT_BRIDGE_LIMITS,
  ARTIFACTS_EXTENSION,
  JOBS_EXTENSION,
  JOBS_LIST_EXTENSION,
  TOKEN_BRIDGE_LIMITS,
  TOKENS_EXTENSION,
  BRIDGE_PROTOCOL,
  BRIDGE_VERSION,
  artifactRequestSchema,
  jobRefWireSchema,
  jobRequestSchema,
  jobSnapshotWireSchema,
  browserTokenWireSchema,
  tokenRequestSchema,
  hostToWidgetSchema,
  widgetToHostSchema,
  type ActionAvailability,
  type ArtifactRef,
  type ArtifactRequest,
  type BrowserToken,
  type TokenRequest,
  type JobRef,
  type JobRequest,
  type JobSnapshot,
  type HostToWidgetMessage,
  type WidgetAuthorApi,
  type ReadonlyAppearanceSnapshot,
  type WidgetToHostMessage,
} from "./index.ts";

/**
 * The runtime a mini-app imports.
 *
 * This is the piece that was missing: the codec, the nonce check and the API surface were implemented
 * and tested, but nothing implemented `WidgetAuthorApi` over an actual channel, so a mini-app could be
 * written against the contract and not run.
 *
 * Three decisions shape it.
 *
 * **Nothing is *sent* until `init` arrives.** The nonce is issued by the host for this one frame, so the
 * runtime has no identity to speak with until it has been told one, and every send before then throws rather
 * than queueing: a message sent before the handshake would have to carry a nonce the runtime does not have,
 * and inventing one is how a frame comes to act as another.
 *
 * Reading props and registering lifecycle handlers are not sends, and are allowed immediately. That is not a
 * convenience: a widget has to be able to register `onMount` *before* init, because init is what fires it — a
 * runtime that refused the API until init made mount impossible to observe, which is how the conformance suite
 * found this.
 *
 * **The channel is an interface, not `MessagePort`.** `MessageEndpoint` is the three methods this
 * actually uses, which keeps the runtime free of DOM types and lets the handshake be tested as a
 * sequence of messages rather than as a browser.
 *
 * **A refused request is refused locally when it can be.** A capability the host did not broker is not
 * sent at all, because sending it would ask the host to arbitrate something it has already answered, and
 * the answer would come back out of band where the caller cannot see it.
 */

/** The parts of a message channel this runtime uses, so it does not depend on DOM types. */
export interface MessageEndpoint {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
}

export type RuntimeStatus = "awaiting-init" | "ready" | "suspended" | "disposed";

export interface WidgetRuntime {
  status(): RuntimeStatus;
  instanceId(): string | undefined;
  /** Throws until `init` has arrived: there is no nonce to speak with before then. */
  api(): WidgetAuthorApi;
}

export interface RuntimeDeps {
  endpoint: MessageEndpoint;
  /** Called for a message that could not be used, so the widget can surface it rather than fail silently. */
  onRejected?: (rejection: { code: string; message: string }) => void;
}

export function createWidgetRuntime(deps: RuntimeDeps): WidgetRuntime {
  let status: RuntimeStatus = "awaiting-init";
  let appearance: ReadonlyAppearanceSnapshot | undefined;
  const appearanceHandlers = new Set<(snapshot: ReadonlyAppearanceSnapshot) => void>();
  const setAppearance = (next: ReadonlyAppearanceSnapshot): void => {
    if (appearance?.revision === next.revision) return;
    appearance = freezeSnapshot(next);
    for (const handler of appearanceHandlers) handler(appearance);
  };
  let locale: string | undefined;
  /** A language said before `init`, kept until the nonce it names can be checked. */
  let earlyLocale: { nonce: string; locale: string } | undefined;
  const localeHandlers = new Set<(locale: string) => void>();
  const setLocale = (next: string): void => {
    if (next === locale) return;
    locale = next;
    for (const handler of localeHandlers) handler(next);
  };
  let instanceId: string | undefined;
  let nonce: string | undefined;
  let props: Record<string, unknown> = {};
  let state: Record<string, unknown> = {};
  /** The instance revision: what an action is checked against. */
  let revision = 0;
  /** The state revision: what a state write is checked against. A different counter, moved by a different thing. */
  let stateRevision = 0;
  /** Count every publish on this mount, including a repeated or empty selection. */
  let semanticSequence = 0;
  /**
   * The one state write the host has not answered yet.
   *
   * One at a time, because the answer decides the revision the next write must name: a second write sent before the
   * first was committed would be planned against a revision that was about to move, and refused for it.
   */
  let pendingWrite: { resolve: () => void; reject: (error: Error) => void } | undefined;
  let brokered = new Set<string>();

  const mountHandlers = new Set<() => void>();
  const suspendHandlers = new Set<(reason: string) => void>();
  const resumeHandlers = new Set<() => void>();
  const disposeHandlers = new Set<() => void>();
  const propsHandlers = new Set<(props: Record<string, unknown>) => void>();
  const stateHandlers = new Set<(state: Record<string, unknown>, revision: number) => void>();
  /** Keyed by invocation id: two invocations of one binding each wait for their own answer. */
  const actionWaiters = new Map<
    string,
    { actionBindingId: string; resolve: (value: string | undefined) => void; reject: (error: Error) => void }
  >();
  /** Handlers for the actions this widget offers Clark (`actions.perform@1`), by the name its definition declares. */
  /** The refusals `actions.refuse` made, so a handler's deliberate refusal is told apart from any other coded error. */
  const actionRefusals = new WeakMap<Error, { code: string; message: string }>();
  const offeredHandlers = new Map<string, (input: Record<string, unknown>) => string | undefined | Promise<string | undefined>>();
  let availability: readonly ActionAvailability[] = [];
  const availabilityHandlers = new Set<(availability: readonly ActionAvailability[]) => void>();
  /** Extensions the host offered in `init`. A call into one it did not offer is refused here, never sent. */
  let extensions = new Set<string>();
  /** Artifact requests waiting for their answer, keyed by the request id this runtime minted. */
  const artifactWaiters = new Map<string, { resolve: (result: ArtifactResult) => void; reject: (error: Error) => void }>();
  let artifactRequests = 0;
  /**
   * Requests past the host's in-flight limit, waiting their turn in the order they were made. The host answers a fifth
   * request with `ARTIFACT_BUSY`; queuing here means a widget that reads many ranges at once is paced, not refused.
   */
  const artifactQueue: { request: ArtifactRequest; resolve: (result: ArtifactResult) => void; reject: (error: Error) => void }[] = [];
  const sendArtifactRequest = (entry: (typeof artifactQueue)[number]): void => {
    artifactRequests += 1;
    const requestId = `artreq-${String(artifactRequests)}`;
    artifactWaiters.set(requestId, { resolve: entry.resolve, reject: entry.reject });
    send({ kind: "artifact.request", nonce: speakingNonce(), requestId, request: entry.request });
  };
  const drainArtifactQueue = (): void => {
    while (status !== "disposed" && artifactWaiters.size < ARTIFACT_BRIDGE_LIMITS.maxInFlight) {
      const next = artifactQueue.shift();
      if (next === undefined) return;
      sendArtifactRequest(next);
    }
  };
  /**
   * Writes to one artifact, chained so they reach the host in order and each names the offset the last one left.
   * Two chunks in flight at once would both name the same offset, and the host would refuse the second.
   */
  const writeChains = new Map<string, Promise<unknown>>();
  const knownSizes = new Map<string, number>();
  const jobWaiters = new Map<string, { resolve: (result: JobResult) => void; reject: (error: Error) => void }>();
  const jobSubscriptions = new Set<JobSubscription>();
  let jobRequests = 0;
  const tokenWaiters = new Map<string, { resolve: (result: TokenResult) => void; reject: (error: Error) => void }>();
  let tokenRequests = 0;
  /**
   * Token values this frame was given, so the runtime can refuse to send one back out. The host refuses it as well;
   * this is the widget hearing about its own mistake where it made it rather than as a refusal out of sight.
   */
  const heldTokens = new Set<string>();
  const carriesToken = (value: unknown): boolean => {
    if (heldTokens.size === 0) return false;
    let text: string;
    try {
      text = JSON.stringify(value) ?? "";
    } catch {
      return false;
    }
    for (const token of heldTokens) if (text.includes(token)) return true;
    return false;
  };
  const TOKEN_LEAK =
    "TOKEN_NOT_ALLOWED: a browser token stays in the frame; it cannot be saved in state, published, sent with an action, written to a file or opened as a link";
  /** Whether bytes about to be written to a file hold a token, read as the text they would be read back as. */
  const chunkCarriesToken = (chunk: Uint8Array): boolean => {
    if (heldTokens.size === 0) return false;
    let text = "";
    for (const byte of chunk) text += String.fromCharCode(byte);
    for (const token of heldTokens) if (text.includes(token)) return true;
    return false;
  };

  const send = (message: unknown): void => {
    deps.endpoint.postMessage(message);
  };

  const speakingNonce = (): string => {
    if (nonce === undefined) {
      throw new Error(
        "widget runtime: chưa nhận được init nên chưa có nonce; không gửi gì trước handshake",
      );
    }
    return nonce;
  };

  const handleInit = (message: Extract<HostToWidgetMessage, { kind: "init" }>): void => {
    if (status !== "awaiting-init") return;
    nonce = message.nonce;
    instanceId = message.instanceId;
    props = message.props;
    state = message.state ?? {};
    /*
     * The revision the host initialized this frame at.
     *
     * Without it a freshly mounted frame speaks revision 0, and the node refuses its first action as stale — so every
     * widget's first click would fail on an instance that has moved at all since it was created. The host knows the
     * revision; this is the frame being told rather than guessing.
     */
    if (message.revision !== undefined) revision = message.revision;
    if (message.stateRevision !== undefined) stateRevision = message.stateRevision;
    brokered = new Set(message.brokeredCapabilities);
    extensions = new Set(message.extensions ?? []);
    if (extensions.has(APPEARANCE_EXTENSION) && message.appearance !== undefined) setAppearance(message.appearance);
    if (earlyLocale?.nonce === message.nonce) setLocale(earlyLocale.locale);
    status = "ready";
    send({ kind: "ready", nonce, ...(extensions.has(ACTIONS_APPROVAL_EXTENSION) ? { approvalTarget: 1 as const } : {}) });
    for (const handler of mountHandlers) handler();
  };

  const handleMessage = (event: { data: unknown }): void => {
    const parsed = hostToWidgetSchema.safeParse(event.data);
    if (!parsed.success) {
      /*
       * The protocol and version are zod literals, so a host that speaks a different bridge fails the schema before
       * any hand-written check could run. Reporting that as a generic schema error would send an author looking at
       * their own message shape, so the mismatch is recognised here and named for what it is.
       */
      const raw = event.data as { protocol?: unknown; version?: unknown } | null;
      if (raw !== null && typeof raw === "object" && "protocol" in raw && raw.protocol !== BRIDGE_PROTOCOL) {
        deps.onRejected?.({
          code: "PROTOCOL_MISMATCH",
          message: `host speaks ${String(raw.protocol)}; this runtime speaks ${BRIDGE_PROTOCOL}`,
        });
        return;
      }
      if (raw !== null && typeof raw === "object" && "version" in raw && raw.version !== BRIDGE_VERSION) {
        deps.onRejected?.({
          code: "PROTOCOL_MISMATCH",
          message: `host speaks bridge version ${String(raw.version)}; this runtime speaks ${String(BRIDGE_VERSION)}`,
        });
        return;
      }
      deps.onRejected?.({ code: "SCHEMA_INVALID", message: "message from host does not match the bridge schema" });
      return;
    }
    const message = parsed.data;

    if (message.kind === "init") {
      // A second init is a second identity, which is how one frame comes to speak as two.
      if (status !== "awaiting-init") {
        deps.onRejected?.({ code: "DUPLICATE_INIT", message: "init already received for this frame" });
        return;
      }
      // Every later message carries the nonce, so a message before init is a host that skipped the step.
      handleInit(message);
      return;
    }

    if (message.kind === "locale.changed" && status === "awaiting-init") {
      earlyLocale = message;
      return;
    }

    if (message.nonce !== nonce) {
      deps.onRejected?.({ code: "NONCE_MISMATCH", message: "message nonce does not match this frame's nonce" });
      return;
    }

    if (message.kind === "appearance.changed") {
      if (status !== "disposed" && extensions.has(APPEARANCE_EXTENSION)) setAppearance(message.appearance);
      return;
    }
    if (message.kind === "locale.changed") {
      if (status !== "disposed") setLocale(message.locale);
      return;
    }
    if (message.kind === "props") {
      props = message.props;
      // A props message after a suspension is the host bringing the widget back rather than a new lifecycle.
      if (status === "suspended") {
        status = "ready";
        for (const handler of resumeHandlers) handler();
      }
      for (const handler of propsHandlers) handler(props);
      return;
    }
    if (message.kind === "state") {
      // Committed state replaces the local copy, including after a refusal: what the host holds is what is true.
      state = message.state;
      stateRevision = message.revision;
      const waiter = pendingWrite;
      pendingWrite = undefined;
      if (waiter !== undefined) {
        if (message.refused === undefined) waiter.resolve();
        else waiter.reject(new Error(`${message.refused.code}: ${message.refused.message}`));
      }
      if (status === "suspended") {
        status = "ready";
        for (const handler of resumeHandlers) handler();
      }
      for (const handler of stateHandlers) handler(state, stateRevision);
      return;
    }
    if (message.kind === "suspend") {
      if (status === "disposed") return;
      status = "suspended";
      for (const handler of suspendHandlers) handler(message.reason);
      return;
    }
    if (message.kind === "dispose") {
      if (status === "disposed") return;
      status = "disposed";
      for (const handler of disposeHandlers) handler();
      for (const waiter of actionWaiters.values()) {
        waiter.reject(new Error("widget runtime: the host disposed the frame before the action answered"));
      }
      actionWaiters.clear();
      pendingWrite?.reject(new Error("widget runtime: the host disposed the frame before the write was committed"));
      pendingWrite = undefined;
      for (const waiter of [...artifactWaiters.values(), ...artifactQueue]) {
        waiter.reject(new Error("widget runtime: the host disposed the frame before the file request answered"));
      }
      artifactWaiters.clear();
      artifactQueue.length = 0;
      for (const waiter of jobWaiters.values()) {
        waiter.reject(new Error("widget runtime: the host disposed the frame before the job request answered"));
      }
      jobWaiters.clear();
      for (const subscription of jobSubscriptions) {
        subscription.closed = true;
        if (subscription.timer !== undefined) clearTimeout(subscription.timer);
      }
      jobSubscriptions.clear();
      for (const waiter of tokenWaiters.values()) {
        waiter.reject(new Error("widget runtime: the host disposed the frame before the token request answered"));
      }
      tokenWaiters.clear();
      heldTokens.clear();
      appearanceHandlers.clear();
      localeHandlers.clear();
      deps.endpoint.removeEventListener("message", handleMessage);
      return;
    }

    if (message.kind === "actions") {
      availability = message.actions;
      for (const handler of availabilityHandlers) handler(availability);
      return;
    }

    if (message.kind === "artifact-result") {
      const waiter = artifactWaiters.get(message.requestId);
      if (waiter === undefined) return;
      artifactWaiters.delete(message.requestId);
      waiter.resolve(message);
      drainArtifactQueue();
      return;
    }

    if (message.kind === "job-result") {
      const waiter = jobWaiters.get(message.requestId);
      if (waiter === undefined) return;
      jobWaiters.delete(message.requestId);
      waiter.resolve(message);
      return;
    }

    if (message.kind === "token-result") {
      const waiter = tokenWaiters.get(message.requestId);
      if (waiter === undefined) return;
      tokenWaiters.delete(message.requestId);
      waiter.resolve(message);
      return;
    }

    if (message.kind === "action.perform") {
      void perform(message);
      return;
    }

    if (message.kind === "job.changed") {
      for (const subscription of jobSubscriptions) {
        if (!subscription.closed && subscription.jobId === message.job.jobId) deliverJob(subscription, message.job);
      }
      return;
    }

    // action-result
    // A host that does not name the invocation answers the oldest one waiting on that binding.
    const key =
      message.invocationId ??
      [...actionWaiters.entries()].find(([, candidate]) => candidate.actionBindingId === message.actionBindingId)?.[0];
    const waiter = key === undefined ? undefined : actionWaiters.get(key);
    if (key === undefined || waiter === undefined || waiter.actionBindingId !== message.actionBindingId) return;
    actionWaiters.delete(key);
    if (message.status === "accepted") waiter.resolve(message.output);
    else waiter.reject(new Error(message.message));
  };

  /**
   * Run one offered action the host asked for, and answer it — always, once.
   *
   * A name nothing here handles is refused with `ACTION_NOT_OFFERED`, so the host's wait ends with a reason rather than
   * at its timeout. Only a handler that throws a coded `CODE: why` error refuses: that is the widget saying it changed
   * nothing. Any other throw is `failed` — the handler broke while it ran, so whatever it had already changed is
   * unknown, and Clark is told so rather than "nothing changed". An answer that carries a token this frame was given is
   * not sent; the handler ran, so that is `failed` as well.
   */
  async function perform(message: Extract<HostToWidgetMessage, { kind: "action.perform" }>): Promise<void> {
    const answer = (fields: { status: "done" | "refused" | "failed"; output?: string; code?: string; message?: string }): void => {
      if (status === "disposed" || nonce === undefined) return;
      send({ kind: "action.performed", nonce, performId: message.performId, ...fields });
    };
    if (!extensions.has(ACTIONS_PERFORM_EXTENSION)) {
      answer({ status: "refused", code: "EXTENSION_NOT_OFFERED", message: `the host did not offer ${ACTIONS_PERFORM_EXTENSION} to this frame` });
      return;
    }
    const handler = offeredHandlers.get(message.action);
    if (handler === undefined) {
      answer({ status: "refused", code: "ACTION_NOT_OFFERED", message: `this widget does not handle an action named "${message.action}" right now` });
      return;
    }
    try {
      const input = freezeSnapshot(structuredClone(message.input));
      // A publish or optimistic write may have crossed the host's request in transit.
      const target = message.approvalTarget;
      if (target !== undefined && (!extensions.has(ACTIONS_APPROVAL_EXTENSION) || pendingWrite !== undefined ||
        target.stateRevision !== stateRevision || target.semanticSequence !== semanticSequence)) {
        answer({ status: "refused", code: "WIDGET_TARGET_STALE", message: "The widget changed. Check the selection and ask again." });
        return;
      }
      const output = await handler(input);
      if (output !== undefined && carriesToken(output)) {
        answer({ status: "failed", code: "TOKEN_NOT_ALLOWED", message: TOKEN_LEAK.slice("TOKEN_NOT_ALLOWED: ".length) });
        return;
      }
      answer({
        status: "done",
        ...(output === undefined || output === "" ? {} : { output: String(output).slice(0, PERFORM_OUTPUT_MAX_CHARS) }),
      });
    } catch (cause) {
      // Only an error made by `actions.refuse` is the widget saying it changed nothing. A coded message is not enough:
      // the SDK's own rejections carry codes too, and one can come after the handler has already changed something.
      const refused = cause instanceof Error ? actionRefusals.get(cause) : undefined;
      if (refused !== undefined) {
        answer({ status: "refused", code: refused.code, message: refused.message.slice(0, 600) });
        return;
      }
      const text = cause instanceof Error ? cause.message : String(cause);
      answer({ status: "failed", message: text.slice(0, 600) || "the widget's handler failed" });
    }
  }

  deps.endpoint.addEventListener("message", handleMessage);

  const requireReady = (what: string): void => {
    if (status === "disposed") throw new Error(`widget runtime: frame đã dispose, không ${what} được nữa`);
    if (status === "awaiting-init") throw new Error(`widget runtime: chưa init nên không ${what} được`);
  };

  /** Send one artifact request and wait for its answer. Refused locally when the host did not offer the extension. */
  const artifactRequest = (request: ArtifactRequest): Promise<ArtifactResult> =>
    new Promise<ArtifactResult>((resolve, reject) => {
      try {
        requireReady("dùng artifacts");
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (!extensions.has(ARTIFACTS_EXTENSION)) {
        reject(new Error(`widget runtime: host không mở ${ARTIFACTS_EXTENSION} cho frame này`));
        return;
      }
      // Checked before it is sent, so a bug in the widget is reported to the widget rather than refused out of sight.
      const parsed = artifactRequestSchema.safeParse(request);
      if (!parsed.success) {
        reject(new Error(`widget runtime: yêu cầu artifact không hợp lệ: ${parsed.error.issues[0]?.message ?? "sai dạng"}`));
        return;
      }
      artifactQueue.push({ request: parsed.data, resolve, reject });
      drainArtifactQueue();
    });

  const jobRequest = async (request: JobRequest): Promise<JobResult> => {
    requireReady("dùng jobs");
    if (!extensions.has(JOBS_EXTENSION)) throw new Error(`widget runtime: host không mở ${JOBS_EXTENSION} cho frame này`);
    const parsed = jobRequestSchema.safeParse(request);
    if (!parsed.success) {
      throw new Error(`widget runtime: yêu cầu job không hợp lệ: ${parsed.error.issues[0]?.message ?? "sai dạng"}`);
    }
    if (jobWaiters.size >= 4) throw new Error("JOB_BUSY: too many job requests are waiting for this frame");
    jobRequests += 1;
    const requestId = `jobreq-${String(jobRequests)}`;
    return new Promise<JobResult>((resolve, reject) => {
      jobWaiters.set(requestId, { resolve, reject });
      send({ kind: "job.request", nonce: speakingNonce(), requestId, request: parsed.data });
    });
  };

  const closeJobSubscription = (subscription: JobSubscription): void => {
    subscription.closed = true;
    if (subscription.timer !== undefined) clearTimeout(subscription.timer);
    jobSubscriptions.delete(subscription);
  };

  const emitJobResult = (result: JobResult): JobSnapshot => {
    if (result.status !== "ok") throw new Error(`${result.code ?? "JOB_REFUSED"}: ${result.message ?? "host refused the job request"}`);
    const parsed = jobSnapshotWireSchema.safeParse(result.job);
    if (!parsed.success) throw new Error("widget runtime: host returned an invalid job snapshot");
    return freezeSnapshot(parsed.data);
  };

  const readJob = async (jobId: JobRef): Promise<JobSnapshot> => emitJobResult(await jobRequest({ op: "get", jobId }));

  /** Hand a snapshot to the subscriber when it differs from the last one, and end the subscription at a terminal state. */
  function deliverJob(subscription: JobSubscription, job: JobSnapshot): void {
    const seen = JSON.stringify(job);
    if (seen !== subscription.last) {
      subscription.last = seen;
      try {
        subscription.handler(freezeSnapshot(job));
      } catch {
        // A widget's own handler error does not stop the host's record of the job or the next read.
      }
    }
    if (isTerminalJob(job.status)) closeJobSubscription(subscription);
  }

  const pollJobSubscription = async (subscription: JobSubscription): Promise<void> => {
    if (subscription.closed || subscription.polling) return;
    subscription.polling = true;
    try {
      const job = await readJob(subscription.jobId);
      subscription.failures = 0;
      if (!subscription.closed) deliverJob(subscription, job);
    } catch (cause) {
      // A transient refusal (busy, rate limited, the host briefly away) is read again from the persisted job; one that
      // will not change, or too many in a row, ends the subscription rather than polling forever.
      subscription.failures += 1;
      const code = cause instanceof Error ? cause.message.split(":", 1)[0] ?? "" : "";
      if (FINAL_JOB_REFUSALS.has(code) || subscription.failures >= JOB_POLL.maxFailures) closeJobSubscription(subscription);
    } finally {
      subscription.polling = false;
      if (!subscription.closed) {
        subscription.timer = setTimeout(() => void pollJobSubscription(subscription), JOB_POLL.intervalMs);
      }
    }
  };

  const tokenRequest = async (request: TokenRequest): Promise<BrowserToken> => {
    requireReady("xin token");
    if (!extensions.has(TOKENS_EXTENSION)) throw new Error(`widget runtime: host không mở ${TOKENS_EXTENSION} cho frame này`);
    const parsed = tokenRequestSchema.safeParse(request);
    if (!parsed.success) {
      throw new Error(`widget runtime: yêu cầu token không hợp lệ: ${parsed.error.issues[0]?.message ?? "sai dạng"}`);
    }
    if (tokenWaiters.size >= TOKEN_BRIDGE_LIMITS.maxInFlight) {
      throw new Error(`TOKEN_BUSY: at most ${String(TOKEN_BRIDGE_LIMITS.maxInFlight)} token requests may wait at once`);
    }
    tokenRequests += 1;
    const requestId = `tokreq-${String(tokenRequests)}`;
    const result = await new Promise<TokenResult>((resolve, reject) => {
      tokenWaiters.set(requestId, { resolve, reject });
      send({ kind: "token.request", nonce: speakingNonce(), requestId, request: parsed.data });
    });
    if (result.status !== "ok") throw new Error(`${result.code ?? "TOKEN_REFUSED"}: ${result.message ?? "host refused the token request"}`);
    const token = browserTokenWireSchema.safeParse(result.token);
    if (!token.success) throw new Error("widget runtime: host returned an invalid token");
    heldTokens.add(token.data.value);
    return token.data;
  };

  /** An answer that must be `ok`, with a ref. A refusal becomes an error that names the host's code first. */
  const expectRef = (result: ArtifactResult): ArtifactRef => {
    if (result.status !== "ok") throw artifactError(result);
    if (result.ref === undefined) throw new Error("widget runtime: host trả lời mà không kèm artifact");
    knownSizes.set(result.ref.artifactId, result.ref.sizeBytes);
    return result.ref;
  };

  const api: WidgetAuthorApi = {
    locale: {
      current: () => locale,
      subscribe: (handler) => {
        localeHandlers.add(handler);
        return () => { localeHandlers.delete(handler); };
      },
    },
    appearance: {
      current: () => appearance,
      subscribe: (handler) => {
        if (status === "disposed") return () => undefined;
        appearanceHandlers.add(handler);
        return () => { appearanceHandlers.delete(handler); };
      },
    },
    props: {
      read: () => props,
      subscribe: (handler) => {
        propsHandlers.add(handler);
      },
    },
    state: {
      get: () => state,
      revision: () => stateRevision,
      update: (expectedRevision, patch) => {
        requireReady("cập nhật state");
        if (expectedRevision !== stateRevision) {
          return Promise.reject(
            new Error(
              `widget runtime: revision ${String(expectedRevision)} đã cũ, state đang ở ${String(stateRevision)}`,
            ),
          );
        }
        if (pendingWrite !== undefined) {
          return Promise.reject(
            new Error("widget runtime: lần ghi state trước chưa được host xác nhận; chờ nó xong rồi ghi tiếp"),
          );
        }
        if (carriesToken(patch)) return Promise.reject(new Error(TOKEN_LEAK));
        /*
         * Shown locally at once, confirmed by the host later. The promise resolves only when the host has committed
         * the write, so a widget that says "đã lưu" on resolve is saying something true; a refusal replaces this
         * optimistic copy with the committed one and rejects with the host's reason.
         */
        state = { ...state, ...patch };
        return new Promise<void>((resolve, reject) => {
          pendingWrite = { resolve, reject };
          send({ kind: "state.update", nonce: speakingNonce(), expectedRevision, patch });
        });
      },
      subscribe: (handler) => {
        stateHandlers.add(handler);
      },
    },
    events: {
      emit: (name, payload) => {
        requireReady("phát event");
        // Sent either way, so the host has it on record; what differs is whether anything acts on it.
        send({ kind: "event", nonce: speakingNonce(), name, payload });
        return extensions.has(EVENTS_EXTENSION)
          ? { status: "sent" }
          : { status: "unsupported", code: "EVENTS_UNSUPPORTED", message: "this host records a frame's events and delivers them nowhere" };
      },
    },
    actions: {
      invoke: (actionBindingId, input, invocationId = randomUuid()) =>
        new Promise<string | undefined>((resolve, reject) => {
          try {
            requireReady("gọi action");
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
            return;
          }
          if (carriesToken(input)) {
            reject(new Error(TOKEN_LEAK));
            return;
          }
          actionWaiters.set(invocationId, { actionBindingId, resolve, reject });
          send({
            kind: "action.invoke",
            nonce: speakingNonce(),
            actionBindingId,
            expectedRevision: revision,
            input,
            invocationId,
          });
        }),
      availability: () => availability,
      subscribe: (handler) => {
        availabilityHandlers.add(handler);
      },
      offer: (name, handler) => {
        offeredHandlers.set(name, handler);
        return () => {
          if (offeredHandlers.get(name) === handler) offeredHandlers.delete(name);
        };
      },
      refuse: (code, message) => {
        if (!/^[A-Z][A-Z0-9_]{1,59}$/u.test(code)) throw new TypeError(`actions.refuse: "${code}" is not a refusal code`);
        const error = new Error(`${code}: ${message}`);
        actionRefusals.set(error, { code, message: String(message) });
        return error;
      },
    },
    capabilities: {
      request: (capabilityRef, justification) => {
        requireReady("xin capability");
        /*
         * Refused here rather than sent. The host has already answered this question by not brokering the
         * capability, and posting it anyway would ask the host to arbitrate something it has decided — with the
         * refusal arriving somewhere the caller is not looking.
         */
        if (!brokered.has(capabilityRef)) {
          return Promise.reject(
            new Error(
              `CAPABILITY_NOT_BROKERED: widget runtime: host không broker capability ${capabilityRef} cho frame này; asking opens no consent prompt`,
            ),
          );
        }
        send({ kind: "capability.request", nonce: speakingNonce(), capabilityRef, justification });
        return Promise.resolve();
      },
    },
    host: {
      focus: () => {
        requireReady("xin focus");
        send({ kind: "host.request", nonce: speakingNonce(), request: "focus" });
      },
      resize: ({ height }) => {
        requireReady("xin resize");
        send({ kind: "host.request", nonce: speakingNonce(), request: "resize", argument: String(height) });
      },
      requestPin: () => {
        requireReady("xin pin");
        send({ kind: "host.request", nonce: speakingNonce(), request: "request-pin" });
        return extensions.has(PIN_REQUEST_EXTENSION)
          ? { status: "sent" }
          : { status: "unsupported", code: "PIN_REQUEST_UNSUPPORTED", message: "this host has nowhere to pin this widget" };
      },
      openExternal: (approvedUrl) => {
        requireReady("mở link");
        if (carriesToken(approvedUrl)) throw new Error(TOKEN_LEAK);
        // A request, never an open: the host decides, and shows its own chrome when it does.
        send({ kind: "host.request", nonce: speakingNonce(), request: "open-external", argument: approvedUrl });
      },
    },
    semantic: {
      publish: (summary, selectedIds, values) => {
        requireReady("publish semantic");
        if (carriesToken({ summary, selectedIds, values })) throw new Error(TOKEN_LEAK);
        semanticSequence += 1;
        send({
          kind: "semantic.publish",
          ...(extensions.has(ACTIONS_APPROVAL_EXTENSION) ? { semanticSequence } : {}),
          nonce: speakingNonce(),
          summary,
          selectedIds,
          ...(values === undefined ? {} : { values }),
        });
      },
    },
    artifacts: {
      available: () => extensions.has(ARTIFACTS_EXTENSION),
      pick: async (options) => {
        const result = await artifactRequest({ op: "pick", accept: [...(options?.accept ?? [])] });
        // The person closing the picker is an answer, not a failure.
        if (result.status === "cancelled") return undefined;
        return expectRef(result);
      },
      read: async (ref, range) => {
        const result = await artifactRequest({ op: "read", artifactId: ref.artifactId, offset: range.offset, length: range.length });
        if (result.status !== "ok") throw artifactError(result);
        return { bytes: fromBase64(result.chunkBase64 ?? ""), eof: result.eof ?? true };
      },
      create: async (options) =>
        expectRef(
          await artifactRequest({
            op: "create",
            mimeType: options.mimeType,
            ...(options.name === undefined ? {} : { name: options.name }),
          }),
        ),
      write: (ref, chunk) => {
        if (chunkCarriesToken(chunk)) return Promise.reject(new Error(TOKEN_LEAK));
        if (chunk.byteLength > ARTIFACT_BRIDGE_LIMITS.chunkBytes) {
          return Promise.reject(
            new Error(`widget runtime: một lần ghi tối đa ${String(ARTIFACT_BRIDGE_LIMITS.chunkBytes)} byte; hãy chia nhỏ`),
          );
        }
        const previous = writeChains.get(ref.artifactId) ?? Promise.resolve();
        // A failed write does not block the next one: it names the offset the host last confirmed.
        const next = previous
          .catch(() => undefined)
          .then(async () =>
            expectRef(
              await artifactRequest({
                op: "write",
                artifactId: ref.artifactId,
                offset: knownSizes.get(ref.artifactId) ?? ref.sizeBytes,
                chunkBase64: toBase64(chunk),
              }),
            ),
          );
        writeChains.set(ref.artifactId, next);
        return next;
      },
      finalize: async (ref) => {
        // After every write this frame sent to it, so the bytes fixed are the bytes written.
        await (writeChains.get(ref.artifactId) ?? Promise.resolve()).catch(() => undefined);
        return expectRef(await artifactRequest({ op: "finalize", artifactId: ref.artifactId }));
      },
      export: async (ref, options) => {
        const result = await artifactRequest({ op: "export", artifactId: ref.artifactId, suggestedName: options.suggestedName });
        if (result.status === "cancelled") return false;
        if (result.status !== "ok") throw artifactError(result);
        return true;
      },
      attachToConversation: async (ref, options) => {
        const name = boundedProposedName(options?.name);
        const result = await artifactRequest({
          op: "attach",
          artifactId: ref.artifactId,
          ...(name === undefined ? {} : { name }),
        });
        if (result.status !== "ok") throw artifactError(result);
      },
      discard: async (ref) => {
        // After any write still on its way, so the host is not asked to write to a file it has just let go.
        await (writeChains.get(ref.artifactId) ?? Promise.resolve()).catch(() => undefined);
        const result = await artifactRequest({ op: "discard", artifactId: ref.artifactId });
        if (result.status !== "ok") throw artifactError(result);
        writeChains.delete(ref.artifactId);
        knownSizes.delete(ref.artifactId);
      },
    },
    tokens: {
      available: () => extensions.has(TOKENS_EXTENSION),
      request: (request) => tokenRequest(request),
    },
    jobs: {
      available: () => extensions.has(JOBS_EXTENSION),
      get: (ref) => readJob(ref),
      cancel: async (ref) => {
        const result = await jobRequest({ op: "cancel", jobId: ref });
        if (result.status !== "ok") {
          throw new Error(`${result.code ?? "JOB_REFUSED"}: ${result.message ?? "host refused the job request"}`);
        }
      },
      canList: () => extensions.has(JOBS_EXTENSION) && extensions.has(JOBS_LIST_EXTENSION),
      list: async () => {
        // Refused here, because a host without the extension would turn the request away and never answer it.
        requireReady("liệt kê job");
        if (!extensions.has(JOBS_LIST_EXTENSION)) throw new Error(`widget runtime: host không mở ${JOBS_LIST_EXTENSION} cho frame này`);
        const result = await jobRequest({ op: "list" });
        if (result.status !== "ok") throw new Error(`${result.code ?? "JOB_REFUSED"}: ${result.message ?? "host refused the job request"}`);
        // Already checked against the bridge schema when the answer arrived, which bounds it to `JOB_LIST_LIMIT`.
        return (result.jobs ?? []).map((job) => freezeSnapshot(job));
      },
      subscribe: (ref, handler) => {
        requireReady("đăng ký theo dõi job");
        if (!extensions.has(JOBS_EXTENSION)) throw new Error(`widget runtime: host không mở ${JOBS_EXTENSION} cho frame này`);
        if (jobSubscriptions.size >= 4) throw new Error("JOB_BUSY: at most four job subscriptions are allowed per frame");
        const jobId = jobRefWireSchema.safeParse(ref);
        if (!jobId.success) throw new Error("widget runtime: không phải JobRef hợp lệ");
        const subscription: JobSubscription = { jobId: jobId.data, handler, polling: false, closed: false, failures: 0 };
        jobSubscriptions.add(subscription);
        void pollJobSubscription(subscription);
        return () => closeJobSubscription(subscription);
      },
    },
    lifecycle: {
      onMount: (handler) => mountHandlers.add(handler),
      canSuspend: () => extensions.has(SUSPEND_EXTENSION),
      onSuspend: (handler) => suspendHandlers.add(handler),
      onResume: (handler) => resumeHandlers.add(handler),
      onDispose: (handler) => disposeHandlers.add(handler),
    },
  };

  return {
    status: () => status,
    instanceId: () => instanceId,
    api: () => api,
  };
}

/**
 * The message a widget sends first.
 *
 * Typed by the parsed variant rather than `unknown`: the value crosses the bridge as a checked message, and a
 * helper that handed back `unknown` would push the parse back onto every caller.
 */
export function readyMessage(nonce: string): Extract<WidgetToHostMessage, { kind: "ready" }> {
  // `parse` returns the whole union; the variant is narrowed rather than asserted, so a schema change that
  // stopped producing a `ready` message would fail here instead of being cast away.
  const parsed = widgetToHostSchema.parse({ kind: "ready", nonce });
  if (parsed.kind !== "ready") throw new Error("expected a ready message from the bridge schema");
  return parsed;
}

type ArtifactResult = Extract<HostToWidgetMessage, { kind: "artifact-result" }>;
type JobResult = Extract<HostToWidgetMessage, { kind: "job-result" }>;
type TokenResult = Extract<HostToWidgetMessage, { kind: "token-result" }>;
interface JobSubscription {
  jobId: JobRef;
  handler: (job: JobSnapshot) => void;
  timer?: ReturnType<typeof setTimeout>;
  polling: boolean;
  closed: boolean;
  /** The last snapshot handed to the widget, so an unchanged read is not delivered again. */
  last?: string;
  /** Reads refused in a row; past `JOB_POLL.maxFailures` the subscription ends instead of retrying forever. */
  failures: number;
}

const JOB_POLL = Object.freeze({ intervalMs: 1000, maxFailures: 30 });
/** Refusals that will not change by asking again: the job is not this widget's, or the host does not offer jobs. */
const FINAL_JOB_REFUSALS = new Set(["JOB_NOT_FOUND", "EXTENSION_NOT_OFFERED"]);

/**
 * A proposed attachment name as the bridge carries it: reduced, never refused, so a name the widget got wrong still
 * attaches the file. An empty or blank one is left out, which lets the host name the file; a long one is cut by code
 * point, never through a character, to the bridge's bound. The host sanitizes whatever arrives.
 */
function boundedProposedName(name: unknown): string | undefined {
  if (typeof name !== "string" || name.trim() === "") return undefined;
  let kept = "";
  for (const character of name) {
    if (kept.length + character.length > ARTIFACT_BRIDGE_LIMITS.nameMaxChars) break;
    kept += character;
  }
  return kept.trim() === "" ? undefined : kept;
}

function isTerminalJob(status: JobSnapshot["status"]): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function artifactError(result: ArtifactResult): Error {
  const code = result.code ?? (result.status === "cancelled" ? "CANCELLED" : "ARTIFACT_REFUSED");
  return new Error(`${code}: ${result.message ?? "host từ chối yêu cầu artifact"}`);
}

/** Base64 without `Buffer`, which a widget running in a browser frame does not have. */
function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.byteLength; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
/** The validated message is a detached copy; freeze every nested value before handing it to widget code. */
function freezeSnapshot<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
  return value;
}
