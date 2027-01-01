/**
 * Menu bar pieces for the desktop shell.
 *
 * A menu bar popover and a notification. Both are small, and both have one job that is easy to get
 * wrong: not overstating the state of the node behind them. The popover shows the same connection
 * state the app window does, and the notification trigger reports whether the host actually
 * supports notifications rather than assuming a desktop shell does.
 */

import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  type FrameStateStatus,
  type GatewayClient,
  GatewayError,
  type IsolatedFrameLiveResponse,
  type McpAppLiveResponse,
  type LiveWidgetResponse,
  type Timeline,
} from "./api.ts";
import { useLocale, useT } from "./i18n/locale-context.tsx";
import { DashboardTools } from "./dashboard/dashboard-tools.tsx";
import { liveActionRefusal, nodeDecidedRefusal, retryableFailure, refusalReason } from "./node-view-refusal.ts";
import { readStoredLocale } from "./i18n/locale.ts";
import { CATALOGS, type MessageKey } from "./i18n/messages.ts";
import { compositionPictures, liveCompositionData } from "./composition/composition-view.ts";
import { tableViewReporterFor } from "./table-view-reports.ts";
import { viewChanges } from "./canvas/view-changes.ts";
import { MiniAppSurface, type CompositeSurfaceView, actionForIntent, actsOnWhatIsShown, composedImageRefs, isQueuedIntent } from "./mini-app-surface.tsx";
import { McpAppFrame, mcpAppToolCaller } from "./McpAppFrame.tsx";
import { type FrameSource, WidgetFrame } from "./WidgetFrame.tsx";
import {
  frameHostCallbacks,
  frameJobBroker,
  frameTokenBroker,
  offersBrowserTokens,
  shellJobTransport,
  shellTokenTransport,
} from "./frame-host-callbacks.ts";
import { type DetachedPerformHandoff, markFrameDetached } from "./frame-performs.ts";
import { shellArtifactFiles, useWidgetArtifactHost } from "./widget-artifacts.tsx";
import { useWidgetLinkHost } from "./widget-links.tsx";
import { useWidgetPinHost } from "./widget-pin-request.tsx";
import { WidgetDevPreview } from "./widget-dev-preview.tsx";
import { WidgetDevStatus } from "./widget-dev-status.tsx";
import { type AppearanceSnapshot, type AttachmentRef, type WidgetPerformRequest, isCompositionOperation, randomUuid } from "@clarkcant/contracts";
import { readAppearanceSnapshot } from "./appearance.ts";
import { useImageUrls } from "./use-image-urls.ts";
import { offscreenPlayback } from "./offscreen-playback.ts";
import { pagePinnedRefresh } from "./pinned-refresh.ts";
import { type LiveLeaseRefresh, refreshLiveLease } from "./live-lease-refresh.ts";
import { useNodeEvents } from "./use-node-events.ts";

export interface MenuBarPopoverProps {
  nodeLabel: string;
  connection: "connecting" | "ready" | "offline";
  /** Tasks still running, so the popover is worth opening. */
  activeTaskCount: number;
  onOpenApp: () => void;
}

export function MenuBarPopover({
  nodeLabel,
  connection,
  activeTaskCount,
  onOpenApp,
}: MenuBarPopoverProps): ReactElement {
  // Read from the cached locale directly rather than `useT()`: this component holds no state and the package's
  // test suite calls it as a plain function with no React renderer, where a hook would throw on `useContext`.
  const t = (key: MessageKey): string => CATALOGS[readStoredLocale()][key];
  const stateText =
    connection === "ready" ? t("shell.status.ready") : connection === "connecting" ? t("shell.status.connecting") : t("shell.status.offline");
  return (
    <div className="cc-menubar" role="dialog" aria-label={t("shell.menubar.statusAria").replace("{nodeLabel}", nodeLabel)} data-connection={connection}>
      <div className="cc-menubar-head">
        {/* The same wording the app window uses. Two surfaces describing one node differently is
            how a user learns not to trust either of them. */}
        <span className="cc-dot" data-state={connection} aria-hidden="true" />
        <span>{stateText}</span>
      </div>
      <p className="cc-freshness" style={{ margin: 0 }} data-menu-task-count={activeTaskCount}>
        {activeTaskCount === 0 ? t("shell.menubar.noTasks") : t("shell.menubar.taskCount").replace("{count}", String(activeTaskCount))}
      </p>
      <button type="button" className="cc-action" onClick={onOpenApp}>
        {t("shell.menubar.openWindow")}
      </button>
    </div>
  );
}

export interface DesktopNotificationProps {
  title: string;
  body: string;
}

/**
 * Ask the host to raise a notification.
 *
 * `Notification` is absent in Electron's sandboxed renderer unless the host exposes it, so the
 * component reports that it could not rather than silently doing nothing. A notification that
 * never appears and never says why is indistinguishable from a bug in whatever was being
 * notified about.
 */
export function DesktopNotification({ title, body }: DesktopNotificationProps): ReactElement {
  const t = useT();
  const [outcome, setOutcome] = useState<"idle" | "sent" | "unsupported" | "denied">("idle");

  const send = useCallback(() => {
    const api = globalThis as { Notification?: typeof Notification };
    if (api.Notification === undefined) {
      setOutcome("unsupported");
      return;
    }
    if (api.Notification.permission === "denied") {
      setOutcome("denied");
      return;
    }
    void api.Notification.requestPermission().then((permission) => {
      if (permission !== "granted") {
        setOutcome("denied");
        return;
      }
      new api.Notification!(title, { body });
      setOutcome("sent");
    });
  }, [title, body]);

  return (
    <div className="cc-notification-trigger" data-notification-outcome={outcome}>
      <button type="button" className="cc-action" onClick={send}>
        {t("shell.notification.notifyMe")}
      </button>
      {outcome === "unsupported" && (
        <span className="cc-freshness" data-notification-unsupported="true">
          {t("shell.notification.unsupported")}
        </span>
      )}
      {outcome === "denied" && (
        <span className="cc-freshness" data-notification-denied="true">
          {t("shell.notification.denied")}
        </span>
      )}
      {outcome === "sent" && <span className="cc-freshness">{t("shell.notification.sent")}</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Pinned live surface
 * ------------------------------------------------------------------ */

export interface PinnedLiveSurfaceProps {
  client: GatewayClient;
  conversationId: string;
  instanceId: string;
  displayMode: "compact" | "expanded";
  title?: string | undefined;
  /** Called after any successful action, so the host can refresh its page. */
  onTimeline: (timeline: Timeline) => void;
  /**
   * Present when this surface can be dismissed.
   *
   * The host owns what closing means (collapsing a pin, restoring focus to whatever opened it), and
   * Escape is wired here because a keyboard user expects the expanded view to close from anywhere
   * inside it — not only while a particular control happens to have focus.
   */
  onClose?: (() => void) | undefined;
  /**
   * Changes when a spoken action has run elsewhere and this surface should re-read. A signal rather than a value,
   * because the surface's truth is the node's answer and nothing the caller could hand it.
   */
  refreshSignal?: number | undefined;
  /** The revision the conversation last heard of. Newer than the one drawn here when Clark changed the surface. */
  knownRevision?: number | undefined;
  /** A widget in this surface attached a finalized file: it goes into the composer for the person to send or remove. */
  onAttachArtifact?: ((attachment: AttachmentRef) => void) | undefined;
  /** The pin this view is the expanded one of. Only then can the person ask for it to be kept up to date. */
  pinId?: string | undefined;
  refreshPolicy?: string | undefined;
}

/** How long a claim is held before it is refreshed. Shorter than the server's lease on purpose. */
const CLAIM_REFRESH_MS = 30_000;
/**
 * How often a frame whose bindings call a package service re-reads whether they can run.
 *
 * A service can stop between two clicks, and a widget that learns it only when pressed shows a button that fails.
 * Only a frame with such a binding polls, and only while it is on screen.
 */
const SERVICE_AVAILABILITY_MS = 5_000;
/** How often a composed surface somebody else is changing is read again, while this screen only shows it. */
const FOLLOW_MS = 4_000;

/**
 * The new read, keeping the frame URL the surface already mounted when the document is the same.
 *
 * The URL carries a grant minted per read, so it differs every time; handing the new one to the frame would reload a
 * running widget — and lose its view state — merely because availability was re-read.
 *
 * The kept URL keeps its own expiry: the two describe one grant, and pairing the old URL with the new read's expiry
 * would call a lapsed grant fresh. A frame that has to load its document again after that expiry asks for a fresh URL
 * itself (`WidgetFrame`'s `renewUrl`).
 */
export function keepMountedFrame<Previous extends LiveRead, Next extends LiveRead>(previous: Previous | undefined, next: Next): Next {
  if (previous?.kind === "isolated-frame" && next.kind === "isolated-frame") {
    if (previous.frame === null || next.frame === null) return next;
    const frame = keptFrame(previous.frame, next.frame);
    return frame === next.frame ? next : { ...next, frame };
  }
  if (previous?.kind === "mcp-app" && next.kind === "mcp-app") {
    if (previous.frame === null || next.frame === null) return next;
    const frame = keptFrame(previous.frame, next.frame);
    return frame === next.frame ? next : { ...next, frame };
  }
  return next;
}

type LiveRead = LiveWidgetResponse | IsolatedFrameLiveResponse | McpAppLiveResponse;

/** The mounted frame's URL and expiry, while the new read names the same document. */
function keptFrame<Frame extends { url: string; urlExpiresInMs?: number; urlExpiresAt?: number; document?: string }>(
  previous: Frame,
  next: Frame,
): Frame {
  if (previous.document === undefined || previous.document !== next.document) return next;
  const { urlExpiresInMs: _nextIn, urlExpiresAt: _nextAt, ...rest } = next;
  return {
    ...rest,
    url: previous.url,
    ...(previous.urlExpiresInMs === undefined ? {} : { urlExpiresInMs: previous.urlExpiresInMs }),
    ...(previous.urlExpiresAt === undefined ? {} : { urlExpiresAt: previous.urlExpiresAt }),
  } as Frame;
}

/**
 * The live view of a pinned instance.
 *
 * This is the only place a user can act on a composed surface, and it holds the single owner token
 * while it is on screen. That is what the ownership model is for: the inline copy in the transcript
 * is history and stays read-only, so the same data is never editable from two places at once —
 * which is how a filter change in one tab silently rewrites what another tab is looking at.
 *
 * The claim is refreshed on a timer because a claim with no expiry is an orphan waiting to happen,
 * and released on unmount so the next surface does not have to wait for the lease to lapse.
 */
/**
 * What the desktop shell offers for detaching, when this build runs inside one.
 *
 * Read from the bridge rather than assumed: a browser has no bridge, and a browser has no second window to detach
 * into - so the control is absent there rather than present and failing. A control that looks usable before its
 * action exists is the thing this avoids.
 */
interface ShellDetachBridge {
  detachWidget(input: {
    conversationId: string;
    instanceId: string;
    title?: string;
    live: unknown;
    appearance?: AppearanceSnapshot | undefined;
  }): Promise<{ ok: boolean; refused?: string }>;
  /** Close the detached window, which hands the instance back. Optional for a shell built before it existed. */
  attachWidget?(): Promise<unknown>;
  onWidgetReattached?(callback: (payload: { instanceRef?: string }) => void): (() => void) | void;
  /** Has the detached window read its widget again. Absent on an older shell. */
  notifyPackagesChanged?(): Promise<unknown>;
  /**
   * Hand Clark's perform for the detached instance to the host, which pushes it to the window and reports what its frame
   * answered. Optional for a shell built before it existed; such a shell answers the perform as detached.
   */
  forwardWidgetPerform?(request: WidgetPerformRequest): Promise<DetachedPerformHandoff>;
}

function shellDetachBridge(): ShellDetachBridge | undefined {
  if (typeof window === "undefined") return undefined;
  /*
   * SAFETY: `clarkcant` is injected by the desktop preload through `contextBridge`, so it is a runtime fact with
   * no declared type. The assertion is narrow, and `detachWidget` is checked for being a function before anything
   * is called on it — a browser without the bridge returns `undefined` rather than a half-shaped object.
   */
  const candidate = (window as unknown as { clarkcant?: Record<string, unknown> }).clarkcant;
  if (candidate === undefined || typeof candidate["detachWidget"] !== "function") return undefined;
  /*
   * SAFETY: the check above is what makes this true — a value without a callable `detachWidget` has already
   * returned, so what is left is a bridge. `onWidgetReattached` is optional in the interface because a shell
   * built before this channel existed has no way to push the reattach event, and that is a missing feature
   * rather than a broken shape.
   */
  return candidate as unknown as ShellDetachBridge;
}

/**
 * Whether this read can be shown in a detached window.
 *
 * A composition can: the window draws it and relays each press to the host. A widget in its own frame can too, while it
 * has a frame: the window runs it, and the desktop host relays its reads, state writes, what it shows and its presses
 * with the host's own credential, which the window never holds. A frame whose package is gone (`frame: null`) has only
 * its text left, which the conversation already shows, so it is not offered. A kind added later stays in the
 * conversation until the window can draw it.
 */
export function canShowDetached(live: LiveRead | undefined): boolean {
  if (live?.kind === "composition") return true;
  return live?.kind === "isolated-frame" && live.frame !== null;
}

export function PinnedLiveSurface({
  client,
  conversationId,
  instanceId,
  displayMode,
  title,
  onTimeline,
  onClose,
  refreshSignal,
  knownRevision,
  onAttachArtifact,
  pinId,
  refreshPolicy,
}: PinnedLiveSurfaceProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  // When what is on screen was last read, for a view that says how fresh it is.
  const [readAt, setReadAt] = useState<number | undefined>(undefined);
  /*
   * Files for a widget in its own frame: requests the node answers against this instance's grant, and a pick or a save
   * the person answers in host chrome drawn beside the frame (`widget-artifacts.tsx`).
   */
  const artifactFiles = useMemo(() => shellArtifactFiles(client, conversationId, instanceId), [client, conversationId, instanceId]);
  const artifactHost = useWidgetArtifactHost({ files: artifactFiles, widgetTitle: title, onAttach: onAttachArtifact });
  // A link the frame asks to open waits for the person here, beside the frame.
  const linkHost = useWidgetLinkHost({ instanceId, widgetTitle: title });
  const pinHost = useWidgetPinHost({
    instanceId,
    widgetTitle: title,
    // The chat's expanded pin is the view with a way to close it: what stands there is pinned already.
    pinned: onClose !== undefined,
    pin: async () => {
      try {
        onTimeline((await client.pin(conversationId, instanceId, "expanded")).timeline);
      } catch (cause) {
        if (!(cause instanceof GatewayError) || cause.code !== "ALREADY_PINNED") throw cause;
      }
    },
  });
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [live, setLive] = useState<LiveRead | undefined>(undefined);
  const [ownership, setOwnership] = useState<"claiming" | "owner" | "elsewhere" | "error">("claiming");
  // Read by the periodic re-claim, whose callback outlives the render that created it.
  const ownershipNow = useRef(ownership);
  ownershipNow.current = ownership;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  /*
   * Whether the surface is near the viewport.
   *
   * Two things hang off this, and they are the same thing seen twice: a heavy surface is not mounted until it is
   * close, and an offscreen one does not keep a live subscription. The second is the one that matters — a pinned
   * surface left open in a tab nobody is looking at would otherwise keep claiming the lease and re-reading the
   * widget on a timer, which is work nobody asked for and a lease nobody is using.
   */
  const [inView, setInView] = useState(false);
  /*
   * The one exception to "offscreen means unmounted": a frame whose package was granted a profile with authorized
   * playback, and which the person chose, in host chrome, to keep running. Never the widget's own choice, never the
   * default, and shown while it runs out of view, with a Stop beside it.
   */
  const [keepPlaying, setKeepPlaying] = useState(false);
  const ownerToken = useRef<string>(randomUuid());
  /*
   * Whether this surface handed its instance to a detached window that is still open. While it is, the window holds
   * the lease and this surface does not refresh it; and if this surface goes away first (another conversation opened,
   * the pin closed), it closes the window, because nothing else would be left to take the instance back.
   */
  const detachedHere = useRef(false);
  /*
   * The same fact as `detachedHere`, for rendering: while the widget is in its own window this surface does not run a
   * second copy of its frame — two frames would write the same state from two places — and Clark's performs for it go
   * to the window through the host, which reports what the frame there answered.
   */
  const [detachedOpen, setDetachedOpen] = useState(false);
  // Counts the builds a dev session has put on screen, so what was read from a build is read again.
  const [devBuild, setDevBuild] = useState(0);
  useEffect(() => {
    if (!detachedOpen) return undefined;
    const forward = shellDetachBridge()?.forwardWidgetPerform;
    return markFrameDetached(instanceId, forward === undefined ? undefined : (request) => forward(request));
  }, [detachedOpen, instanceId]);
  /*
   * Whether this surface is between letting the lease go and hearing whether the detached window took it. The
   * periodic re-claim is paused for that stretch too: landing after the release, it would hold the widget again and
   * the window's own claim would be refused.
   */
  const handingOff = useRef(false);
  const leaseRefresh = useRef<LiveLeaseRefresh | undefined>(undefined);
  /*
   * Graph events go to the node one at a time, each against the revision the one before it produced, and the surface is
   * re-read once they have all landed. Sent together they would race for one revision; re-read after each, a query typed
   * on would flicker back through every value it passed on the way.
   */
  const graphQueue = useRef({ chain: Promise.resolve(), pending: 0, revision: -1, submitted: 0, lost: false });
  const [graphReadThrough, setGraphReadThrough] = useState(0);
  /*
   * A frame is started from the state in `live`, and afterwards keeps its own. So a read taken before the frame was
   * removed (out of view, or handed to its own window) is older than what it saved, and must not start the next one.
   */
  const frameReads = useRef(0);
  const frameWrite = useRef<Promise<unknown> | undefined>(undefined);
  const forgetFrameRead = useCallback((): void => {
    frameReads.current += 1;
    setLive((previous) => (previous?.kind === "isolated-frame" ? undefined : previous));
  }, []);
  const latestRevision = useRef(-1);
  if (live !== undefined && "revision" in live) latestRevision.current = live.revision;

  useEffect(() => {
    const element = panel.current;
    if (element === null) return;
    /*
     * `rootMargin` rather than a bare threshold: mounting exactly at the edge would make the surface appear only
     * once the user has already scrolled to it, which turns lazy mounting into a visible pop-in. A screen's worth of
     * margin means it is ready before it is looked at.
     */
    const observer = new IntersectionObserver(
      (entries) => {
        setInView(entries[0]?.isIntersecting ?? true);
      },
      { rootMargin: "400px 0px", threshold: 0 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  /** Re-reads the surface; answers whether the read succeeded, so a caller recovering from `error` knows it may. */
  const load = useCallback(async (): Promise<boolean> => {
    // A frame's write still on its way is part of what this read has to answer with.
    if (frameWrite.current !== undefined) await frameWrite.current;
    const reads = frameReads.current;
    const queue = graphQueue.current;
    const submitted = queue.pending === 0 ? queue.submitted : undefined;
    try {
      const resolved = await client.liveWidget(conversationId, instanceId);
      // A pick can arrive during the previous pick's refresh. The queue reads again after the last write,
      // so an earlier read must leave the newer choice and everything it filters on screen.
      if (submitted !== queue.submitted) return true;
      // Overtaken: the frame was removed while this was read, and what it saved last may be missing from it.
      if (reads !== frameReads.current && resolved.kind === "isolated-frame") return true;
      viewChanges.observeLive(conversationId, resolved);
      setLive((previous) => keepMountedFrame(previous, resolved));
      setReadAt(Date.now());
      setGraphReadThrough(submitted);
      queue.lost = false;
      return true;
    } catch (cause) {
      if (submitted !== queue.submitted) return false;
      setNotice(liveActionRefusal(cause, t));
      setOwnership("error");
      return false;
    }
  }, [client, conversationId, instanceId, t]);

  /*
   * A fresh URL for the mounted frame, when it has to load its document after the old URL's grant lapsed.
   *
   * The answer also refreshes the surface, through the same merge as any re-read — so a document that changed in the
   * meantime is mounted as the new document it is. A failure is the frame's to show, next to it: the surface itself is
   * still the owner and still readable.
   */
  const renewFrameUrl = useCallback(async (): Promise<FrameSource> => {
    const fresh = await client.liveWidget(conversationId, instanceId);
    setLive((previous) => keepMountedFrame(previous, fresh));
    if (fresh.kind === "composition" || fresh.frame === null) throw new Error("");
    return { url: client.nodeUrl(fresh.frame.url), urlExpiresAt: fresh.frame.urlExpiresAt };
  }, [client, conversationId, instanceId]);

  // Taken back by words rather than by a press here: read what the node holds now.
  useEffect(() => viewChanges.watch(instanceId, () => void load()), [instanceId, load]);

  // Skipped on the first render on purpose: the claim effect already reads the surface, and a second read of the
  // same revision would be noise. Only a change means a spoken action landed.
  const lastRefresh = useRef(refreshSignal ?? 0);
  useEffect(() => {
    const signal = refreshSignal ?? 0;
    if (signal === lastRefresh.current) return;
    lastRefresh.current = signal;
    void load();
  }, [refreshSignal, load]);

  const composition = live?.kind === "composition";
  useEffect(() => {
    // Edits still on their way are read back by the queue itself, once the last one has landed.
    if (composition && knownRevision !== undefined && knownRevision > latestRevision.current && graphQueue.current.pending === 0) void load();
  }, [composition, knownRevision, load]);

  const { playbackAllowed, playingOffscreen, active } = offscreenPlayback({
    inView,
    keepPlaying,
    isolatedFrame: live?.kind === "isolated-frame",
    offscreen: live?.kind === "isolated-frame" ? live.frame?.offscreen : undefined,
  });

  useEffect(() => {
    /*
     * Offscreen means no subscription. The cleanup below releases the lease and clears the timer, so leaving the
     * viewport suspends the surface the same way unmounting it does — and returning re-claims with the *same* owner
     * token, which is the same owner rather than a second one.
     */
    if (!active) {
      // The cleanup below released the lease, so the surface must stop saying it holds the live view. Saying
      // "owner" while holding nothing is the exact claim this component exists to avoid making.
      setOwnership("claiming");
      forgetFrameRead();
      return;
    }
    let cancelled = false;
    const claim = async (): Promise<void> => {
      try {
        await client.claimLiveOwner(conversationId, instanceId, {
          ownerToken: ownerToken.current,
          surface: "pin",
          leaseMs: CLAIM_REFRESH_MS * 3,
        });
        if (!cancelled) setOwnership("owner");
      } catch (cause) {
        if (cancelled) return;
        // Refused means another surface holds it. This one still renders, read-only, and says so.
        setOwnership("elsewhere");
        setNotice(
          cause instanceof GatewayError && cause.code === "ALREADY_OWNED"
            ? t("shell.live.ownedElsewhere")
            : liveActionRefusal(cause, t),
        );
      }
      await load();
    };

    void claim();
    const ownedElsewhere = t("shell.live.ownedElsewhere");
    const refresh = refreshLiveLease({
      claim: () =>
        client.claimLiveOwner(conversationId, instanceId, {
          ownerToken: ownerToken.current,
          surface: "pin",
          leaseMs: CLAIM_REFRESH_MS * 3,
        }),
      // Handing off to, or held by, a detached window: re-claiming here would take the widget out from under it.
      paused: () => handingOff.current || detachedHere.current,
      onOwner: () => {
        if (cancelled) return;
        if (ownershipNow.current !== "error") {
          // What was on screen while another surface held it may be older than what that one left behind.
          if (ownershipNow.current === "elsewhere") void load();
          setOwnership("owner");
          setNotice((current) => (current === ownedElsewhere ? undefined : current));
          return;
        }
        /*
         * Holding the lease does not make a widget the surface could not read readable, so a surface in error reads it
         * again first, and becomes the owner — with the error notice gone — only once that read succeeds. Without this
         * one failed read left the widget read-only until the surface was mounted again.
         */
        void load().then((read) => {
          if (!read || cancelled || handingOff.current || detachedHere.current) return;
          setOwnership("owner");
          setNotice(undefined);
        });
      },
      refreshMs: CLAIM_REFRESH_MS,
    });
    leaseRefresh.current = refresh;
    /*
     * A page that is reloaded or closed runs no cleanup, and its lease would keep the same person out of their own view
     * until it lapsed. One brought back by the browser as it was takes the lease up again.
     */
    const leave = (): void => void client.releaseLiveOwner(conversationId, instanceId, ownerToken.current, { keepalive: true }).catch(() => undefined);
    const returned = (event: PageTransitionEvent): void => { if (event.persisted) void claim(); };
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", returned);

    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", returned);
      refresh.stop();
      if (leaseRefresh.current === refresh) leaseRefresh.current = undefined;
      // Best effort: the lease is what makes a failed release recoverable.
      void client.releaseLiveOwner(conversationId, instanceId, ownerToken.current).catch(() => undefined);
    };
  }, [client, conversationId, instanceId, active, load, forgetFrameRead]);

  // A surface that could not be read while the node was away is read as soon as it answers, not at the next re-claim.
  useEffect(
    () => client.onReconnect(() => { if (ownershipNow.current === "error") leaseRefresh.current?.now(); }),
    [client],
  );

  // An app is re-read too: after its package is updated or removed, or its service stops, it is not left running.
  const watchesServices =
    active && (live?.kind === "mcp-app" || (live?.kind === "isolated-frame" && live.bindings.some((entry) => entry.available !== undefined)));
  useNodeEvents(client, {
    topics: ["readiness.changed"],
    enabled: watchesServices,
    readOnStart: false,
    fallbackMs: SERVICE_AVAILABILITY_MS,
    load: () => load(),
  });

  // A screen that only reads a surface's rows reads them again when the node says a conversation's records changed.
  const follows = active && ownership === "elsewhere" && live?.kind === "composition" && live.data !== undefined;
  useNodeEvents(client, {
    topics: ["conversation.updated"],
    accepts: (event) => event.conversationId === undefined || event.conversationId === conversationId,
    enabled: follows,
    fallbackMs: FOLLOW_MS,
    load: async () => {
      if (!(await load())) throw new Error("the surface could not be read");
    },
  });

  /*
   * The detached window holds no token, so it cannot follow the node itself: this surface, which is mounted for as long
   * as the window is open, tells it through the desktop when something it draws may have changed. A frame draws whether
   * its services are there; a composition also draws records a conversation can change. Followed while this window is
   * hidden, since the detached one may be the only one on screen.
   */
  useNodeEvents(client, {
    topics: live?.kind === "composition" ? ["readiness.changed", "conversation.updated"] : ["readiness.changed"],
    enabled: detachedOpen,
    readOnStart: false,
    whileHidden: () => true,
    load: () => void shellDetachBridge()?.notifyPackagesChanged?.().catch(() => undefined),
  });

  /*
   * A pinned view the person asked to have checked reads itself again while it is on screen, at most as often as the
   * node allows. Only a composed surface with a part drawn from records that change: a frame keeps its own state, and
   * stated data says the same however often it is read, so neither is offered the choice.
   */
  const refreshable = live?.kind === "composition" && live.followsRecords;
  const keptUpToDate = active && refreshable && refreshPolicy === "bounded-interval";
  useEffect(() => {
    if (!keptUpToDate || pinId === undefined) return undefined;
    return pagePinnedRefresh(() => client.refreshPin(conversationId, pinId), load);
  }, [keptUpToDate, client, conversationId, pinId, load]);

  /*
   * Escape closes the expanded view, from anywhere inside it.
   *
   * On `window` rather than on the panel because the panel is not modal: focus can be sitting on a
   * control the surface drew, and a listener scoped to the container would miss Escape after a click
   * that moved focus into an iframe-like subtree. The handler is only attached when the host offered
   * a way to close, so a compact pin never swallows the key.
   */
  useEffect(() => {
    if (onClose === undefined) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      // A press somebody has already taken, such as the canvas beside the chat to leave a note, is not meant for this.
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  /*
   * Focus moves to the close control when the expanded view appears.
   *
   * Otherwise a keyboard user who opened it is left at the trigger, one Tab away from content they
   * cannot see the shape of, and Escape would be undiscoverable. It is the same reason a dialog takes
   * focus when it opens — without the modal part, because this view is inline.
   */
  useEffect(() => {
    if (displayMode !== "expanded") return;
    closeButton.current?.focus();
  }, [displayMode]);

  /* Imported images are fetched through the authenticated client, not linked to directly. */
  // Only a composition has sections to look through; a frame's pictures are its own document's business.
  const imageRefs = useMemo(
    () => (live?.kind === "composition" ? [...new Set([...composedImageRefs(live.sections), ...compositionPictures(liveCompositionData(live))])] : []),
    [live],
  );

  const imageUrl = useImageUrls(client, imageRefs);

  const readOnly = ownership !== "owner";

  /**
   * Hand this instance to its own window.
   *
   * The lease is released *before* the host claims it, and that order is the whole handoff: the node refuses a
   * second owner, so a shell that asked for a detached window while still holding the lease would have its own
   * request refused, and the instance would stay here with a window that never opened. Letting go and handing over
   * are the same act.
   *
   * If the window does not open, the lease is taken back rather than left in nobody's hands.
   */
  const detach = useCallback(async (): Promise<void> => {
    const bridge = shellDetachBridge();
    if (bridge === undefined || !canShowDetached(live) || handingOff.current) return;
    handingOff.current = true;
    try {
      // A re-claim already on its way would land after the release below and hold the widget again. Bounded, so a
      // node that never answers does not leave Detach waiting with nothing on screen.
      await leaseRefresh.current?.settled();
      try {
        await client.releaseLiveOwner(conversationId, instanceId, ownerToken.current);
      } catch (cause) {
        setNotice(refusalReason(cause));
        return;
      }
      /*
       * A bridge call that throws (the window closed while it was loading, the page failed to load) is a window that did
       * not open, said the same way as a refusal: the person is told, and the lease is taken back.
       */
      let answer: { ok: boolean; refused?: string };
      try {
        answer = await bridge.detachWidget({
          conversationId,
          instanceId,
          ...(title === undefined ? {} : { title }),
          live,
          appearance: readAppearanceSnapshot(),
        });
      } catch (cause) {
        answer = { ok: false, ...(cause instanceof Error && cause.message !== "" ? { refused: cause.message } : {}) };
      }
      if (!answer.ok) {
        setNotice(answer.refused ?? t("shell.live.detachFailed"));
        await client
          .claimLiveOwner(conversationId, instanceId, {
            ownerToken: ownerToken.current,
            surface: "pin",
            leaseMs: CLAIM_REFRESH_MS * 3,
          })
          .then(() => setOwnership("owner"))
          .catch(() => undefined);
        return;
      }
      detachedHere.current = true;
      setDetachedOpen(true);
      // Nothing plays here while the frame runs in its own window, so no "still playing" chrome is left behind.
      setKeepPlaying(false);
      setOwnership("elsewhere");
      setNotice(t("shell.live.detachedOpen"));
    } finally {
      handingOff.current = false;
    }
  }, [client, conversationId, instanceId, live, title, t]);

  /*
   * Taking the instance back when its window closes.
   *
   * The claim is re-made rather than assumed: the host released the lease on the way out, so this surface holds
   * nothing until it asks again - and a surface that said "owner" without asking would be claiming a lease nobody
   * granted.
   */
  useEffect(() => {
    const bridge = shellDetachBridge();
    if (bridge?.onWidgetReattached === undefined) return;
    // A shell older than the unsubscribe returns nothing; there is nothing to remove then.
    const unsubscribe = bridge.onWidgetReattached(() => {
      detachedHere.current = false;
      // The window's frame saved its own state: this one starts from a read taken after it.
      forgetFrameRead();
      setDetachedOpen(false);
      void client
        .claimLiveOwner(conversationId, instanceId, {
          ownerToken: ownerToken.current,
          surface: "pin",
          leaseMs: CLAIM_REFRESH_MS * 3,
        })
        .then(() => {
          setOwnership("owner");
          setNotice(undefined);
          return load();
        })
        .catch(() => {
          setOwnership("elsewhere");
          return load();
        });
    });
    return typeof unsubscribe === "function" ? unsubscribe : undefined;
  }, [client, conversationId, instanceId, load, forgetFrameRead]);

  /*
   * Leaving with the widget still detached closes its window.
   *
   * The window is a view this surface opened, and this surface is the one listening to take the instance back. Once it
   * is gone - another conversation opened, the pin closed - a window left open would hold the lease with nobody to hand
   * it back to. Closing it releases the lease; the conversation shows the widget again when it is next opened.
   */
  useEffect(
    () => () => {
      if (!detachedHere.current) return;
      detachedHere.current = false;
      void shellDetachBridge()?.attachWidget?.().catch(() => undefined);
    },
    [],
  );

  const detachAvailable = shellDetachBridge() !== undefined && canShowDetached(live);

  const head =
    onClose === undefined ? undefined : (
      <div className="cc-live-head">
        {/* Named, so the open view says which widget it is rather than starting with a bare Close. */}
        {title !== undefined && <span className="cc-live-title">{title}</span>}
        {/*
          Offered only to the surface holding the lease, only where a second window exists to detach into, and only
          for a widget that window can run (`canShowDetached`). A button that could not hand the instance over would
          be a control whose action does not exist.
        */}
        {detachAvailable && ownership === "owner" && (
          <button
            type="button"
            className="cc-action"
            data-detach-widget="true"
            aria-label={t("shell.live.detachAria")}
            onClick={() => void detach()}
          >
            {t("shell.live.detachLabel")}
          </button>
        )}
        <button
          ref={closeButton}
          type="button"
          className="cc-action"
          data-close-live="true"
          aria-label={t("shell.live.closeAria")}
          onClick={onClose}
        >
          {t("shell.live.closeLabel")}
        </button>
      </div>
    );

  /*
   * Offscreen means unmounted. Not polling while still rendering the surface would leave the heavy part on screen
   * doing nothing — and the point of both items is that a surface nobody is looking at costs nothing.
   */
  if (live === undefined || !active) {
    return (
      <div
        ref={panel}
        className="cc-live-surface"
        data-live-instance={instanceId}
        data-ownership={ownership}
        data-display-mode={displayMode}
        data-lazy={inView ? "false" : "true"}
        role={displayMode === "expanded" ? "region" : undefined}
        aria-label={displayMode === "expanded" ? t("shell.live.expandedAria").replace("{title}", title ?? instanceId) : undefined}
      >
        {/* The close control is here in the loading state as well: a surface that is still opening is
            exactly when a keyboard user wants to be able to back out. */}
        {head}
        {/*
          Two different waits, said differently. "Chưa hiển thị" is the lazy state and it names what is missing
          rather than looking like a failure; a reader who cannot see the surface still gets the title, so the
          placeholder is a text alternative rather than an empty box.
        */}
        <p className="cc-freshness" data-live-waiting={inView ? "opening" : "offscreen"} style={{ margin: 0 }}>
          {notice ??
            (inView
              ? t("shell.live.opening")
              : t("shell.live.notVisible").replace("{title}", title === undefined ? "" : `: ${title}`))}
        </p>
      </div>
    );
  }

  /*
   * A widget that runs in its own frame is mounted, not drawn.
   *
   * The branch is here rather than in a caller because this component is what owns the surface's lifecycle — the
   * claim, the lazy mount, the release — and both shapes want exactly that. What differs is only what goes in the
   * body.
   */
  /*
   * A tool's own MCP app. Its document and what it may call come from the node; a call is a press of a binding the node
   * compiled for this view, through the same route as any other press.
   */
  if (live.kind === "mcp-app") {
    const { frame, app, tools } = live;
    return (
      <div
        ref={panel}
        className="cc-live-surface"
        data-live-instance={instanceId}
        data-ownership={ownership}
        data-display-mode={displayMode}
        data-lazy="false"
        role={displayMode === "expanded" ? "region" : undefined}
        aria-label={displayMode === "expanded" ? t("shell.live.expandedAria").replace("{title}", title ?? instanceId) : undefined}
      >
        {head}
        <p className="cc-freshness" data-app-package="true" style={{ margin: "0 0 var(--cc-space-xs)", overflowWrap: "anywhere" }}>
          {t("mcpApp.package")
            .replace("{name}", live.package.name ?? live.package.id)
            .replace("{id}", live.package.version === undefined ? live.package.id : `${live.package.id} ${live.package.version}`)}
          {live.package.source !== undefined && ` · ${t("mcpApp.source").replace("{source}", live.package.source)}`}
        </p>
        {notice !== undefined && (
          <p className="cc-freshness" data-live-notice="true" style={{ margin: "0 0 var(--cc-space-xs)" }}>
            {notice}
          </p>
        )}
        {frame !== null && linkHost.chrome}
        {frame === null || app === undefined || tools === undefined ? (
          <>
            <p className="cc-freshness" data-live-notice="true" role="status">
              {t("mcpApp.gone")}
            </p>
            <p data-widget-text-fallback="true" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
              {live.textFallback}
            </p>
          </>
        ) : (
          <McpAppFrame
            key={live.instanceId}
            instanceId={live.instanceId}
            url={client.nodeUrl(frame.url)}
            urlExpiresAt={frame.urlExpiresAt}
            renewUrl={renewFrameUrl}
            title={title ?? live.title}
            app={app}
            tools={tools}
            callTool={mcpAppToolCaller({
              tools,
              invoke: (binding, args, framePress) =>
                client.invokeAction(conversationId, instanceId, {
                  actionBindingId: binding.actionBindingId,
                  expectedRevision: live.revision,
                  expectedBindingDigest: binding.bindingDigest,
                  input: args,
                  invocationId: randomUuid(),
                  ...(framePress === undefined ? {} : { framePress }),
                }),
              t,
              onTimeline,
              // A refusal may be the service having stopped; re-reading says so.
              onRefused: () => void load(),
            })}
            openExternal={linkHost.open}
          />
        )}
      </div>
    );
  }

  if (live.kind === "isolated-frame") {
    const frame = live.frame;
    const development = live.development;
    const withDevPreview = (mounted: ReactElement): ReactElement =>
      development === undefined || frame === null ? (
        mounted
      ) : (
        <WidgetDevPreview
          client={client}
          sessionId={development.sessionId}
          build={devBuild}
          renderFixture={(fixture) => (
            // A copy of the running build with stand-in props: no state is kept, no action, file, job or token is offered.
            <WidgetFrame
              preview
              instanceId={live.instanceId}
              url={client.nodeUrl(frame.url)}
              urlExpiresAt={frame.urlExpiresAt}
              renewUrl={renewFrameUrl}
              title={t("shell.dev.previewTitle").replace("{title}", title ?? instanceId).replace("{name}", fixture.id)}
              props={fixture.props}
              brokeredCapabilities={[]}
              allowedOrigins={frame.allowedOrigins}
              knownActionBindings={[]}
              invokeAction={() => Promise.resolve({ status: "refused" as const, message: t("shell.dev.previewRefused") })}
              revision={live.revision}
              chrome={{ focus: () => panel.current?.focus(), resize: () => undefined, openExternal: linkHost.open }}
            />
          )}
        >
          {mounted}
        </WidgetDevPreview>
      );
    return (
      <div
        ref={panel}
        className="cc-live-surface"
        data-live-instance={instanceId}
        data-ownership={ownership}
        data-display-mode={displayMode}
        data-lazy={inView ? "false" : "true"}
        role={displayMode === "expanded" ? "region" : undefined}
        aria-label={displayMode === "expanded" ? t("shell.live.expandedAria").replace("{title}", title ?? instanceId) : undefined}
      >
        {head}
        {/*
          A widget dev session's build: which one is on screen and why it is not the newest, drawn by the host. A new
          running build re-reads this surface, which remounts only the frame.
        */}
        {live.development !== undefined && (
          <WidgetDevStatus
            client={client}
            sessionId={live.development.sessionId}
            onRunningChange={() => {
              setDevBuild((count) => count + 1);
              void load();
            }}
          />
        )}
        {playbackAllowed && frame !== null && !detachedOpen && (
          <button
            type="button"
            className="cc-icon-btn"
            style={{ width: "auto", padding: "0 var(--cc-space-sm)" }}
            data-keep-playing={keepPlaying ? "true" : "false"}
            aria-pressed={keepPlaying}
            aria-label={t("shell.live.keepPlayingAria")}
            onClick={() => setKeepPlaying((value) => !value)}
          >
            {t("shell.live.keepPlaying")}
          </button>
        )}
        {/*
          Host chrome, pinned to the viewport, while the frame runs out of view: what is still running and the way to
          stop it. The frame cannot draw or remove this.
        */}
        {playingOffscreen && (
          <div
            className="cc-freshness"
            role="status"
            data-offscreen-playing={instanceId}
            style={{
              position: "fixed",
              // A layout that stands something at that edge says how far in to stand.
              insetInlineEnd: "calc(var(--cc-notice-inset-end, 0px) + var(--cc-space-md) + var(--cc-safe-right))",
              insetBlockEnd: "calc(var(--cc-space-md) + var(--cc-safe-bottom))",
              zIndex: 20,
              display: "flex",
              gap: "var(--cc-space-sm)",
              alignItems: "center",
              margin: 0,
              padding: "var(--cc-space-xs) var(--cc-space-sm)",
              background: "var(--cc-canvas)",
              border: "1px solid var(--cc-border)",
              borderRadius: "var(--cc-radius-card)",
            }}
          >
            <span>{t("shell.live.playingOffscreen").replace("{title}", title ?? instanceId)}</span>
            <button
              type="button"
              className="cc-icon-btn"
              style={{ width: "auto", padding: "0 var(--cc-space-sm)" }}
              data-stop-offscreen-playing={instanceId}
              aria-label={t("shell.live.stopPlayingAria").replace("{title}", title ?? instanceId)}
              onClick={() => setKeepPlaying(false)}
            >
              {t("shell.live.stopPlaying")}
            </button>
          </div>
        )}
        {live.stateStatus.kind !== "writable" && (
          <p className="cc-freshness" data-live-notice="true" data-state-status={live.stateStatus.kind} role="status">
            {frameStateNotice(live.stateStatus, t)}
          </p>
        )}
        {/*
          A capability that was granted but cannot run yet is said plainly, so a missing feature reads as "not
          connected" and not as a broken widget. Which capability, and the node's reason, sit behind a disclosure:
          capability refs are not default-surface vocabulary.
        */}
        {frame !== null && (frame.unavailableCapabilities?.length ?? 0) > 0 && (
          <div className="cc-freshness" data-live-notice="true" data-unavailable-capabilities="true" role="status">
            <p style={{ margin: 0 }}>{t("shell.live.capabilitiesUnavailable")}</p>
            <details>
              <summary>{t("shell.live.capabilitiesUnavailableDetails")}</summary>
              <ul style={{ margin: 0 }}>
                {(frame.unavailableCapabilities ?? []).map((entry) => (
                  <li key={entry.ref}>
                    <code>{entry.ref}</code>: {entry.message}
                  </li>
                ))}
              </ul>
            </details>
          </div>
        )}
        {/*
          The host's questions about this widget. They take no room here and are drawn in the window's top layer, clear
          of the frame (`host-question.tsx`); standing before the frame keeps them before it for the keyboard.
        */}
        {frame !== null && !detachedOpen && pinHost.chrome}
        {frame !== null && !detachedOpen && artifactHost.chrome}
        {frame !== null && !detachedOpen && linkHost.chrome}
        {/*
          No frame means the package is gone: what the widget said about itself is what is left to show, and it is
          shown as text rather than as an empty box or a frame that would fail to load.
        */}
        {detachedOpen ? (
          // The frame runs in its own window now; this one says where, rather than running a second copy.
          <p className="cc-freshness" data-live-notice="true" data-widget-detached="true" role="status" style={{ margin: 0 }}>
            {t("shell.live.detachedOpen")}
          </p>
        ) : frame === null ? (
          <p data-widget-text-fallback="true" style={{ margin: 0 }}>
            {live.textFallback ?? title ?? instanceId}
          </p>
        ) : (
        withDevPreview(
          <WidgetFrame
            instanceId={live.instanceId}
            url={client.nodeUrl(frame.url)}
            urlExpiresAt={frame.urlExpiresAt}
            renewUrl={renewFrameUrl}
            {...(frame.offeredActions === undefined ? {} : { offeredActions: frame.offeredActions })}
            title={title ?? instanceId}
            props={live.props}
            state={live.state}
            stateRevision={live.stateRevision}
            ephemeralStateKeys={live.ephemeralStateKeys}
            /*
             * State writes, what the widget says it shows, and presses: mapped to the widget's answers in one place shared
             * with the detached window (`frame-host-callbacks.ts`). A read-only frame is wired the same way on purpose —
             * the node is what refuses, so there is one answer to "may this be written". Every press goes through the
             * same route a click in the conversation takes, against the same instance, digest and revision — so a widget
             * in a frame is not a second way to reach an effect.
             */
            {...frameHostCallbacks({
              transport: {
                saveState: (write) => {
                  const saved = client.saveWidgetState(conversationId, instanceId, write);
                  frameWrite.current = saved.catch(() => undefined);
                  return saved;
                },
                publishSemantic: async (proposal, signal) => {
                  await client.publishWidgetSemantic(conversationId, instanceId, proposal, signal);
                },
                invokeAction: (press, binding) =>
                  client.invokeAction(conversationId, instanceId, {
                    actionBindingId: press.actionBindingId,
                    expectedRevision: press.expectedRevision,
                    expectedBindingDigest: binding.bindingDigest,
                    input: press.input,
                    invocationId: press.invocationId,
                    ...(press.framePress === undefined ? {} : { framePress: press.framePress }),
                  }),
              },
              bindings: live.bindings,
              t,
              // The conversation is where an approval card, or anything else the action said, appears.
              onTimeline,
              // A refusal may be the service having stopped; re-reading shows why without waiting for the next poll.
              onPressRefused: () => void load(),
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
              focus: () => panel.current?.focus(),
              resize: () => undefined,
              requestPin: pinHost.request,
              openExternal: linkHost.open,
            }}
            artifacts={artifactHost.broker}
            jobs={frameJobBroker(shellJobTransport(client, conversationId, instanceId))}
            tokens={offersBrowserTokens(frame) ? frameTokenBroker(shellTokenTransport(client, conversationId, instanceId)) : undefined}
          />,
        )
        )}
      </div>
    );
  }

  const view = toSurfaceViewFromLive(live, readOnly);

  return (
    <div
      ref={panel}
      className="cc-live-surface"
      data-live-instance={instanceId}
      data-ownership={ownership}
      data-display-mode={displayMode}
      data-lazy="false"
      role={displayMode === "expanded" ? "region" : undefined}
      aria-label={displayMode === "expanded" ? t("shell.live.expandedAria").replace("{title}", title ?? instanceId) : undefined}
    >
      {head}
      {notice !== undefined && (
        <p className="cc-freshness" data-live-notice="true" style={{ margin: "0 0 var(--cc-space-xs)" }}>
          {notice}
        </p>
      )}
      {pinId !== undefined && refreshable && (
        <div className="cc-live-refresh" data-pin-refresh={refreshPolicy}>
          <span className="cc-freshness">
            {refreshPolicy === "bounded-interval" && readAt !== undefined
              ? t("shell.live.refreshBounded").replace("{time}", new Date(readAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }))
              : t("shell.live.refreshOnOpen")}
          </span>
          <button
            type="button"
            className="cc-action"
            data-refresh-toggle="true"
            onClick={() => {
              void client
                .setPinRefreshPolicy(conversationId, pinId, refreshPolicy === "bounded-interval" ? "on-open" : "bounded-interval")
                .then((result) => onTimeline(result.timeline))
                .catch((cause: unknown) => setNotice(liveActionRefusal(cause, t)));
            }}
          >
            {t(refreshPolicy === "bounded-interval" ? "shell.live.refreshTurnOff" : "shell.live.refreshTurnOn")}
          </button>
        </div>
      )}
      <DashboardTools view={view} title={title} />
      <MiniAppSurface
        view={view}
        graphReadThrough={graphReadThrough}
        title={title}
        busy={busy}
        imageUrl={imageUrl}
        onTableView={(sectionId, tableView, cause) => tableViewReporterFor(client)({ conversationId, instanceId, sectionId }, tableView, cause)}
        onIntent={
          readOnly
            ? undefined
            : (intent, onSettled) => {
                const action = actionForIntent(live.spec.actions, intent);
                if (action === undefined) return onSettled?.("refused");
                onSettled = viewChanges.noting(conversationId, instanceId, intent, onSettled);
                if (isQueuedIntent(intent.action)) {
                  const queue = graphQueue.current;
                  queue.pending += 1;
                  queue.submitted += 1;
                  queue.chain = queue.chain.then(async () => {
                    try {
                      // What is on screen holds a change the node may not have, until the surface is read again.
                      if (queue.lost && actsOnWhatIsShown(intent.action)) {
                        onSettled?.("refused");
                        setNotice(t("composition.step.outdated"));
                        return;
                      }
                      const result = await client.invokeAction(conversationId, instanceId, {
                        actionBindingId: action.actionBindingId,
                        expectedRevision: Math.max(queue.revision, latestRevision.current),
                        expectedBindingDigest: digestForBinding(live, action.actionBindingId),
                        input: intent.input,
                        invocationId: randomUuid(),
                      });
                      if (Number.isSafeInteger(result.revision)) {
                        queue.revision = result.revision;
                        // An edit that went through is not shown under the refusal of an earlier one.
                        if (isCompositionOperation(intent.action)) setNotice(undefined);
                        onSettled?.("accepted");
                      } else {
                        queue.lost ||= isCompositionOperation(intent.action);
                        onSettled?.("unknown");
                      }
                    } catch (cause: unknown) {
                      queue.lost ||= isCompositionOperation(intent.action);
                      const outdated = cause instanceof GatewayError && cause.code === "REVISION_MISMATCH";
                      const lost = retryableFailure(cause);
                      onSettled?.(outdated ? "outdated" : nodeDecidedRefusal(cause) ? "refused" : lost ? "unreachable" : "unknown");
                      // An edit of the tables says so itself, with what the person had written (`unkept-edits.ts`).
                      if (!(outdated || lost) || !("edit" in intent.input)) setNotice(liveActionRefusal(cause, t));
                    } finally {
                      queue.pending -= 1;
                      if (queue.pending === 0) await load();
                    }
                  });
                  return;
                }
                setBusy(true);
                setNotice(undefined);
                void client
                  .invokeAction(conversationId, instanceId, {
                    actionBindingId: action.actionBindingId,
                    expectedRevision: live.revision,
                    expectedBindingDigest: digestForBinding(live, action.actionBindingId),
                    input: intent.input,
                    // A fresh id per attempt: the id is what makes a repeated press one effect, and
                    // reusing it for a genuinely new attempt would be refused as a reused key.
                    invocationId: randomUuid(),
                  })
                  .then((result) => {
                    onTimeline(result.timeline);
                    if (result.duplicate) setNotice(t("shell.live.actionDuplicate"));
                    return load();
                  })
                  .catch((cause: unknown) => {
                    setNotice(liveActionRefusal(cause, t));
                    return load();
                  })
                  .finally(() => setBusy(false));
              }
        }
      />
    </div>
  );
}

/**
 * Adapt a live response into the shape the surface renders.
 *
 * Kept next to the pin because it is the pin's read path: history uses the bundle, and this uses
 * current records. Both produce the same view shape, so there is one renderer.
 */
export function toSurfaceViewFromLive(live: Omit<LiveWidgetResponse, "conversationId">, readOnly: boolean): CompositeSurfaceView {
  const data = liveCompositionData(live);
  return {
    ...(data === undefined ? {} : { data }),
    compositionId: live.compositionId,
    instanceId: live.spec.instanceId,
    ...(live.spec.layout === undefined ? {} : { layout: live.spec.layout }),
    ...(live.spec.graph === undefined ? {} : { graph: live.spec.graph, graphState: live.state.graph }),
    ...(live.state.parts === undefined ? {} : { partState: live.state.parts }),
    catalogDigest: live.spec.catalogDigest,
    initialState: {
      period: live.period,
      timezone: live.timezone,
      ...(typeof live.state.selectedDate === "string" ? { selectedDate: live.state.selectedDate } : {}),
    },
    actions: readOnly
      ? []
      : live.spec.actions.map((action) => ({
          actionBindingId: action.actionBindingId,
          sectionId: action.sectionId,
          label: action.label,
          kind: action.kind as CompositeSurfaceView["actions"][number]["kind"],
          effectCategory: action.effectCategory,
          ...(action.operation === undefined ? {} : { operation: action.operation }),
        })),
    sections: live.sections.map((section) => ({
      sectionId: section.sectionId,
      slot: section.slot as CompositeSurfaceView["sections"][number]["slot"],
      definitionRef: section.definitionRef,
      props: section.props,
      dataRefs: section.dataRefs,
      ...(section.rows === undefined ? {} : { rows: section.rows }),
      textAlternative: section.textAlternative,
      ...(section.statedAt === undefined ? {} : { statedAt: section.statedAt }),
      ...(section.valuesFrom === undefined ? {} : { valuesFrom: section.valuesFrom }),
    })),
    revision: live.revision,
    stale: false,
    availability: live.availability,
    // Ownership is what decides this, and it is decided on the server: a surface that does not hold
    // the claim renders read-only rather than offering controls that would be refused.
    readOnly,
  };
}

/**
 * What a frame whose state cannot be written says about it: what happened, that the data is kept, and what the
 * person can do. Never the internal status name.
 */
export function frameStateNotice(status: FrameStateStatus, t: (key: MessageKey) => string): string {
  switch (status.kind) {
    case "offline":
      return t("shell.live.stateOffline");
    case "migration-failed":
      return t("shell.live.stateMigrationFailed")
        .replace("{from}", String(status.fromVersion))
        .replace("{to}", String(status.toVersion));
    case "newer-than-definition":
      return t("shell.live.stateNewer")
        .replace("{stored}", String(status.storedVersion))
        .replace("{current}", String(status.definitionVersion));
    case "writable":
      return "";
  }
}

/**
 * The digest a binding was compiled with, as the server last reported it.
 *
 * The client cannot recompile a binding, so it echoes what it was told. A binding whose digest has
 * changed since is refused as stale, which is the intended outcome: the alternative is applying a
 * click to an action that was replaced underneath the user.
 */
function digestForBinding(live: LiveWidgetResponse, actionBindingId: string): string {
  return live.bindings.find((binding) => binding.actionBindingId === actionBindingId)?.bindingDigest ?? "";
}

