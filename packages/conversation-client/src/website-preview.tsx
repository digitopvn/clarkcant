import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";

import { taskIdSchema, taskSummaryCardSchema, type SurfacePhase, type WebsiteShotEdit } from "@clarkcant/contracts";
import { GatewayError } from "./api.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { ProtectedShotCapture } from "./protected-shot.tsx";
import { LiveNote } from "./surface-status.tsx";
import { useObjectUrls } from "./use-object-urls.ts";
import type { WebsitePreviewBinding } from "./website-preview-bytes.ts";
import {
  attachWebsiteShots, editWebsiteShots, PRICING_FILENAME, validWebsiteSelection, websiteAttachmentState, websiteShotReceipt,
  type WebsitePreviewActions, type WebsiteShot, type WebsiteSubmission,
} from "./website-preview-shots.ts";
import { websiteReviewKey, type DashboardPair } from "./website-reviews.ts";

export { websiteAttachmentState, type WebsitePreviewActions };

interface PreviewProps {
  actions: WebsitePreviewActions;
  t: (key: MessageKey) => string;
  locale: string;
}

export function WebsitePreview({ block, actions, t, locale }: PreviewProps & {
  block: Record<string, unknown>;
}): ReactElement | null {
  const card = taskSummaryCardSchema.safeParse(block).data;
  if (!card || !taskIdSchema.safeParse(card.taskId).success) return null;
  const { websitePreview, websiteShots } = card;
  if (websiteShots && (websitePreview || card.outcome !== "succeeded" || card.evidence !== "verified")) return null;
  const shots: WebsiteShot[] = websiteShots ?? (websitePreview ? [{ slot: "single", preview: websitePreview }] : []);
  const dashboard = !!websitePreview && card.outcome === "succeeded" && card.evidence === "verified" &&
    card.changes.length === 1 && card.changes[0]?.target === "dashboard" && card.changes[0].kind === "read";
  if (!validWebsiteSelection(shots) || shots.some(({ preview }) => preview.conversationId !== actions.conversationId)) return null;
  // Singles and pairs share the registry. Opening either early would pin the unbound store.
  if (actions.reviews?.waitingForNode) {
    return (
      <div className="cc-card-actions">
        <button type="button" className="cc-action" data-website-preview="loading" disabled>
          {t("blocks.website.checking")}
        </button>
      </div>
    );
  }
  const { protectedShot } = card;
  const review = (
    <ScreenshotReview
      key={`${actions.reviews?.nodeId ?? ""}:${dashboard}:${websiteReviewKey(card.taskId, card.cardId, shots)}`}
      dashboard={dashboard}
      taskId={card.taskId}
      cardId={card.cardId}
      shots={shots}
      readme={card.readmeProject}
      pricing={card.sectionPage === "pricing"}
      actions={actions}
      t={t}
      locale={locale}
    />
  );
  if (!protectedShot || !actions.takeShot || protectedShot.conversationId !== actions.conversationId) return review;
  return (
    <>
      {review}
      <ProtectedShotCapture key={protectedShot.shotId} taskId={card.taskId} shot={protectedShot} take={actions.takeShot} t={t} />
    </>
  );
}

export async function attachWebsitePreview(
  taskId: string, binding: WebsitePreviewBinding, current: () => WebsitePreviewActions, signal: AbortSignal,
): Promise<File | undefined> {
  const files = await attachWebsiteShots(taskId, [{ slot: "single", preview: binding }], current, signal);
  return files?.[0];
}

const PHASE = {
  closed: undefined, loading: "pending", ready: "success", attaching: "pending", draft: "needs-action",
  expired: "unavailable", unavailable: "unavailable", failed: "error", declined: "error", full: "needs-action",
  blocked: "error", partial: "partial", changed: "needs-action",
} satisfies Record<string, SurfacePhase | undefined>;
type State = keyof typeof PHASE;
type ReadState = "ready" | "failed" | "unavailable";

/** Weak file matches survive a send, removal or refusal. Only a live upload or draft still owns the choice. */
export function websiteReviewState(
  selected: readonly WebsiteShot[], reads: Partial<Record<WebsiteShot["slot"], ReadState>>,
  receipt: ReturnType<typeof websiteShotReceipt> | undefined,
) {
  if (receipt === "attaching") return receipt;
  if (selected.some(({ slot }) => !reads[slot])) return "loading";
  if (selected.some(({ slot }) => reads[slot] !== "ready")) return "blocked";
  return receipt && receipt !== "declined" ? receipt : "ready";
}

function failure(cause: unknown): "unavailable" | "failed" {
  return cause instanceof GatewayError && (cause.status === 403 || cause.status === 410) ? "unavailable" : "failed";
}

const PAIR_COPY: Partial<Record<State, MessageKey>> = {
  loading: "blocks.website.checking", ready: "blocks.website.pairReady", full: "blocks.website.pairFull",
  attaching: "blocks.website.pairAttaching", draft: "blocks.website.pairDraft", declined: "blocks.website.pairDeclined",
};

const idle = () => false;
const noSubscription = () => () => {};

function ScreenshotReview({ taskId, cardId, shots, readme, pricing, actions, t, locale, dashboard }: PreviewProps & {
  dashboard: boolean;
  /** The project whose README these pictures were asked for. */
  readme: string | undefined;
  /** The second page shows prices, and is called so. */
  pricing: boolean;
  taskId: string;
  cardId: string;
  shots: WebsiteShot[];
}): ReactElement {
  const expires = Date.parse(shots[0]!.preview.expiresAt);
  const pair = shots.length === 2;
  const { reviews } = actions;
  const source = useSyncExternalStore(
    dashboard && reviews ? reviews.subscribePairs : noSubscription,
    () => dashboard ? reviews?.forDashboard(taskId, shots[0]!.preview) : undefined,
    () => undefined,
  );
  const [pendingPair, setPendingPair] = useState<DashboardPair>();
  const [{ history, submitted }, setReview] = useState<{
    history: readonly WebsiteShot[][];
    submitted: WebsiteSubmission | undefined;
  }>(() => reviews?.resume(taskId, cardId, shots) ?? { history: [shots], submitted: undefined });
  const selected = history.at(-1)!;
  const both = selected.length === 2;
  const [reads, setReads] = useState<Partial<Record<WebsiteShot["slot"], ReadState>>>({});
  const [stage, setStage] = useState<State | "open">(() => expires <= Date.now() ? "expired" : "closed");
  const pendingUpload = submitted?.pending ?? idle;
  const storing = useSyncExternalStore(submitted?.subscribe ?? noSubscription, pendingUpload, pendingUpload);
  const receipt = storing ? "attaching" : submitted && websiteShotReceipt(actions.chips, submitted.files);
  const attaching = useRef<AbortController | undefined>(undefined);
  const current = useRef(actions);
  const explanation = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const attachButton = useRef<HTMLButtonElement>(null);
  const secondButton = useRef<HTMLButtonElement>(null);
  const readmeButton = useRef<HTMLButtonElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (stage === "attaching" && receipt && receipt !== "attaching") {
      if (document.activeElement === secondButton.current ||
        document.activeElement === readmeButton.current ||
        (receipt !== "declined" && document.activeElement === attachButton.current)) toggle.current?.focus();
      setPendingPair(undefined);
      setStage(receipt === "declined" ? "declined" : "closed");
    }
  }, [stage, receipt]);
  useLayoutEffect(() => { current.current = actions; }, [actions]);
  useLayoutEffect(() => {
    const timer = setTimeout(() => {
      attaching.current?.abort();
      setStage("expired");
      setReview((previous) => ({ ...previous, submitted: undefined }));
    }, Math.max(0, expires - Date.now()));
    return () => {
      clearTimeout(timer);
      attaching.current?.abort();
    };
  }, [expires]);

  const inDraft = receipt === "draft" || receipt === "partial";
  // The README step takes every picture on the message, so it is offered only while those are the reviewed ones alone.
  const [placing, setPlacing] = useState(false);
  const attached = submitted?.files.length ?? 0;
  const onlyThese = receipt === "draft" && actions.chips.length === attached;
  useEffect(() => {
    if (!placing || receipt === "attaching" || stage === "attaching") return;
    setPlacing(false);
    if (readme === undefined || !onlyThese || actions.replying) return;
    actions.sendWithFiles?.(fillMessage(t(attached === 1 ? "blocks.website.readmeOne" : "blocks.website.readmeMany"), { project: readme }));
  }, [placing, receipt, stage]);
  const reviewState = websiteReviewState(selected, reads, receipt);
  const closedState = receipt && receipt !== "declined" ? receipt : "closed";
  const state: State = stage === "open" ? reviewState : stage === "closed" ? closedState : stage;
  const open = stage === "open" || stage === "attaching" || stage === "declined" || stage === "full";
  const busy = state === "attaching" || receipt === "attaching";
  const canAttach = open && reviewState === "ready" && !busy;
  const offeredPair = pendingPair ?? (canAttach && !actions.chips.length && !actions.replying ? source : undefined);
  const name = (slot: WebsiteShot["slot"]) => t(slot === "section" && pricing ? "blocks.website.pricing" : slot === "single" ? "blocks.website.alt" : `blocks.website.${slot}`);
  const label = (shot: WebsiteShot, index: number) => `${index + 1}. ${name(shot.slot)}`;
  const attachedIndex = submitted?.files.findIndex((file) => websiteAttachmentState(actions.chips, file) === "draft") ?? -1;
  const list = useRef<HTMLOListElement>(null);
  const single = useRef<HTMLDivElement>(null);
  const unregister = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    const element = list.current ?? single.current;
    if (!open || !element || !reviews) return;
    // The history changes even when Undo restores the very same array of shots.
    unregister.current = reviews.register(element, taskId, cardId, selected, state === "ready",
      pair ? { original: history[0]!, apply: edit } : undefined);
    return () => {
      unregister.current?.();
      unregister.current = undefined;
    };
  }, [reviews, open, taskId, cardId, history, state, pair]);

  function edit(change: WebsiteShotEdit): boolean {
    if (busy || inDraft || attaching.current || expires <= Date.now()) return false;
    const next = editWebsiteShots(history, change);
    if (next === history) return false;
    unregister.current?.();
    const removed = selected.find((shot) => !next.at(-1)!.includes(shot));
    if (removed) {
      // Undo mounts a fresh reader. A previously decoded image cannot make it ready.
      setReads((previous) => {
        const next = { ...previous };
        delete next[removed.slot];
        return next;
      });
      if (list.current?.contains(document.activeElement)) undo.current?.focus();
    }
    reviews?.save(taskId, cardId, next);
    setReview({ history: next, submitted: undefined });
    setStage("open");
    return true;
  }

  function record(shot: WebsiteShot, result: ReadState): void {
    if (state === "ready" && result !== "ready") unregister.current?.();
    setReads((previous) => ({ ...previous, [shot.slot]: result }));
    if (!pair && result !== "ready") setStage(result);
  }

  async function attach(retain?: DashboardPair): Promise<void> {
    if (!canAttach || attaching.current) return;
    unregister.current?.();
    const controller = new AbortController();
    attaching.current = controller;
    // An empty chip snapshot can precede the first composer render, even after settlement.
    // Keep the weak matches until the person actually starts another attempt or edits the selection.
    if (submitted) setReview({ history, submitted: undefined });
    setPendingPair(retain);
    setStage("attaching");
    let rejected: WebsiteShot | undefined;
    try {
      let submission: WebsiteSubmission | undefined;
      const files = await attachWebsiteShots(taskId, selected, () => current.current, controller.signal,
        (shot) => { rejected = shot; },
        (tracked) => {
          submission = tracked;
          reviews?.save(taskId, cardId, history, tracked);
        }, retain, pricing ? PRICING_FILENAME : undefined);
      if (controller.signal.aborted) return;
      if (files) setReview({ history, submitted: submission });
      else {
        setPendingPair(undefined);
        setStage("full");
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setPendingPair(undefined);
      if ([attachButton, secondButton, readmeButton].some((button) => document.activeElement === button.current)) toggle.current?.focus();
      if (pair && rejected) {
        record(rejected, failure(cause));
        setStage("open");
      } else if (retain && (rejected === retain.first || (cause instanceof GatewayError && cause.code === "PREVIEW_CHANGED"))) {
        setStage("changed");
      } else setStage(failure(cause));
    } finally {
      attaching.current = undefined;
    }
  }

  function image(shot: WebsiteShot, alt: string) {
    const status = reads[shot.slot];
    if (status === "failed" || status === "unavailable") {
      return <span className="cc-freshness">{t(`blocks.website.${status}`)}</span>;
    }
    return (
      <Screenshot
        taskId={taskId} binding={shot.preview} actions={actions} t={t} locale={locale}
        alt={alt} onRead={(result) => record(shot, result)}
      />
    );
  }

  function statusMessage() {
    if (state === "closed") return null;
    if (state === "partial") {
      if (submitted?.dashboardAfter) {
        return fillMessage(t("blocks.website.partial"), {
          name: attachedIndex === 0 ? name(submitted.dashboardAfter) : t("blocks.website.dashboard"),
        });
      }
      const shot = selected[attachedIndex];
      return shot ? fillMessage(t("blocks.website.partial"), { name: name(shot.slot) }) : null;
    }
    if (state === "blocked" && !selected.some(({ slot }) => reads[slot] === "ready")) {
      return t("blocks.website.noneReady");
    }
    const mixed = pendingPair || (submitted?.dashboardAfter && (inDraft || busy || state === "declined"));
    return t(((both || mixed) && PAIR_COPY[state]) || `blocks.website.${state}`);
  }
  const message = statusMessage();

  return (
    <>
      <div className="cc-card-actions">
        {state !== "expired" && state !== "unavailable" && (
          <button
            ref={toggle}
            type="button"
            className="cc-action"
            data-website-preview={state}
            aria-expanded={open}
            aria-disabled={busy}
            onClick={() => {
              if (busy) return;
              unregister.current?.();
              setReads({});
              setStage(open ? "closed" : "open");
            }}
          >
            {open ? t("blocks.website.hide") : t(both ? "blocks.website.review" : "blocks.website.open")}
          </button>
        )}
        <LiveNote phase={PHASE[state]} data-website-status={state}>
          {message && <span id={explanation}>{message}</span>}
        </LiveNote>
        {readme !== undefined && actions.sendWithFiles && onlyThese && !placing && (
          <button type="button" className="cc-action" data-website-readme="" aria-disabled={actions.replying} onClick={() => {
            if (actions.replying) return;
            // This button is gone at once, and the one beside it stays.
            toggle.current?.focus();
            setPlacing(true);
          }}>
            {fillMessage(t("blocks.website.readme"), { project: readme })}
          </button>
        )}
      </div>
      {open && pair && (
        <>
          <ol ref={list} className="cc-website-shots" aria-label={t("blocks.website.order")}>
            {selected.map((shot, index) => (
              <li key={shot.slot} data-website-shot={shot.slot}>
                <div className="cc-card-actions">
                  <strong>{label(shot, index)}</strong>
                  {both && state === "ready" && actions.retake && (
                    <button
                      type="button" className="cc-action" data-website-retake={shot.slot}
                      aria-label={`${t("blocks.website.retake")} ${label(shot, index)}`}
                      aria-disabled={actions.replying}
                      onClick={() => {
                        if (!actions.replying && list.current) {
                          actions.retake?.(fillMessage(t("blocks.website.retakeMessage"), { index: index + 1 }), list.current);
                        }
                      }}
                    >
                      {t("blocks.website.retake")}
                    </button>
                  )}
                  {both && !inDraft && (
                    <button
                      type="button" className="cc-action" data-website-omit={shot.slot}
                      aria-label={`${t("blocks.website.omit")} ${label(shot, index)}`}
                      aria-disabled={busy} onClick={() => edit(index === 0 ? "omit-first" : "omit-second")}
                    >
                      {t("blocks.website.omit")}
                    </button>
                  )}
                </div>
                {image(shot, label(shot, index))}
              </li>
            ))}
          </ol>
          <span role="status" className="cc-sr-only">{selected.map(label).join(", ")}</span>
        </>
      )}
      {open && !pair && <div ref={single}>{image(selected[0]!, t("blocks.website.alt"))}</div>}
      {/* Stays until focus has moved off a button in it: a removed button drops the keyboard at the top of the page. */}
      {open && (!inDraft || stage === "attaching") && (
        <div className="cc-card-actions">
          {pair && both && (
            <button type="button" className="cc-action" data-website-swap="" aria-disabled={busy} onClick={() => edit("swap")}>
              {t("blocks.website.swap")}
            </button>
          )}
          {pair && (
            <button
              ref={undo} type="button" className="cc-action" data-website-undo=""
              aria-disabled={busy || history.length < 2}
              onClick={() => edit("undo")}
            >
              {t("blocks.website.undo")}
            </button>
          )}
          {(canAttach || busy) && (
            <button
              ref={attachButton}
              type="button"
              className="cc-action"
              data-website-attach={state}
              aria-describedby={explanation}
              aria-disabled={busy}
              onClick={() => void attach()}
            >
              {t(both ? "blocks.website.pairAttach" : "blocks.website.attach")}
            </button>
          )}
          {readme !== undefined && actions.sendWithFiles && ((placing && busy) || (canAttach && !actions.replying && actions.chips.length === 0)) && (
            <button
              ref={readmeButton} type="button" className="cc-action" data-website-readme="" aria-describedby={explanation} aria-disabled={busy}
              onClick={() => {
                if (busy) return;
                setPlacing(true);
                void attach();
              }}
            >
              {fillMessage(t("blocks.website.readme"), { project: readme })}
            </button>
          )}
          {offeredPair && (
            <button
              ref={secondButton} type="button" className="cc-action" data-website-dashboard-second=""
              aria-describedby={explanation} aria-disabled={busy} onClick={() => void attach(offeredPair)}
            >
              {fillMessage(t("blocks.website.attachDashboardSecond"), { name: name(offeredPair.first.slot) })}
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** One reader per mounted shot. Removing a shot releases its URL without disturbing its sibling. */
function Screenshot({ taskId, binding, actions, alt, onRead, t, locale }: PreviewProps & {
  taskId: string;
  binding: WebsitePreviewBinding;
  alt: string;
  onRead: (result: ReadState) => void;
}): ReactElement | null {
  const imageUrl = useObjectUrls(async (_, signal) => {
    try {
      // Let a reader discarded on mount cancel before issuing its authenticated request.
      await Promise.resolve();
      signal.throwIfAborted();
      const png = await actions.read(taskId, binding, signal);
      signal.throwIfAborted();
      return URL.createObjectURL(png);
    } catch (cause) {
      if (!signal.aborted) onRead(failure(cause));
      throw cause;
    }
  }, [binding.digest]);
  const url = imageUrl(binding.digest);
  if (!url) return null;
  return (
    <figure className="cc-card-preview">
      <img
        data-website-preview-image="true"
        src={url}
        width={binding.width}
        height={binding.height}
        alt={alt}
        onLoad={({ currentTarget }) => {
          const matches = currentTarget.naturalWidth === binding.width && currentTarget.naturalHeight === binding.height;
          onRead(matches ? "ready" : "failed");
        }}
        onError={() => onRead("failed")}
      />
      <figcaption>
        {fillMessage(t("blocks.website.caption"), {
          width: binding.width, height: binding.height,
          time: new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(Date.parse(binding.expiresAt)),
        })}
      </figcaption>
    </figure>
  );
}
