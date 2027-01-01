import { useEffect, useRef, useState, type ReactElement, type Ref } from "react";

import {
  taskIdSchema, taskSummaryCardSchema, type GitObservationBinding, type GitObservationResponse,
  type SelectedPatchResponse, type SelectedPatchReview,
} from "@clarkcant/contracts";
import { AgentChanges, type AgentChangesActions } from "./agent-changes.tsx";
import type { GatewayClient } from "./api.ts";
import { openDiffReview } from "./diff-review/review-store.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { LiveNote } from "./surface-status.tsx";
import { PatchReviewRequest, usePatchReview, type PatchReviewActions } from "./selected-patch-review.tsx";

export interface GitObservationActions {
  conversationId: string;
  contains: (block: Record<string, unknown>) => boolean;
  read: GatewayClient["checkGitObservation"];
  preview?: GatewayClient["previewSelectedPatch"];
  review?: PatchReviewActions;
  /** Putting a coding agent's work into the project. The node says for which results it can. */
  changes?: AgentChangesActions;
}

interface Labels {
  t: (key: MessageKey) => string;
  locale: string;
}

export function GitObservations({ block, actions, t, locale }: Labels & {
  block: Record<string, unknown>;
  actions: GitObservationActions;
}): ReactElement | null {
  if (!actions.contains(block)) return null;
  const card = taskSummaryCardSchema.safeParse(block).data;
  const bindings = card?.gitObservations;
  if (!card || !bindings || !taskIdSchema.safeParse(card.taskId).success ||
    (card.outcome !== "succeeded" && card.outcome !== "failed") ||
    new Set(bindings.map((item) => item.repositoryId)).size !== bindings.length ||
    bindings.some((item) => item.conversationId !== actions.conversationId || item.runId !== card.cardId ||
      item.taskRevision !== bindings[0]?.taskRevision)) return null;
  if (card.patchReview && (bindings.length !== 1 || card.outcome !== "succeeded" || card.websitePreview || card.websiteShots)) return null;
  const preview = card.outcome === "succeeded" && bindings.length === 1 ? actions.preview : undefined;
  return (
    <>
      {bindings.map((binding, index) => (
        <GitObservation
          key={JSON.stringify([card.taskId, card.cardId, card.updatedAt, binding, !!preview, card.patchReview?.workId])}
          taskId={card.taskId}
          binding={binding}
          ordinal={index + 1}
          multiple={bindings.length > 1}
          read={actions.read}
          preview={preview}
          review={preview && actions.review}
          changes={actions.changes}
          patchReview={card.patchReview}
          t={t}
          locale={locale}
        />
      ))}
    </>
  );
}

type State = GitObservationResponse | { status: "idle" | "pending" | "failed" };
type PatchState = SelectedPatchResponse | { status: "closed" | "pending" };
interface PatchControls {
  state: PatchState;
  toggle: (trigger: HTMLButtonElement) => void;
  compare: Ref<HTMLButtonElement>;
}
const PHASE = {
  idle: undefined, pending: "pending", current: "success", stale: "partial", unavailable: "unavailable", failed: "error",
  closed: undefined, available: "success", restored: "success", changed: "partial",
} as const;

interface ObservationProps extends Labels {
  binding: GitObservationBinding;
  ordinal: number;
  multiple: boolean;
  patchReview?: SelectedPatchReview | undefined;
}

type Revision = Pick<GitObservationBinding, "headSha" | "digest">;
type Snapshot = Revision & Pick<GitObservationBinding, "observedAt">;

function sameRevision(left: Revision, right: Revision): boolean {
  return left.headSha === right.headSha && left.digest === right.digest;
}

/** A restored file has no independent patch to show if the comparison cannot be verified. */
function checkedPatch(state: PatchState, checked: Revision, staleReview: SelectedPatchReview | undefined): PatchState {
  if (!("headSha" in state)) return state;
  if (!sameRevision(state, checked)) return { status: "unavailable" };
  const changes = state.sinceReview;
  if (staleReview && changes && changes.status !== "unavailable" &&
    changes.workId === staleReview.workId && sameRevision(changes, staleReview)) return state;
  if (state.status === "restored") return { status: "unavailable" };
  return { ...state, sinceReview: staleReview ? { status: "unavailable" } : undefined };
}

/** A changed value must still look different if the first twelve digits coincide. */
function displayHash(hash: string, ...others: (string | undefined)[]): string {
  const value = hash.replace("sha256:", "");
  const short = value.slice(0, 12);
  return others.some((other) => hash !== other && other?.replace("sha256:", "").startsWith(short)) ? value : short;
}

/** The check belongs only to this view. Returning to a hidden page starts with the saved snapshot. */
export function GitObservation({ taskId, read, preview, review, changes, ...props }: ObservationProps & {
  taskId: string;
  read: GitObservationActions["read"];
  preview?: GitObservationActions["preview"];
  review?: GitObservationActions["review"];
  changes?: GitObservationActions["changes"];
}): ReactElement {
  const [result, setResult] = useState<State>({ status: "idle" });
  const [patch, setPatch] = useState<PatchState>({ status: "closed" });
  const requestReview = usePatchReview(taskId, props.binding, review, patch.status === "available" ? patch : undefined);
  const compare = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | undefined>(undefined);

  function closePatch() {
    request.current?.abort();
    request.current = undefined;
    setPatch({ status: "closed" });
  }

  useEffect(() => {
    function hide() {
      if (!document.hidden) return;
      closePatch();
      setResult({ status: "idle" });
    }
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      request.current?.abort();
    };
  }, []);

  async function check(): Promise<void> {
    if (result.status === "pending") return;
    requestReview.clearRefusal();
    closePatch();
    const controller = new AbortController();
    request.current = controller;
    setResult({ status: "pending" });
    try {
      const answer = await read(taskId, props.binding, controller.signal, preview || changes
        ? { ...(preview && { includeSelectedPatch: true }), ...(changes && { includeChanges: true }) } : undefined);
      if (!controller.signal.aborted) setResult(answer);
    } catch {
      if (!controller.signal.aborted) setResult({ status: "failed" });
    } finally {
      if (request.current === controller) request.current = undefined;
    }
  }

  async function toggle(trigger: HTMLButtonElement): Promise<void> {
    if (!preview || !("headSha" in result) || !result.canPreviewPatch) return;
    if (patch.status !== "closed") return closePatch();
    const controller = new AbortController();
    request.current = controller;
    setPatch({ status: "pending" });
    const staleReview = props.patchReview && !sameRevision(result, props.patchReview) ? props.patchReview : undefined;
    const answer = await preview(taskId, {
      version: 1, binding: props.binding, headSha: result.headSha, digest: result.digest,
    }, controller.signal, review || staleReview ? { includeReview: true, ...(staleReview && { sinceReview: staleReview.workId }) } : undefined)
      .catch(() => ({ status: "unavailable" } as const));
    if (controller.signal.aborted) return;
    request.current = undefined;
    const next = checkedPatch(answer, result, staleReview);
    if (next.status === "available" || next.status === "restored") requestReview.clearRefusal();
    else if (document.activeElement === trigger) compare.current?.focus();
    setPatch(next);
  }

  return (
    <>
      <GitObservationView
        {...props}
        result={result}
        onCheck={() => void check()}
        {...(review && { requestReview })}
        {...(preview && { patch: { state: patch, toggle: (trigger) => void toggle(trigger), compare } })}
      />
      {preview && "headSha" in result && result.canPreviewPatch && (
        <div className="cc-card-actions">
          <button type="button" className="cc-action" data-diff-review-open="true"
            onClick={(event) => openDiffReview({ taskId: taskIdSchema.parse(taskId), binding: props.binding, opener: event.currentTarget })}>
            {props.t("diffReview.open")}
          </button>
        </div>
      )}
      {changes && "headSha" in result && result.canBringIn && (
        <AgentChanges key={`${result.headSha} ${result.digest}`} taskId={taskId} binding={props.binding} actions={changes} t={props.t} />
      )}
    </>
  );
}

export function GitObservationView({ binding, ordinal, multiple, result, onCheck, patch, patchReview, requestReview, t, locale }: ObservationProps & {
  result: State;
  onCheck: () => void;
  patch?: PatchControls;
  requestReview?: ReturnType<typeof usePatchReview>;
}): ReactElement {
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" });
  const repository = fillMessage(t("blocks.git.repository"), { ordinal, id: binding.repositoryId.slice(0, 12) });
  const check = t("blocks.git.check");
  const checked = "headSha" in result ? result : undefined;
  const label = (snapshot: Snapshot) => ({
    at: when.format(new Date(snapshot.observedAt)),
    head: displayHash(snapshot.headSha, binding.headSha, checked?.headSha, patchReview?.headSha),
    digest: displayHash(snapshot.digest, binding.digest, checked?.digest, patchReview?.digest),
  });
  // The host compares with the original edit. The reviewer may have seen a later revision.
  const changedSinceCheck = patch?.state.status === "changed" || requestReview?.status === "changed";
  const reviewMatch = patchReview && checked && !changedSinceCheck
    ? sameRevision(checked, patchReview) ? "current" : "stale"
    : undefined;
  const preview = patch && checked?.canPreviewPatch
    ? { ...patch, state: checkedPatch(patch.state, checked, reviewMatch === "stale" ? patchReview : undefined) }
    : undefined;
  const comparison = changedSinceCheck ? null : "headSha" in result
    ? fillMessage(t(reviewMatch ? `blocks.patchReview.${reviewMatch}` : result.status === "current" ? "blocks.git.current" :
      result.headSha === binding.headSha ? "blocks.git.sameHead" : "blocks.git.stale"), label(result))
    : result.status === "idle" ? null
    : t(result.status === "unavailable" && result.why === "repository" ? "blocks.git.repository-inside" : `blocks.git.${result.status}`);
  return (
    <div data-git-observation={ordinal} style={{ overflowWrap: "anywhere" }}>
      <p className="cc-freshness" style={{ margin: 0 }} data-git-recorded="true">
        {multiple && <strong>{repository} · </strong>}
        {patchReview && <strong>{t("blocks.patchReview.original")} · </strong>}
        {fillMessage(t("blocks.git.recorded"), { ...label(binding), base: binding.baseSha.slice(0, 12) })}
      </p>
      {patchReview && (
        <div className="cc-card-stack" data-patch-review="true" aria-live="off">
          <strong>{fillMessage(t("blocks.patchReview.reviewed"), label(patchReview))}</strong>
          <pre className="cc-viewer-file-preview" tabIndex={0} data-patch-review-findings="true" aria-label={t("blocks.patchReview.findings")}>
            {patchReview.findings}
          </pre>
          <p className="cc-freshness" style={{ margin: 0 }}>
            {patchReview.tokens === undefined ? patchReview.model : fillMessage(t("blocks.patchReview.usage"), {
              model: patchReview.model, tokens: patchReview.tokens.toLocaleString(locale),
            })}
            {patchReview.estimatedCostUsd !== undefined && fillMessage(t("blocks.patchReview.cost"), {
              cost: patchReview.estimatedCostUsd.toLocaleString(locale, { style: "currency", currency: "USD", maximumSignificantDigits: 4 }),
            })}
          </p>
        </div>
      )}
      <div className="cc-card-actions">
        <button
          ref={patch?.compare}
          type="button"
          className="cc-action"
          data-diff-status={result.status}
          aria-label={multiple ? `${check} · ${repository}` : undefined}
          aria-disabled={result.status === "pending"}
          onClick={onCheck}
        >
          {check}
        </button>
        <LiveNote phase={PHASE[reviewMatch ?? result.status]} data-git-comparison={result.status} data-patch-review-comparison={reviewMatch}>
          {comparison && multiple ? `${repository} · ${comparison}` : comparison}
        </LiveNote>
      </div>
      {preview && <SelectedPatch controls={preview} base={binding.baseSha} when={when} t={t} />}
      {requestReview && <PatchReviewRequest controls={requestReview} t={t}
        canReview={preview?.state.status === "available" && !!preview.state.canReview} />}
    </div>
  );
}

function SelectedPatch({ controls: { state, toggle }, base, when, t }: {
  controls: PatchControls;
  base: string;
  when: Intl.DateTimeFormat;
  t: Labels["t"];
}): ReactElement {
  const open = state.status === "pending" || "headSha" in state;
  const changes = "headSha" in state ? state.sinceReview : undefined;
  const caption = "headSha" in state
    ? fillMessage(t(`blocks.selectedPatch.${state.status}`), { base: base.slice(0, 12), at: when.format(new Date(state.observedAt)) })
    : state.status === "closed" ? null
    : t(state.status === "unavailable" && state.why !== undefined ? `blocks.selectedPatch.why.${state.why}` : `blocks.selectedPatch.${state.status}`);
  return (
    <div className="cc-card-stack" aria-live="off">
      <div className="cc-card-actions">
        {(open || state.status === "closed") && (
          <button
            type="button"
            className="cc-action"
            data-selected-patch-open={open ? undefined : "true"}
            data-selected-patch-close={open ? "true" : undefined}
            aria-expanded={open}
            onClick={(event) => toggle(event.currentTarget)}
          >
            {t(open ? "blocks.selectedPatch.hide" : "blocks.selectedPatch.open")}
          </button>
        )}
        <LiveNote phase={changes?.status === "unavailable" ? "partial" : PHASE[state.status]}
          data-selected-patch-status={state.status} data-since-review-status={changes?.status}>
          {changes ? t(`blocks.sinceReview.${changes.status}`) : caption}
          {state.status === "restored" && ` · ${caption}`}
        </LiveNote>
      </div>
      {changes?.status === "available" && (
        <pre className="cc-viewer-file-preview" tabIndex={0} data-since-review-patch="true" aria-label={t("blocks.sinceReview.available")}>
          {changes.patch}
        </pre>
      )}
      {changes && state.status === "available" && <p className="cc-freshness" style={{ margin: 0 }}>{caption}</p>}
      {state.status === "available" && (
        <pre className="cc-viewer-file-preview" tabIndex={0} data-selected-patch="true" aria-label={t("blocks.selectedPatch.label")}>
          {state.patch}
        </pre>
      )}
    </div>
  );
}
