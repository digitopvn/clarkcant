import { useEffect, useRef, useState, type ReactElement } from "react";

import {
  taskIdSchema, taskSummaryCardSchema, type GitObservationBinding, type GitObservationResponse,
} from "@clarkcant/contracts";
import type { GatewayClient } from "./api.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { LiveNote } from "./surface-status.tsx";

export interface GitObservationActions {
  conversationId: string;
  contains: (block: Record<string, unknown>) => boolean;
  read: GatewayClient["checkGitObservation"];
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
  return (
    <>
      {bindings.map((binding, index) => (
        <GitObservation
          key={JSON.stringify([card.taskId, card.cardId, card.updatedAt, binding])}
          taskId={card.taskId}
          binding={binding}
          ordinal={index + 1}
          multiple={bindings.length > 1}
          read={actions.read}
          t={t}
          locale={locale}
        />
      ))}
    </>
  );
}

type State = GitObservationResponse | { status: "idle" | "pending" | "failed" };
const PHASE = {
  idle: undefined, pending: "pending", current: "success", stale: "partial", unavailable: "unavailable", failed: "error",
} as const;

interface ObservationProps extends Labels {
  binding: GitObservationBinding;
  ordinal: number;
  multiple: boolean;
}

type Snapshot = Pick<GitObservationBinding, "observedAt" | "headSha" | "digest">;

/** A changed value must still look different if the first twelve digits coincide. */
function displayHash(hash: string, other?: string): string {
  const value = hash.replace("sha256:", "");
  const short = value.slice(0, 12);
  return hash !== other && other?.replace("sha256:", "").startsWith(short) ? value : short;
}

/** The check belongs only to this view. Returning to a hidden page starts with the saved snapshot. */
export function GitObservation({ taskId, read, ...props }: ObservationProps & {
  taskId: string;
  read: GitObservationActions["read"];
}): ReactElement {
  const [result, setResult] = useState<State>({ status: "idle" });
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    function hide() {
      if (!document.hidden) return;
      request.current?.abort();
      request.current = undefined;
      setResult({ status: "idle" });
    }
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      request.current?.abort();
    };
  }, []);

  async function check(): Promise<void> {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setResult({ status: "pending" });
    try {
      const answer = await read(taskId, props.binding, controller.signal);
      if (!controller.signal.aborted) setResult(answer);
    } catch {
      if (!controller.signal.aborted) setResult({ status: "failed" });
    } finally {
      if (request.current === controller) request.current = undefined;
    }
  }

  return <GitObservationView {...props} result={result} onCheck={() => void check()} />;
}

export function GitObservationView({ binding, ordinal, multiple, result, onCheck, t, locale }: ObservationProps & {
  result: State;
  onCheck: () => void;
}): ReactElement {
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" });
  const repository = fillMessage(t("blocks.git.repository"), { ordinal, id: binding.repositoryId.slice(0, 12) });
  const check = t("blocks.git.check");
  const label = (snapshot: Snapshot, other?: Snapshot) => ({
    at: when.format(new Date(snapshot.observedAt)),
    head: displayHash(snapshot.headSha, other?.headSha),
    digest: displayHash(snapshot.digest, other?.digest),
  });
  const recorded = label(binding, "headSha" in result ? result : undefined);
  const comparison = "headSha" in result
    ? fillMessage(t(result.status === "current" ? "blocks.git.current" :
      result.headSha === binding.headSha ? "blocks.git.sameHead" : "blocks.git.stale"), label(result, binding))
    : result.status === "idle" ? null : t(`blocks.git.${result.status}`);
  return (
    <div data-git-observation={ordinal}>
      <p className="cc-freshness" style={{ margin: 0 }} data-git-recorded="true">
        {multiple && <strong>{repository} · </strong>}
        {fillMessage(t("blocks.git.recorded"), { ...recorded, base: binding.baseSha.slice(0, 12) })}
      </p>
      <div className="cc-card-actions">
        <button
          type="button"
          className="cc-action"
          data-diff-status={result.status}
          aria-label={multiple ? `${check} · ${repository}` : undefined}
          aria-disabled={result.status === "pending"}
          onClick={onCheck}
        >
          {check}
        </button>
        <LiveNote phase={PHASE[result.status]} data-git-comparison={result.status}>
          {comparison && multiple ? `${repository} · ${comparison}` : comparison}
        </LiveNote>
      </div>
    </div>
  );
}
