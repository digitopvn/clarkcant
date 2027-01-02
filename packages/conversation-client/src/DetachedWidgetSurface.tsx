import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isCompositionOperation } from "@clarkcant/contracts";

import { compositionPictures, liveCompositionData } from "./composition/composition-view.ts";
import { MiniAppSurface, type MiniAppSurfaceProps, actionForIntent, actsOnWhatIsShown, composedImageRefs, isPartView, isQueuedIntent } from "./mini-app-surface.tsx";
import { useObjectUrls } from "./use-object-urls.ts";
import { detachedImageReader } from "./detached-image-reader.ts";
import { frameStateNotice, keepMountedFrame, toSurfaceViewFromLive } from "./DesktopSurfaces.tsx";
import { type IsolatedFrameLiveResponse, type LiveWidgetResponse, withFrameExpiry } from "./api.ts";
import { useT } from "./i18n/locale-context.tsx";
import type { AppearanceSnapshot } from "@clarkcant/contracts";
import { applyRelayedAppearance } from "./appearance.ts";
import {
  type DetachedFrameBridge,
  detachedArtifactFiles,
  detachedDevStatusClient,
  detachedFrameTransport,
  detachedJobTransport,
  detachedTokenTransport,
  frameHostCallbacks,
  frameJobBroker,
  frameTokenBroker,
  offersBrowserTokens,
  relayRefusalError,
} from "./frame-host-callbacks.ts";
import { answerForwardedPerforms } from "./frame-performs.ts";
import { type FrameSource, WidgetFrame } from "./WidgetFrame.tsx";
import { useWidgetArtifactHost } from "./widget-artifacts.tsx";
import { noLinkOpener, useWidgetLinkHost } from "./widget-links.tsx";
import { WidgetDevStatus } from "./widget-dev-status.tsx";
import { WidgetBoundary, WidgetFailed } from "./widget-boundary.tsx";
import { refusalReason } from "./node-view-refusal.ts";

/**
 * The detached widget window's document.
 *
 * This is the other half of the host's relay. The window holds no credential, so it cannot read a conversation,
 * cannot list one and cannot invoke anything itself — it asks the host, and the host performs the action with its
 * own token. The host supplies the initial composition, reads back the same instance after an uncertain write
 * and relays only images that instance uses. The renderer never needs a gateway address.
 */
type DetachedLive = Omit<LiveWidgetResponse, "conversationId">;
type ReadRefusal = { ok: false; refused?: string; code?: string };

/** What the detached preload exposes. Declared here so the window's reach is visible in one place. */
export interface DetachedBridge {
  bootstrap(): Promise<{
    ok: boolean;
    bootstrap?: { instanceRef: string; title: string; widgetKind: string; live: DetachedLive | IsolatedFrameLiveResponse; appearance?: AppearanceSnapshot };
    refused?: string;
  }>;
  compositionRead?(): Promise<{ ok: true; live: DetachedLive } | ReadRefusal>;
  imageRead?(imageRef: string): Promise<{ ok: true; bytes: Uint8Array; mimeType: string } | ReadRefusal>;
  intent(input: {
    instanceRef: string;
    actionBindingId: string;
    expectedRevision: number;
    input: Record<string, unknown>;
    invocationId?: string;
    framePress?: string;
  }): Promise<{ ok: boolean; result?: unknown; refused?: string; code?: string; details?: Record<string, unknown> }>;
  release(): Promise<{ ok: boolean }>;
  /** Asks the host for a window this tall. Absent on a shell that cannot fit its window. */
  resize?(height: number): Promise<unknown>;
  onAppearance?(listener: (snapshot: unknown) => void): () => void;
  /*
   * The relays a widget in its own frame needs. Optional in the type because a composition needs none of them; a window
   * asked to run a frame without them says it cannot rather than drawing a frame that cannot save.
   */
  frameRead?: DetachedFrameBridge["frameRead"];
  saveState?: DetachedFrameBridge["saveState"];
  publishSemantic?: DetachedFrameBridge["publishSemantic"];
  devSession?: DetachedFrameBridge["devSession"];
  artifacts?: DetachedFrameBridge["artifacts"];
  jobs?: DetachedFrameBridge["jobs"];
  tokens?: DetachedFrameBridge["tokens"];
  onPackagesChanged?: DetachedFrameBridge["onPackagesChanged"];
  onPerform?: DetachedFrameBridge["onPerform"];
  reportPerform?: DetachedFrameBridge["reportPerform"];
}

// The relay omits HTTP status. Only explicit refusals of the graph write establish that nothing changed.
const GRAPH_REFUSALS = new Set([
  "ACTION_UNBOUND", "ACTION_UNKNOWN", "BINDING_STALE", "INSTANCE_UNKNOWN", "INVALID_INPUT", "INVALID_SCHEMA",
  "INVOCATION_KEY_REUSED", "NOT_AUTHORIZED", "POLICY_REFUSED", "REVISION_MISMATCH", "STATE_CONFLICT",
  "TURN_IN_PROGRESS", "UNSUPPORTED_ACTION",
]);

/** Losing the bridge can throw while starting a call or reject after the host already sent it. */
async function relayAnswer<T>(send: () => Promise<T> | undefined): Promise<T | undefined> {
  try {
    return await send();
  } catch {
    return undefined;
  }
}

/** The bridge, when it carries every relay a frame needs. */
function frameBridge(bridge: DetachedBridge): DetachedFrameBridge | undefined {
  const { frameRead, saveState, publishSemantic, devSession, artifacts, jobs, tokens, onPackagesChanged, onPerform, reportPerform } = bridge;
  if (
    frameRead === undefined ||
    saveState === undefined ||
    publishSemantic === undefined ||
    devSession === undefined ||
    artifacts === undefined ||
    jobs === undefined ||
    tokens === undefined
  ) {
    return undefined;
  }
  return {
    frameRead: () => frameRead(),
    saveState: (write) => saveState(write),
    publishSemantic: (input) => publishSemantic(input),
    devSession: () => devSession(),
    artifacts,
    jobs,
    tokens,
    ...(onPackagesChanged === undefined ? {} : { onPackagesChanged: (listener: () => void) => onPackagesChanged(listener) }),
    // Both or neither: a window told of performs it cannot report would leave the node waiting on each one.
    ...(onPerform === undefined || reportPerform === undefined
      ? {}
      : { onPerform: (listener: (push: unknown) => void) => onPerform(listener), reportPerform: (answer) => reportPerform(answer) }),
    intent: async (input) => {
      const answer = await bridge.intent(input);
      return answer.ok ? { ok: true, result: answer.result } : { ok: false, refused: answer.refused, code: answer.code, details: answer.details };
    },
  };
}

/** How often a frame whose bindings call a service re-reads on a desktop that cannot say when something changed. */
const SERVICE_AVAILABILITY_MS = 5_000;

/**
 * A widget in its own frame, run in the detached window.
 *
 * The same `WidgetFrame` the conversation mounts, with the same sandbox and the same session; only the transport
 * differs. Every read, state write, publish and press is a relay the host performs with its own credential against the
 * instance it opened this window for, and the window never names either id. The first read happens here rather than
 * reusing the bootstrap's URL: each read carries a fresh grant, and the one the conversation held was minted for it.
 */
function DetachedFrame({ bridge, instanceRef, title }: { bridge: DetachedBridge; instanceRef: string; title: string }): ReactElement {
  const t = useT();
  const relays = useMemo(() => frameBridge(bridge), [bridge]);
  const [live, setLive] = useState<IsolatedFrameLiveResponse | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  const read = useCallback(async (): Promise<IsolatedFrameLiveResponse> => {
    if (relays === undefined) throw new Error(t("widgets.detached.isolatedFrame"));
    const sentAt = Date.now();
    const answer = await relays.frameRead();
    if (!answer.ok) throw relayRefusalError(answer);
    if (answer.live === undefined) throw relayRefusalError({ ok: false, code: "MALFORMED_RESPONSE", refused: "the host answered without the widget" });
    return withFrameExpiry(answer.live, sentAt);
  }, [relays, t]);

  /** Re-reads the widget, keeping the mounted frame's URL while its document is the same (`keepMountedFrame`). */
  const merge = useCallback((fresh: IsolatedFrameLiveResponse): void => {
    setLive((previous) => {
      const kept = keepMountedFrame(previous, fresh);
      return kept.kind === "isolated-frame" ? kept : fresh;
    });
  }, []);

  const load = useCallback(async (): Promise<void> => {
    try {
      merge(await read());
      setProblem(undefined);
    } catch (cause) {
      setProblem(refusalReason(cause));
    }
  }, [merge, read]);

  useEffect(() => {
    void load();
  }, [load]);

  // Told by the desktop when a package was installed, updated or removed, or the node says a service came or went:
  // re-read, so a new build loads, a removed one says so and a stopped service is not offered.
  useEffect(() => relays?.onPackagesChanged?.(() => void load()), [relays, load]);

  // Clark's performs for this widget, pushed by the host: asked of the frame this window mounts, and reported back.
  useEffect(() => {
    const onPerform = relays?.onPerform;
    const reportPerform = relays?.reportPerform;
    if (onPerform === undefined || reportPerform === undefined) return undefined;
    return answerForwardedPerforms({ instanceId: instanceRef, onPerform, reportPerform });
  }, [relays, instanceRef]);

  const watchesServices = live?.bindings.some((entry) => entry.available !== undefined) ?? false;
  useEffect(() => {
    if (!watchesServices || relays?.onPackagesChanged !== undefined) return;
    const timer = setInterval(() => void load(), SERVICE_AVAILABILITY_MS);
    return () => clearInterval(timer);
  }, [watchesServices, relays, load]);

  // A fresh URL when the frame has to load its document again after the old grant lapsed; it refreshes the view too.
  const renewUrl = useCallback(async (): Promise<FrameSource> => {
    const fresh = await read();
    merge(fresh);
    if (fresh.frame === null) throw new Error("the widget's package is no longer installed, so it has no frame to load");
    return { url: fresh.frame.url, urlExpiresAt: fresh.frame.urlExpiresAt };
  }, [merge, read]);

  return (
    <DetachedFrameView
      relays={relays}
      instanceRef={instanceRef}
      title={title}
      live={live}
      problem={problem}
      release={() => void bridge.release()}
      reload={() => void load()}
      renewUrl={renewUrl}
      {...(bridge.resize === undefined ? {} : { fit: (height: number) => void bridge.resize?.(height) })}
    />
  );
}

/**
 * What the detached window draws for a widget in its own frame, given what the relays answered.
 *
 * Kept apart from the reads so what is drawn for each answer can be checked without a window.
 */
export function DetachedFrameView({
  relays,
  instanceRef,
  title,
  live,
  problem,
  release,
  reload,
  renewUrl,
  fit,
}: {
  relays: DetachedFrameBridge | undefined;
  instanceRef: string;
  title: string;
  live: IsolatedFrameLiveResponse | undefined;
  problem: string | undefined;
  release: () => void;
  reload: () => void;
  renewUrl: () => Promise<FrameSource>;
  /** Asks the host for a window as tall as what is drawn here. */
  fit?: (height: number) => void;
}): ReactElement {
  const t = useT();
  const devClient = useMemo(() => (relays === undefined ? undefined : detachedDevStatusClient(relays)), [relays]);
  const main = useRef<HTMLElement>(null);

  const reattach = (
    <button type="button" className="cc-action" data-detached-release="true" onClick={release}>
      {t("widgets.detached.reattach")}
    </button>
  );

  if (relays === undefined || (live === undefined && problem !== undefined)) {
    return (
      <main className="cc-card" data-detached-surface="true" data-detached-error="true">
        <h1 className="cc-card-title">{t("widgets.detached.cannotOpen")}</h1>
        <p className="cc-card-note">{problem ?? t("widgets.detached.isolatedFrame")}</p>
        {reattach}
      </main>
    );
  }
  if (live === undefined) {
    return (
      <main className="cc-card" data-detached-surface="true" data-detached-loading="true">
        <p className="cc-card-note">{t("widgets.detached.opening")}</p>
      </main>
    );
  }

  const frame = live.frame;
  return (
    <main ref={main} tabIndex={-1} className="cc-detached" data-detached-surface="true" data-detached-instance={instanceRef} data-detached-frame="true">
      <header className="cc-detached-head">
        <h1 className="cc-detached-title">{title}</h1>
        {reattach}
      </header>
      {/* A dev session's build status, without the developer's folder: the conversation still shows where it is. */}
      {live.development !== undefined && devClient !== undefined && (
        <WidgetDevStatus client={devClient} sessionId={live.development.sessionId} onRunningChange={reload} />
      )}
      {problem !== undefined && (
        <p className="cc-freshness" data-detached-notice="true" role="status">
          {problem}
        </p>
      )}
      {live.stateStatus.kind !== "writable" && (
        <p className="cc-freshness" data-live-notice="true" data-state-status={live.stateStatus.kind} role="status">
          {frameStateNotice(live.stateStatus, t)}
        </p>
      )}
      {frame === null ? (
        // The package went away while the window was open: what the widget said about itself is what is left.
        <p data-widget-text-fallback="true" style={{ margin: 0 }}>
          {live.textFallback ?? title}
        </p>
      ) : (
        <DetachedWidgetFrame
          relays={relays}
          instanceRef={instanceRef}
          title={title}
          live={live}
          frame={frame}
          reload={reload}
          renewUrl={renewUrl}
          focus={() => main.current?.focus()}
          {...(fit === undefined ? {} : {
            // After the frame has its new height on screen, so what is measured is what the window has to hold.
            resize: () => requestAnimationFrame(() => {
              const drawn = main.current?.getBoundingClientRect();
              if (drawn !== undefined) fit(Math.ceil(drawn.bottom + window.scrollY + Number.parseFloat(getComputedStyle(document.body).marginBottom || "0")));
            }),
          })}
        />
      )}
    </main>
  );
}

/**
 * The frame itself, with every broker the conversation's frame is given, each through the host's relays: files, jobs,
 * browser tokens. A pick or a save opens the OS dialog over this window; the panel asking the person first is drawn
 * here, beside the frame, as the conversation draws it. Clark's performs reach this frame too: the host pushes each one
 * to the window (`answerForwardedPerforms`), which asks the frame mounted here, by instance, as the conversation would.
 */
function DetachedWidgetFrame({
  relays,
  instanceRef,
  title,
  live,
  frame,
  reload,
  renewUrl,
  focus,
  resize,
}: {
  relays: DetachedFrameBridge;
  instanceRef: string;
  title: string;
  live: IsolatedFrameLiveResponse;
  frame: NonNullable<IsolatedFrameLiveResponse["frame"]>;
  reload: () => void;
  renewUrl: () => Promise<FrameSource>;
  focus: () => void;
  resize?: () => void;
}): ReactElement {
  const t = useT();
  const files = useMemo(() => detachedArtifactFiles(relays.artifacts), [relays]);
  // An attached file goes to the conversation's composer: the host hands it to the shell, never this window's.
  const artifactHost = useWidgetArtifactHost({ files, widgetTitle: title });
  // This window cannot open a link itself, so the person is shown the address to copy.
  const linkHost = useWidgetLinkHost({ instanceId: live.instanceId, widgetTitle: title, opener: noLinkOpener });
  const jobs = useMemo(() => frameJobBroker(detachedJobTransport(relays.jobs)), [relays]);
  const tokens = useMemo(() => frameTokenBroker(detachedTokenTransport(relays.tokens)), [relays]);
  return (
    <>
      <WidgetFrame
        instanceId={live.instanceId}
        url={frame.url}
        urlExpiresAt={frame.urlExpiresAt}
        renewUrl={renewUrl}
        // Without the actions it offers, the session refuses every perform the host forwards here.
        {...(frame.offeredActions === undefined ? {} : { offeredActions: frame.offeredActions })}
        title={title}
        props={live.props}
        state={live.state}
        stateRevision={live.stateRevision}
        ephemeralStateKeys={live.ephemeralStateKeys}
        {...frameHostCallbacks({
          transport: detachedFrameTransport(relays, instanceRef),
          bindings: live.bindings,
          t,
          // A refusal may be a service that stopped; re-reading shows why.
          onPressRefused: reload,
        })}
        contextBindings={live.bindings.flatMap((entry) =>
          entry.contextRefs !== undefined && entry.contextRefs.length > 0 ? [entry.actionBindingId] : [],
        )}
        pressFreeBindings={live.bindings.flatMap((entry) => (entry.usesPress === false ? [entry.actionBindingId] : []))}
        brokeredCapabilities={frame.grantedCapabilities}
        allowedOrigins={frame.allowedOrigins}
        knownActionBindings={live.bindings.map((entry) => entry.actionBindingId)}
        actionAvailability={live.bindings.flatMap((entry) =>
          entry.available === undefined
            ? []
            : [
                {
                  actionBindingId: entry.actionBindingId,
                  available: entry.available,
                  ...(entry.unavailableReason === undefined ? {} : { reason: entry.unavailableReason }),
                },
              ],
        )}
        revision={live.revision}
        chrome={{
          focus,
          resize: () => resize?.(),
          openExternal: linkHost.open,
        }}
        artifacts={artifactHost.broker}
        jobs={jobs}
        tokens={offersBrowserTokens(frame) ? tokens : undefined}
      />
      {artifactHost.chrome}
      {linkHost.chrome}
    </>
  );
}
export function DetachedWidgetSurface({ bridge }: { bridge: DetachedBridge }): ReactElement {
  const t = useT();
  const [loaded, setLoaded] = useState<
    { bridge: DetachedBridge; instanceRef: string; title: string; live: DetachedLive | IsolatedFrameLiveResponse } | undefined
  >(undefined);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    let receivedAppearance = false;
    setRefusal(undefined);
    const apply = (raw: unknown): void => {
      if (!cancelled && applyRelayedAppearance(raw)) receivedAppearance = true;
    };
    const unsubscribe = bridge.onAppearance?.(apply);
    void bridge.bootstrap().then((answer) => {
      if (cancelled) return;
      if (!answer.ok || answer.bootstrap === undefined) {
        // Named rather than blank: an empty window reads as a widget that failed to load, and the two are not the
        // same thing to whoever is looking at it.
        setRefusal(answer.refused ?? "the host did not send this instance");
        return;
      }
      if (answer.bootstrap.appearance !== undefined && !receivedAppearance) apply(answer.bootstrap.appearance);
      setLoaded({ ...answer.bootstrap, bridge });
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [bridge]);

  if (refusal !== undefined) {
    return (
      <main className="cc-card" data-detached-surface="true" data-detached-error="true">
        <h1 className="cc-card-title">{t("widgets.detached.cannotOpen")}</h1>
        <p className="cc-card-note">{refusal}</p>
      </main>
    );
  }
  if (loaded === undefined || loaded.bridge !== bridge) {
    // A window that is opening says so; it does not show an empty frame and call it loaded.
    return (
      <main className="cc-card" data-detached-surface="true" data-detached-loading="true">
        <p className="cc-card-note">{t("widgets.detached.opening")}</p>
      </main>
    );
  }

  // A widget that throws here would leave an empty window with no way back to the conversation.
  const guarded = (surface: ReactElement): ReactElement => (
    <WidgetBoundary
      resetKey={loaded}
      fallback={(again) => (
        <main className="cc-detached" data-detached-surface="true">
          <WidgetFailed
            instanceId={loaded.instanceRef}
            onRetry={again}
            onRemove={() => void bridge.release()}
            removeLabel={t("widgets.detached.reattach")}
          />
        </main>
      )}
    >
      {surface}
    </WidgetBoundary>
  );
  const live = loaded.live;
  if (live.kind === "isolated-frame") {
    return guarded(<DetachedFrame bridge={bridge} instanceRef={loaded.instanceRef} title={loaded.title} />);
  }
  if (live.spec?.instanceId !== loaded.instanceRef) {
    return (
      <main className="cc-card" data-detached-surface="true" data-detached-error="true">
        <h1 className="cc-card-title">{t("widgets.detached.cannotOpen")}</h1>
        <button type="button" className="cc-action" data-detached-release="true" onClick={() => void bridge.release()}>
          {t("widgets.detached.reattach")}
        </button>
      </main>
    );
  }
  return guarded(<DetachedComposition key={loaded.instanceRef} bridge={bridge} initial={live} title={loaded.title} />);
}

const PICTURE_AVAILABILITY_MS = 15_000;
/** An edit that can exchange a part: the page works out every other edit itself, and only the node can draw a new part. */
const drawnByTheNode = (intent: { action: string; input: Record<string, unknown> }): boolean =>
  isCompositionOperation(intent.action) && (intent.action === "data.edit" ? (intent.input.edit as { kind?: unknown } | undefined)?.kind === "part" : intent.action !== "data.propose" && intent.action !== "data.discard");
type ReadReason = "required" | "availability";

function DetachedComposition({ bridge, initial, title }: { bridge: DetachedBridge; initial: DetachedLive; title: string }): ReactElement {
  const t = useT();
  const instanceRef = initial.spec.instanceId;
  const [live, setLive] = useState(initial);
  const [graphReadThrough, setGraphReadThrough] = useState(0);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [readState, setReadState] = useState<"current" | "stale" | "blocked">("current");
  const failed = readState === "blocked";
  const readImage = useMemo(() => detachedImageReader(bridge), [bridge]);
  const refs = useMemo(
    () => failed ? [] : [...new Set([
      ...composedImageRefs(live.sections.filter((section) => live.availability[section.sectionId] === "live")),
      ...compositionPictures(liveCompositionData(live)),
    ])],
    [live, failed],
  );
  const imageUrl = useObjectUrls(readImage, refs);
  const [queue] = useState(() => ({
    chain: Promise.resolve(), submitted: 0, revision: initial.revision, latest: initial,
    // The revision whose content is on screen. A read that is not drawn yet and a change that was not kept move away from it.
    shown: initial.revision, pendingRead: undefined as ReadReason | undefined, blocked: false, closed: false,
    // Only adjust can write its pair of numeric keys. Track those acknowledgements between authoritative reads.
    acknowledged: { ...initial.semanticState?.values },
    invalidatedAt: new Map<string, number>(),
  }));
  useEffect(() => {
    queue.closed = false;
    return () => { queue.closed = true; };
  }, [queue]);

  const drawLatest = useCallback((through: number) => {
    queue.pendingRead = undefined;
    queue.shown = queue.latest.revision;
    setLive(queue.latest);
    setGraphReadThrough(through);
    setReadState("current");
  }, [queue]);

  // A lost reply may mean a committed write. Read before sending the next intent, never retry the old one.
  // A newer local pick may already be on screen. In that case use the revision now and draw only the final read.
  const refresh = useCallback(async (through: number, reason: ReadReason = "required"): Promise<void> => {
    const answer = await relayAnswer(() => bridge.compositionRead?.());
    if (queue.closed) return;
    const fresh = answer?.ok ? answer.live : undefined;
    if (
      fresh?.kind !== "composition" || fresh.spec?.instanceId !== instanceRef || fresh.compositionId !== initial.compositionId ||
      !Number.isSafeInteger(fresh.revision) || fresh.revision < queue.revision
    ) {
      // A missed poll leaves the last confirmed revision usable. The node still validates each queued press.
      // Only a failed reconciliation after a write must stop the queue until a manual read succeeds.
      if (reason === "availability" && queue.pendingRead !== "required") {
        queue.pendingRead = undefined;
        setReadState("stale");
        return;
      }
      queue.blocked = true;
      setReadState("blocked");
      return;
    }
    queue.blocked = false;
    queue.revision = fresh.revision;
    queue.latest = fresh;
    queue.acknowledged = { ...fresh.semanticState?.values };
    if (through !== queue.submitted) {
      // A poll interrupted by a confirmed press still only needs a poll. An uncertain write takes priority.
      if (queue.pendingRead !== "required") queue.pendingRead = reason;
      return;
    }
    drawLatest(through);
  }, [bridge, drawLatest, initial.compositionId, instanceRef, queue]);

  // Removing an import does not advance the widget revision. Read metadata only, sharing the action queue so a
  // focus or timer tick cannot race a write or restore an older choice. The host read budget refills once a second.
  // A surface with tables is read the same way: Clark can change them from the conversation while this window is open.
  const watchesPictures = (refs.length > 0 || live.data !== undefined) && bridge.compositionRead !== undefined;
  useEffect(() => {
    if (!watchesPictures) return;
    let checking = false;
    let lastRead = -Infinity;
    const check = () => {
      if (checking || performance.now() - lastRead < 1_000) return;
      checking = true;
      const through = queue.submitted;
      queue.chain = queue.chain.then(async () => {
        if (queue.closed || queue.blocked || through !== queue.submitted) return;
        lastRead = performance.now();
        await refresh(through, "availability");
      }).finally(() => { checking = false; });
    };
    window.addEventListener("focus", check);
    // Told by the desktop when the node says something changed; a desktop that cannot say is asked on a timer.
    const told = bridge.onPackagesChanged?.(check);
    const timer = told === undefined ? setInterval(check, PICTURE_AVAILABILITY_MS) : undefined;
    return () => {
      window.removeEventListener("focus", check);
      told?.();
      clearInterval(timer);
    };
  }, [bridge, queue, refresh, watchesPictures]);

  const send: NonNullable<MiniAppSurfaceProps["onIntent"]> = (intent, onSettled) => {
    const action = actionForIntent(live.spec.actions, intent);
    const pressed = !isQueuedIntent(intent.action);
    if (pressed) setBusy(true);
    setNotice(undefined);
    const submitted = ++queue.submitted;
    queue.chain = queue.chain.then(async () => {
      if (queue.closed || queue.blocked) {
        onSettled?.("refused");
        return;
      }
      const current = actionForIntent(queue.latest.spec.actions, intent);
      const adjustment = intent.adjustment;
      if (action === undefined || current?.actionBindingId !== action.actionBindingId || queue.latest.readOnly) {
        if (adjustment) queue.invalidatedAt.set(intent.sectionId, graphReadThrough);
        onSettled?.("refused");
        setNotice(t("widgets.detached.actionDetached"));
        await refresh(submitted);
        return;
      }
      // After a lost reply even an identical pair can belong to another writer. Only an acknowledged
      // edit or a newly displayed read can be the basis of a queued Undo. Other controls remain usable.
      if (adjustment && (queue.invalidatedAt.get(intent.sectionId) === graphReadThrough ||
          Object.entries(adjustment.before).some(([key, value]) => queue.acknowledged[key] !== value))) {
        queue.invalidatedAt.set(intent.sectionId, graphReadThrough);
        onSettled?.("refused");
        setNotice(t("widgets.detached.adjustmentChanged"));
        if (submitted === queue.submitted) {
          if (queue.latest.revision === queue.revision) drawLatest(submitted);
          else await refresh(submitted);
        }
        return;
      }
      if (actsOnWhatIsShown(intent.action) && queue.shown !== queue.revision) {
        onSettled?.("refused");
        setNotice(t("composition.step.outdated"));
        if (submitted === queue.submitted) await refresh(submitted);
        return;
      }
      const sentAt = queue.revision;
      const answer = await relayAnswer(() => bridge.intent({
        instanceRef,
        actionBindingId: action.actionBindingId,
        expectedRevision: sentAt,
        input: intent.input,
      }));
      const revision = (answer?.result as { revision?: unknown } | undefined)?.revision;
      if (answer?.ok && typeof revision === "number" && Number.isSafeInteger(revision) && revision >= queue.revision) {
        queue.revision = revision;
        if (queue.shown === sentAt) queue.shown = revision;
        if (adjustment) Object.assign(queue.acknowledged, adjustment.after);
        onSettled?.("accepted");
        if (isCompositionOperation(intent.action)) setNotice(undefined);
        // A part's view is read back too: a part that mounts again, as a tab does, draws what the node holds.
        const reason = queue.pendingRead ?? (drawnByTheNode(intent) || isPartView(intent.action) ? "availability" : undefined);
        if (reason && submitted === queue.submitted) await refresh(submitted, reason);
        return;
      }
      if (isCompositionOperation(intent.action)) queue.shown = -1;
      const refused = answer?.ok === false && GRAPH_REFUSALS.has(answer.code ?? "");
      if (adjustment) queue.invalidatedAt.set(intent.sectionId, graphReadThrough);
      const outdated = answer?.ok === false && answer.code === "REVISION_MISMATCH";
      onSettled?.(outdated ? "outdated" : refused ? "refused" : "unknown");
      // An edit of the tables says so itself, with what the person had written (`unkept-edits.ts`).
      if (!outdated || !("edit" in intent.input)) setNotice(refused ? answer.refused ?? t("widgets.detached.serverRefused") : t("widgets.detached.actionUnknown"));
      if (!queue.closed) await refresh(submitted);
    }).finally(() => {
      if (pressed) setBusy(false);
    });
  };

  return (
    <main className="cc-detached" data-detached-surface="true" data-detached-instance={instanceRef}>
      <header className="cc-detached-head">
        <h1 className="cc-detached-title">{title}</h1>
        {/*
          * Closing the window also releases the lease and returns the instance to the conversation.
          */}
        <button type="button" className="cc-action" data-detached-release="true" onClick={() => void bridge.release()}>
          {t("widgets.detached.reattach")}
        </button>
      </header>
      {notice !== undefined && (
        <p className="cc-freshness" data-detached-notice="true" role="status">
          {notice}
        </p>
      )}
      {readState === "stale" && (
        <p className="cc-freshness" data-detached-stale="true" role="status">
          {t("widgets.detached.checkFailed")}
        </p>
      )}
      {failed ? (
        <div data-detached-error="true">
          <p role="alert">{t("widgets.detached.refreshFailed")}</p>
          {bridge.compositionRead !== undefined && (
            <button type="button" className="cc-action" disabled={busy} onClick={() => {
              setBusy(true);
              queue.chain = queue.chain.then(() => refresh(queue.submitted)).finally(() => setBusy(false));
            }}>
              {t("surface.retry")}
            </button>
          )}
        </div>
      ) : (
        <MiniAppSurface
          view={toSurfaceViewFromLive(live, live.readOnly)}
          graphReadThrough={graphReadThrough}
          title={title}
          busy={busy}
          imageUrl={imageUrl}
          onIntent={send}
        />
      )}
    </main>
  );
}
