import { useEffect, useEffectEvent, useId, useRef, useState, type ReactElement } from "react";

import type { GitObservationBinding, SelectedPatchResponse, SelectedPatchReviewResponse } from "@clarkcant/contracts";
import type { GatewayClient } from "./api.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { LiveNote } from "./surface-status.tsx";

export interface PatchReviewActions {
  start: GatewayClient["reviewSelectedPatch"];
  stop: GatewayClient["cancelWork"];
  read: (workId: string, signal: AbortSignal) => ReturnType<GatewayClient["backgroundWorkState"]>;
  refresh: () => void;
  hasFindings: (taskId: string, workId: string) => boolean;
}

type WorkState = NonNullable<Awaited<ReturnType<PatchReviewActions["read"]>>>;
type Status = SelectedPatchReviewResponse["status"] | "idle" | "sending" | "unknown" | "reported" |
  "stopping" | "requested" | "dequeued" | "already-ended" | "stopFailed" | "unconfirmed" | "checking" | WorkState;
type Revision = Pick<GitObservationBinding, "headSha" | "digest">;
type Attempt = { status: Status; workId?: string; revision?: Revision };

const PHASE = {
  idle: undefined, sending: "loading", unknown: "partial", changed: "partial", unavailable: "unavailable",
  busy: "unavailable", running: "pending", queued: "pending", reported: "partial", stopping: "loading",
  requested: "pending", stopped: "cancelled", dequeued: "cancelled", "already-ended": "partial", stopFailed: "error",
  done: "partial", failed: "error", interrupted: "partial", unconfirmed: "partial", checking: "loading",
} as const;

function ended(status: Status) {
  return status === "reported" || status === "done" || status === "failed" || status === "interrupted" ||
    status === "stopped" || status === "dequeued" || status === "already-ended";
}

/** There can be only one active review for the task. A refused or uncertain start belongs to one revision. */
export function reviewForPreview(attempt: Attempt, displayed: Revision | undefined, uncertain: readonly Revision[] = []) {
  const matches = (revision: Revision) => !!displayed && revision.headSha === displayed.headSha && revision.digest === displayed.digest;
  const different = !!displayed && !!attempt.revision && !matches(attempt.revision);
  const outstanding = attempt.status === "sending" || (!!attempt.workId && !ended(attempt.status));
  let status = attempt.status;
  if (!outstanding && different) status = "idle";
  if (!outstanding && uncertain.some(matches)) status = "unknown";
  return { status, previous: different && outstanding, showStop: outstanding && !!attempt.workId };
}

/** Read one accepted run at a time. A missing entry or lost connection never proves that work ended. */
export function watchPatchReview(
  workId: string, read: PatchReviewActions["read"], update: (status: WorkState | "unconfirmed") => void,
) {
  const controller = new AbortController();
  let misses = 0;
  let remaining = 240;
  let timer = setTimeout(check, 1_000);
  async function check() {
    const next = await read(workId, controller.signal).catch(() => undefined);
    if (controller.signal.aborted) return;
    if (next && ended(next)) return update(next);
    misses = next ? 0 : misses + 1;
    if (misses === 3 || --remaining === 0) return update("unconfirmed");
    if (next) update(next);
    timer = setTimeout(check, 5_000);
  }
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}

/** Hiding the local patch must neither cancel the work nor lose its Stop receipt. */
export function usePatchReview(
  taskId: string, binding: GitObservationBinding, actions: PatchReviewActions | undefined,
  displayed: Extract<SelectedPatchResponse, { status: "available" }> | undefined,
) {
  const [state, setState] = useState<Attempt>({ status: "idle" });
  const [uncertain, setUncertain] = useState<readonly Revision[]>([]);
  const pending = useRef(false);
  const { workId } = state;
  if (workId && state.status !== "reported" && actions?.hasFindings(taskId, workId)) {
    setState({ ...state, status: "reported" });
  }
  const { status, previous, showStop } = reviewForPreview(state, displayed, uncertain);
  const canStop = status === "queued" || status === "running" || status === "stopFailed" ||
    status === "unconfirmed" || status === "checking";
  const watching = showStop && status !== "stopping" && status !== "unconfirmed" ? workId : undefined;
  // Timeline changes recreate the actions. Keep a single bounded poll for this work ID across those renders.
  const read = useEffectEvent((id: string, signal: AbortSignal) => actions?.read(id, signal) ?? Promise.resolve(undefined));
  const update = useEffectEvent((id: string, next: WorkState | "unconfirmed") => {
    if (watching !== id || pending.current) return;
    if (ended(next)) actions?.refresh();
    if ((next === "running" || next === "queued") && (status === "requested" || status === "stopFailed")) return;
    if (next !== state.status) setState({ ...state, status: next });
  });
  useEffect(() => {
    if (watching) return watchPatchReview(watching, read, (next) => update(watching, next));
    return;
  }, [watching]);

  async function start() {
    if (!actions || !displayed?.canReview || (status !== "idle" && !ended(status)) || pending.current) return;
    const revision = { headSha: displayed.headSha, digest: displayed.digest };
    pending.current = true;
    setState({ status: "sending", revision });
    try {
      const answer = await actions.start(taskId, { version: 1, binding, ...revision });
      setState({ ...answer, revision });
    } catch {
      // A timeout can follow a successful dispatch. Never replay a write on a lost response.
      setUncertain((prior) => [...prior, revision]);
      setState({ status: "unknown", revision });
    } finally {
      pending.current = false;
    }
  }

  async function stop() {
    if (!actions || !workId || !canStop || pending.current) return;
    pending.current = true;
    setState({ ...state, status: "stopping" });
    try {
      const reply = await actions.stop(workId);
      const confirmed = reply.workId === workId && ["requested", "stopped", "dequeued", "already-ended"].includes(reply.outcome);
      setState({ ...state, status: confirmed ? reply.outcome : "stopFailed" });
      if (confirmed && reply.outcome !== "requested") actions.refresh();
    } catch {
      setState({ ...state, status: "stopFailed" });
    } finally {
      pending.current = false;
    }
  }

  return {
    status, previous, canStop, showStop, start, stop,
    check: () => setState((current) => current.status === "unconfirmed" && current.workId
      ? { ...current, status: "checking" } : current),
    clearRefusal: () => setState((current) =>
      current.status === "changed" || current.status === "busy" || current.status === "unavailable"
        ? { status: "idle" } : current),
  };
}

export function PatchReviewRequest({ controls, canReview, t }: {
  controls: ReturnType<typeof usePatchReview>;
  canReview: boolean;
  t: (key: MessageKey) => string;
}): ReactElement | null {
  const description = useId();
  const [stopFocused, setStopFocused] = useState(false);
  const { status } = controls;
  if (!canReview && status === "idle" && !stopFocused) return null;
  return (
    <div className="cc-card-actions">
      {canReview && <>
        <p className="cc-freshness" id={description} style={{ margin: 0 }}>{t("blocks.patchReview.explain")}</p>
        <button type="button" className="cc-action" data-patch-review-request="true"
          aria-describedby={description} aria-disabled={status !== "idle" && !ended(status)} onClick={() => void controls.start()}>
          {t(ended(status) ? "blocks.patchReview.again" : "blocks.patchReview.request")}
        </button>
      </>}
      {(status === "unconfirmed" || status === "checking") && (
        <button type="button" className="cc-action" aria-disabled={status === "checking"} onClick={controls.check}>
          {t("blocks.patchReview.check")}
        </button>
      )}
      {(controls.showStop || stopFocused) && (
        <button type="button" className="cc-action" data-patch-review-stop="true"
          onFocus={() => setStopFocused(true)} onBlur={() => setStopFocused(false)}
          aria-disabled={!controls.canStop} onClick={() => void controls.stop()}>
          {t("blocks.patchReview.stop")}
        </button>
      )}
      <LiveNote phase={PHASE[status]} data-patch-review-status={status}>
        {controls.previous && t("blocks.patchReview.previous")}
        {status !== "idle" && t(`blocks.patchReview.${status}`)}
      </LiveNote>
    </div>
  );
}
