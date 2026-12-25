/**
 * What the stage draws from a turn outside the transcript: the cards, the steps as chips, the reply beside the small
 * Orb, and in the drawer the way back to a card that is on the stage.
 *
 * A card is the same block drawn by the same renderer under the same view-state scope, so its actions, its open folds
 * and a live widget's frame are the ones it had in the transcript.
 */
import { memo, useLayoutEffect, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";

import { readableDuration, renderBlock, type BlockActions, type SurfaceBlockRef } from "../blocks.tsx";
import type { GatewayClient, Timeline } from "../api.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { SurfaceViewScope } from "../surface-view-state.tsx";
import { TimelineMessageRow } from "../TimelineMessageRow.tsx";
import type { StageSlots } from "./stage-presence.ts";
import { resultTitle, type Headline, type StageResult, type TurnStep } from "./turn-view.ts";

export interface ResultRendering {
  renderSurface: (props: SurfaceBlockRef) => ReactElement;
  blockActions: BlockActions;
  client: GatewayClient;
}

type Result = StageResult<Timeline["messages"][number]>;

type CardProps = ResultRendering & { result: Result; order: number };

function ResultCardComponent({ result, order, renderSurface, blockActions, client }: CardProps): ReactElement | null {
  const t = useT();
  const locale = useLocale();
  const block = result.blockIndex === undefined ? undefined : result.message.blocks[result.blockIndex];
  return (
    <div
      className="cc-onstage-result"
      data-stage-result={result.key}
      data-result-type={typeof block?.type === "string" ? block.type : "message"}
      // What is playing in it is followed by the message it belongs to (`stage-transcript.tsx`).
      data-stage-message={result.message.messageId}
      tabIndex={-1}
      // Both columns become one list beside the open chat; this keeps that list in the order the results were made.
      style={{ order }}
    >
      {block === undefined || result.blockIndex === undefined ? (
        <TimelineMessageRow message={result.message} index={0} renderSurface={renderSurface} blockActions={blockActions} client={client} settled={false} />
      ) : (
        <SurfaceViewScope id={result.key}>{renderBlock(block, result.blockIndex, renderSurface, blockActions, client, t, locale)}</SurfaceViewScope>
      )}
    </div>
  );
}

/** A streaming reply re-renders the transcript with every token; a card whose own message did not change stays as it is. */
const ResultCard = memo(
  ResultCardComponent,
  (a, b) =>
    a.result.key === b.result.key &&
    a.result.message === b.result.message &&
    a.result.blockIndex === b.result.blockIndex &&
    a.order === b.order &&
    a.renderSurface === b.renderSurface &&
    a.blockActions === b.blockActions &&
    a.client === b.client,
);

/** The cards in the two columns, dealt left then right so they read in the order they were made. */
export function StageCards({
  slots,
  results,
  sides,
  ...rendering
}: ResultRendering & { slots: StageSlots; results: readonly Result[]; sides: ReadonlyMap<string, number> }): ReactElement {
  return (
    <>
      {[slots.start, slots.end].map((slot, side) =>
        slot === null
          ? null
          : createPortal(
              results.flatMap((result, index) =>
                (sides.get(result.key) ?? index % 2) === side ? [<ResultCard key={result.key} order={index} result={result} {...rendering} />] : [],
              ),
              slot,
              String(side),
            ),
      )}
    </>
  );
}

export function StageHeadline({ slot, headline }: { slot: HTMLElement | null; headline: Headline | undefined }): ReactElement | null {
  if (slot === null || headline === undefined) return null;
  return createPortal(
    <>
      <p className="cc-onstage-headline-main">{headline.head}</p>
      {headline.detail !== "" && <p className="cc-onstage-headline-detail">{headline.detail}</p>}
    </>,
    slot,
  );
}

const STEP_MARKS = { done: "✓", failed: "✕", running: "…" } as const;

/** The turn's real steps. Pressing one opens the chat, where its arguments and result are. */
export function StageSteps({
  steps,
  elapsedMs,
  onOpen,
}: {
  steps: readonly TurnStep[];
  elapsedMs: number | undefined;
  onOpen: () => void;
}): ReactElement | null {
  const t = useT();
  const locale = useLocale();
  if (steps.length === 0) return null;
  const took = (ms: number): string => readableDuration(ms, locale, t("settings.ai.turnCap.seconds"));
  return (
    <ul className="cc-onstage-steps" aria-label={t("stage.steps")} data-stage-steps={steps.length}>
      {steps.map((step) => (
        <li key={step.key}>
          <button type="button" className="cc-onstage-step" data-step-status={step.status} title={`${step.label} · ${t("stage.steps.open")}`} onClick={onOpen}>
            <span className="cc-onstage-step-mark" aria-hidden="true">
              {STEP_MARKS[step.status]}
            </span>
            <span className="cc-onstage-step-label">{step.label}</span>
            <span className="cc-sr-only">
              {t(step.status === "failed" ? "stage.steps.failed" : step.status === "running" ? "stage.steps.running" : "stage.steps.done")}
            </span>
            {step.durationMs !== undefined && <span className="cc-onstage-step-time">{took(step.durationMs)}</span>}
          </button>
        </li>
      ))}
      {elapsedMs !== undefined && (
        <li className="cc-onstage-elapsed" data-stage-elapsed="true">
          {fillMessage(t("stage.steps.elapsed"), { time: took(elapsedMs) })}
        </li>
      )}
    </ul>
  );
}

/** The headings the cards on the stage are drawn with, by card. A card may draw its heading after it first appears. */
function useCardTitles(slots: StageSlots | undefined, results: readonly Result[]): ReadonlyMap<string, string> {
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map());
  const keys = results.map((result) => result.key).join();
  useLayoutEffect(() => {
    const columns = [slots?.start, slots?.end].filter((column): column is HTMLElement => column instanceof HTMLElement);
    const read = (): void => {
      const found = new Map<string, string>();
      for (const column of columns) {
        for (const card of column.querySelectorAll<HTMLElement>("[data-stage-result]")) {
          const title = card.querySelector(".cc-card-title")?.textContent?.trim();
          if (title !== undefined && title !== "") found.set(card.dataset.stageResult ?? "", title);
        }
      }
      setTitles((before) => (before.size === found.size && [...found].every(([key, title]) => before.get(key) === title) ? before : found));
    };
    read();
    const watch = new MutationObserver(read);
    for (const column of columns) watch.observe(column, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [keys, slots]);
  return titles;
}

/** In the drawer, where a card that is on the stage would have been. */
export function StageReferences({ slots, results }: { slots: StageSlots | undefined; results: readonly Result[] }): ReactElement | null {
  const t = useT();
  const titles = useCardTitles(slots, results);
  if (results.length === 0) return null;
  return (
    <div className="cc-onstage-refs">
      {results.map((result) => (
        <button
          key={result.key}
          type="button"
          className="cc-onstage-ref"
          data-stage-ref={result.key}
          onClick={() => document.querySelector<HTMLElement>(`[data-stage-result="${CSS.escape(result.key)}"]`)?.focus()}
        >
          <span className="cc-onstage-ref-mark" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
              <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />
            </svg>
          </span>
          <span className="cc-onstage-ref-title">{titles.get(result.key) ?? resultTitle(result) ?? t("stage.results.card")}</span>
          <span className="cc-onstage-ref-note">{t("stage.results.onStage")}</span>
        </button>
      ))}
    </div>
  );
}
