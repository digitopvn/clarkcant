import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from "react";

import { taskIdSchema, taskSummaryCardSchema, type ProtectedShot, type SurfacePhase, type WebsiteEditOutcome, type WebsiteShotEdit } from "@clarkcant/contracts";
import { GatewayError } from "./api.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { DashboardStep } from "./protected-shot.tsx";
import { LiveNote } from "./surface-status.tsx";
import { useObjectUrls } from "./use-object-urls.ts";
import {
  attachWebsiteShots, editWebsiteShots, includeWebsiteShot, PRICING_FILENAME, validWebsiteSelection, websiteAttachmentState,
  websiteShotReceipt, type ShotHistory, type ShotSlot, type WebsitePreviewActions, type WebsiteShot, type WebsiteSubmission,
} from "./website-preview-shots.ts";
import { websiteReviewKey } from "./website-reviews.ts";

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
  const { websitePreview, websiteShots, protectedShot } = card;
  const verified = card.outcome === "succeeded" && card.evidence === "verified";
  if (websiteShots && (websitePreview || !verified)) return null;
  // The person's own dashboard also arrives as a card. It joins the pictures of the request it was taken for.
  const dashboard = !!websitePreview && verified &&
    card.changes.length === 1 && card.changes[0]?.target === "dashboard" && card.changes[0].kind === "read";
  const shots: WebsiteShot[] = websiteShots ?? (websitePreview ? [{ slot: dashboard ? "dashboard" : "overview", preview: websitePreview }] : []);
  if (!validWebsiteSelection(shots) || shots.some(({ preview }) => preview.conversationId !== actions.conversationId)) return null;
  // Every preview shares the registry. Opening one early would pin the unbound store.
  if (actions.reviews?.waitingForNode) {
    return (
      <div className="cc-card-actions">
        <button type="button" className="cc-action" data-website-preview="loading" disabled>
          {t("blocks.website.checking")}
        </button>
      </div>
    );
  }
  return (
    <ScreenshotReview
      key={`${actions.reviews?.nodeId ?? ""}:${dashboard}:${websiteReviewKey(card.taskId, card.cardId, shots)}`}
      taskId={card.taskId}
      cardId={card.cardId}
      request={card.selectionOf ?? card.taskId}
      own={shots}
      missing={protectedShot?.conversationId === actions.conversationId ? protectedShot : undefined}
      readme={card.readmeProject}
      pricing={card.sectionPage === "pricing"}
      actions={actions}
      t={t}
      locale={locale}
    />
  );
}

const PHASE = {
  closed: undefined, loading: "pending", ready: "success", attaching: "pending", draft: "needs-action",
  expired: "unavailable", unavailable: "unavailable", failed: "error", declined: "error", full: "needs-action",
  blocked: "error", partial: "partial",
} satisfies Record<string, SurfacePhase | undefined>;
type State = keyof typeof PHASE;
type ReadState = "ready" | "failed" | "unavailable";

/** Weak file matches survive a send, removal or refusal. Only a live upload or draft still owns the choice. */
export function websiteReviewState(
  selected: readonly Pick<WebsiteShot, "slot">[], reads: Partial<Record<ShotSlot, ReadState>>,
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

const MANY_COPY: Partial<Record<State, MessageKey>> = {
  loading: "blocks.website.checking", ready: "blocks.website.manyReady", full: "blocks.website.manyFull",
  attaching: "blocks.website.manyAttaching", draft: "blocks.website.manyDraft", declined: "blocks.website.manyDeclined",
};

const idle = () => false;
const nothing = () => undefined;
const noSubscription = () => () => {};

/** The whole set of a new preview, and what the person already left out of it. */
function firstHistory(own: readonly WebsiteShot[], missing: ProtectedShot | undefined, leftOut: boolean): ShotHistory {
  const slots = own.map(({ slot }) => slot);
  if (!missing) return [slots];
  const whole = slots.toSpliced(missing.position ?? slots.length, 0, "dashboard");
  return leftOut ? [whole, slots] : [whole];
}

function ScreenshotReview({ taskId, cardId, request, own, missing, readme, pricing, actions, t, locale }: PreviewProps & {
  taskId: string;
  cardId: string;
  /** The task that asked for these pictures first. A retake is a task of its own. */
  request: string;
  own: readonly WebsiteShot[];
  /** The page the person has to open themselves, when they asked for it too. */
  missing: ProtectedShot | undefined;
  /** The project whose README these pictures were asked for. */
  readme: string | undefined;
  /** The second page shows prices, and is called so. */
  pricing: boolean;
}): ReactElement {
  const expires = Date.parse(own[0]!.preview.expiresAt);
  const { reviews } = actions;
  const dashboards = reviews?.dashboards;
  const added = useSyncExternalStore(
    missing && dashboards ? dashboards.subscribe : noSubscription,
    missing && dashboards ? () => dashboards.of(request) : nothing,
    nothing,
  );
  const [{ history, submitted }, setReview] = useState<{ history: ShotHistory; submitted: WebsiteSubmission | undefined }>(() => {
    const kept = reviews?.resume(taskId, cardId, own);
    if (!kept) return { history: firstHistory(own, missing, dashboards?.isLeftOut(request) ?? false), submitted: undefined };
    // A reload loses a picture that was only in the page. What is left must still show something.
    const steps = added ? kept.history.length : kept.history.findLastIndex((step) => step.some((slot) => slot !== "dashboard")) + 1;
    return { ...kept, history: kept.history.slice(0, steps) };
  });
  const shots = useMemo(() => new Map([...own, ...(added ? [added] : [])].map((shot) => [shot.slot, shot])), [added]);
  const selected = history.at(-1)!.flatMap((slot) => shots.get(slot) ?? []);
  const count = selected.length;
  const many = count > 1;
  const editable = shots.size > 1;
  const [reads, setReads] = useState<Partial<Record<ShotSlot, ReadState>>>({});
  const [stage, setStage] = useState<State | "open">(() => expires <= Date.now() ? "expired" : "closed");
  const pendingUpload = submitted?.pending ?? idle;
  const storing = useSyncExternalStore(submitted?.subscribe ?? noSubscription, pendingUpload, pendingUpload);
  const receipt = storing ? "attaching" : submitted && websiteShotReceipt(actions.chips, submitted.files);
  const attaching = useRef<AbortController | undefined>(undefined);
  const current = useRef(actions);
  const explanation = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const attachButton = useRef<HTMLButtonElement>(null);
  const readmeButton = useRef<HTMLButtonElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (stage === "attaching" && receipt && receipt !== "attaching") {
      if (document.activeElement === readmeButton.current ||
        (receipt !== "declined" && document.activeElement === attachButton.current)) toggle.current?.focus();
      setStage(receipt === "declined" ? "declined" : "closed");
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
  // A dashboard that came from the terminal, or from this preview before the page was reloaded, joins its request here.
  useEffect(() => {
    if (own[0]!.slot === "dashboard") dashboards?.offer(request, { ...own[0]!, taskId });
  }, [dashboards, request]);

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
  const name = (slot: ShotSlot) => t(slot === "section" && pricing ? "blocks.website.pricing" : `blocks.website.${slot}`);
  const label = (shot: WebsiteShot, index: number) => `${index + 1}. ${name(shot.slot)}`;
  const list = useRef<HTMLOListElement>(null);
  const unregister = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    const element = list.current;
    if (!open || !element || !reviews || !count) return;
    // The history changes even when Undo restores the very same array of shots.
    unregister.current = reviews.register(element, taskId, cardId, selected, state === "ready", edit);
    return () => {
      unregister.current?.();
      unregister.current = undefined;
    };
  }, [reviews, open, taskId, cardId, history, state, added]);
  // A button that moved or removed its own picture is gone. Keep the keyboard on that picture, or on Undo.
  const landing = useRef<ShotSlot | "undo" | undefined>(undefined);
  useLayoutEffect(() => {
    const at = landing.current;
    landing.current = undefined;
    if (!at || (document.activeElement && document.activeElement !== document.body)) return;
    (at === "undo" ? undo.current : list.current?.querySelector<HTMLElement>(`[data-website-shot="${at}"]`))?.focus();
  }, [history, added]);

  function change(next: ShotHistory): void {
    unregister.current?.();
    // A picture that comes back mounts a fresh reader. One that was decoded before cannot make it ready.
    setReads((previous) => Object.fromEntries(Object.entries(previous).filter(([slot]) => next.at(-1)!.includes(slot as ShotSlot))));
    reviews?.save(taskId, cardId, own, next);
    if (missing && added) dashboards?.leaveOut(request, !next.at(-1)!.includes("dashboard"));
    setReview({ history: next, submitted: undefined });
    setStage("open");
  }

  function edit(asked: WebsiteShotEdit): WebsiteEditOutcome {
    if (busy || inDraft || attaching.current || expires <= Date.now()) return "unavailable";
    const { outcome, history: next } = editWebsiteShots(history, asked, (slot) => shots.has(slot));
    if (outcome !== "applied") return outcome;
    const slot = asked === "undo" || "omit" in asked ? undefined : selected[Math.max(...asked.swap) - 1]!.slot;
    landing.current = slot ?? "undo";
    change(next);
    return outcome;
  }

  function addDashboard(shot: WebsiteShot): void {
    if (busy || inDraft || expires <= Date.now()) return;
    unregister.current?.();
    setReads(({ dashboard: _, ...others }) => others);
    dashboards?.set(request, shot);
    landing.current = "dashboard";
    const next = includeWebsiteShot(history, "dashboard");
    if (next !== history) change(next);
  }

  function record(shot: WebsiteShot, result: ReadState): void {
    if (state === "ready" && result !== "ready") unregister.current?.();
    setReads((previous) => ({ ...previous, [shot.slot]: result }));
    if (!editable && result !== "ready") setStage(result);
  }

  async function attach(): Promise<void> {
    if (!canAttach || attaching.current) return;
    unregister.current?.();
    const controller = new AbortController();
    attaching.current = controller;
    // An empty chip snapshot can precede the first composer render, even after settlement.
    // Keep the weak matches until the person actually starts another attempt or edits the selection.
    if (submitted) setReview({ history, submitted: undefined });
    setStage("attaching");
    let rejected: WebsiteShot | undefined;
    try {
      let submission: WebsiteSubmission | undefined;
      const files = await attachWebsiteShots(taskId, selected, () => current.current, controller.signal,
        (shot) => { rejected = shot; },
        (tracked) => {
          submission = tracked;
          reviews?.save(taskId, cardId, own, history, tracked);
        }, pricing ? PRICING_FILENAME : undefined);
      if (controller.signal.aborted) return;
      if (files) setReview({ history, submitted: submission });
      else setStage("full");
    } catch (cause) {
      if (controller.signal.aborted) return;
      if ([attachButton, readmeButton].some((button) => document.activeElement === button.current)) toggle.current?.focus();
      if (editable && rejected) {
        record(rejected, failure(cause));
        setStage("open");
      } else setStage(failure(cause));
    } finally {
      attaching.current = undefined;
    }
  }

  function statusMessage() {
    if (state === "closed") return null;
    if (state === "partial") {
      const kept = selected.filter((_, index) => submitted?.files[index] && websiteAttachmentState(actions.chips, submitted.files[index]) === "draft");
      return kept.length ? fillMessage(t("blocks.website.partial"), { names: kept.map(({ slot }) => name(slot)).join(", ") }) : null;
    }
    if (state === "blocked" && !selected.some(({ slot }) => reads[slot] === "ready")) {
      return t("blocks.website.noneReady");
    }
    return fillMessage(t((many && MANY_COPY[state]) || `blocks.website.${state}`), { count });
  }
  const message = statusMessage();

  function step(shot: ProtectedShot) {
    return (
      <DashboardStep
        taskId={request} shot={shot} present={!!added} others={own.map(({ preview }) => preview.digest)}
        add={addDashboard} take={actions.takeShot} t={t}
      />
    );
  }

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
            {open ? t("blocks.website.hide") : fillMessage(t(many ? "blocks.website.review" : "blocks.website.open"), { count })}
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
      {open && (
        <>
          <ol ref={list} className="cc-website-shots" aria-label={t("blocks.website.order")}>
            {selected.map((shot, index) => (
              <li key={shot.slot} data-website-shot={shot.slot} tabIndex={-1}>
                <div className="cc-card-actions">
                  <strong>{label(shot, index)}</strong>
                  {shot.slot !== "dashboard" && state === "ready" && actions.retake && (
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
                  {index > 0 && !inDraft && (
                    <button
                      type="button" className="cc-action" data-website-swap={shot.slot}
                      aria-label={`${t("blocks.website.moveUp")} ${label(shot, index)}`}
                      aria-disabled={busy} onClick={() => edit({ swap: [index, index + 1] })}
                    >
                      {t("blocks.website.moveUp")}
                    </button>
                  )}
                  {many && !inDraft && (
                    <button
                      type="button" className="cc-action" data-website-omit={shot.slot}
                      aria-label={`${t("blocks.website.omit")} ${label(shot, index)}`}
                      aria-disabled={busy} onClick={() => edit({ omit: index + 1 })}
                    >
                      {t("blocks.website.omit")}
                    </button>
                  )}
                </div>
                <Picture
                  key={shot.preview.digest} shot={shot} taskId={taskId} status={reads[shot.slot]} actions={actions}
                  alt={label(shot, index)} onRead={(result) => record(shot, result)} t={t} locale={locale}
                />
                {shot.slot === "dashboard" && !inDraft && (
                  <>
                    <p className="cc-freshness">{t("shot.check")}</p>
                    {missing && !busy && step(missing)}
                  </>
                )}
              </li>
            ))}
          </ol>
          <span role="status" className="cc-sr-only">{selected.map(label).join(", ")}</span>
          {missing && dashboards && !added && !inDraft && !busy && step(missing)}
        </>
      )}
      {/* Stays until focus has moved off a button in it: a removed button drops the keyboard at the top of the page. */}
      {open && (!inDraft || stage === "attaching") && (
        <div className="cc-card-actions">
          {(editable || history.length > 1) && (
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
              {fillMessage(t(many ? "blocks.website.manyAttach" : "blocks.website.attach"), { count })}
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
        </div>
      )}
    </>
  );
}

interface PictureProps extends PreviewProps {
  taskId: string;
  shot: WebsiteShot;
  alt: string;
  onRead: (result: ReadState) => void;
}

function Picture({ status, ...props }: PictureProps & { status: ReadState | undefined }): ReactElement | null {
  if (status === "failed" || status === "unavailable") {
    return <span className="cc-freshness">{props.t(`blocks.website.${status}`)}</span>;
  }
  return <Screenshot {...props} />;
}

/** One reader per mounted shot. Removing a shot releases its URL without disturbing its sibling. */
function Screenshot({ taskId, shot, actions, alt, onRead, t, locale }: PictureProps): ReactElement | null {
  const { preview: binding, file } = shot;
  const imageUrl = useObjectUrls(async (_, signal) => {
    try {
      // Let a reader discarded on mount cancel before issuing its authenticated request.
      await Promise.resolve();
      signal.throwIfAborted();
      const png = file ?? await actions.read(shot.taskId ?? taskId, binding, signal);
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
