import { memo, type ReactElement } from "react";

import { taskIdSchema, taskSummaryCardSchema, textBlockSchema } from "@clarkcant/contracts";
import type { GatewayClient, Timeline, TimelineMessage } from "./api.ts";
import { TranscriptRow } from "./transcript-row.tsx";
import { renderBlock, type BlockActions, type SurfaceBlockRef } from "./blocks.tsx";
import { echoesCommandReceipt } from "./command-receipts.ts";
import { repeatsDrawnSurface } from "./surface-refs.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { useLocale, useT } from "./i18n/locale-context.tsx";
import { SurfaceViewScope, useSurfaceViewState } from "./surface-view-state.tsx";
import { WorkStepsFold } from "./work-steps-fold.tsx";
import { countsAsStep, foldWorkSteps, isWorkBlock } from "./work-steps.ts";

export interface TimelineMessageRowProps {
  message: Timeline["messages"][number];
  index: number;
  renderSurface: (props: SurfaceBlockRef) => ReactElement;
  blockActions: BlockActions;
  client: GatewayClient;
  /**
   * Whether this row is still part of the active turn.
   *
   * A settled row gets `content-visibility: auto`, which lets the browser skip layout and paint
   * for rows the reader has scrolled away from; the live row never does, because a row the browser
   * is allowed to skip painting is a row a screen reader or `aria-live` announcement may skip too,
   * and the row still streaming is the one thing on the page that must never go quiet.
   */
  settled: boolean;
}

/**
 * What the transcript says for a message the host wrote, in the reader's language.
 *
 * The stored text is the sentence the model read, and it is never shown: it is not anyone's words, and it is written in
 * whatever language the node used. A kind this build does not know still reads as the host carrying on, never as the
 * person speaking.
 */
export function hostWrittenLineKey(hostWritten: NonNullable<TimelineMessage["hostWritten"]>): MessageKey {
  if (hostWritten.kind !== "host-continuation") return "timeline.hostWritten.other";
  if (hostWritten.cause === "denied") return "timeline.hostWritten.denied";
  return hostWritten.cause === "secret-saved" ? "timeline.hostWritten.secretSaved" : "timeline.hostWritten.continuation";
}

/** Only the host's complete, single-message draft result carries a folder and branch.
 * Never infer a location from a warning's words or from the preceding row. */
function readmeLocation(message: TimelineMessage, conversationId: string | undefined) {
  const [summary, folder, branch] = message.blocks;
  if (message.role !== "assistant" || message.blocks.length !== 3 || summary?.type !== "task-summary-card" ||
    !/^msg_[a-f0-9]{64}$/u.test(message.messageId)) return;
  const card = taskSummaryCardSchema.safeParse(summary).data;
  if (!card?.readmeReview || card.readmeReview.conversationId !== conversationId || card.readmeReview.runId !== card.cardId ||
    card.outcome !== "succeeded" || card.evidence !== "verified" || !taskIdSchema.safeParse(card.taskId).success ||
    card.gitObservations || card.websitePreview || card.websiteShots) return;
  const place = textBlockSchema.safeParse(folder).data;
  const ref = textBlockSchema.safeParse(branch).data;
  if (place?.format !== "plain" || place.streaming || !place.content || ref?.format !== "plain" || ref.streaming || !ref.content) return;
  return { folder: place.content, branch: ref.content };
}

function ReadmeLocation({ folder, branch }: { folder: string; branch: string }): ReactElement {
  const t = useT();
  const [open, setOpen] = useSurfaceViewState("location.open", false);
  return (
    <details className="cc-text-alt cc-readme-location" open={open}
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
      <summary>{t("blocks.readmeReview.location")}</summary>
      <dl>
        <dt>{t("blocks.readmeReview.folder")}</dt>
        <dd><code>{folder}</code></dd>
        <dt>{t("blocks.readmeReview.branch")}</dt>
        <dd><code>{branch}</code></dd>
      </dl>
    </details>
  );
}

/**
 * One row of the transcript: a stored user or assistant message.
 *
 * Wrapped in `React.memo` so that while a turn streams — which re-renders `Conversation` on every
 * delta — a settled row with unchanged props is skipped rather than re-walked and re-rendered.
 * `renderSurface`, `blockActions` and `client` are memoized by the caller specifically so this
 * comparison is meaningful; a fresh function or object on every render would defeat the memo
 * silently, with no error to say so.
 */
function TimelineMessageRowComponent({
  message,
  index,
  renderSurface,
  blockActions,
  client,
  settled,
}: TimelineMessageRowProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  if (message.hostWritten !== undefined && message.hostWritten !== null) {
    // A quiet, centred line rather than a bubble: nobody typed it, so it must not sit where the person's words do.
    return (
      <div className="cc-row cc-host-line" data-host-written={message.hostWritten.kind}>
        <p className="cc-host-line-text">{t(hostWrittenLineKey(message.hostWritten))}</p>
      </div>
    );
  }
  // A block that only echoes a command receipt, or only names a widget a surface above already draws, is left out
  // before folding, so it neither splits a run nor counts in it.
  const location = readmeLocation(message, blockActions.readmeReview?.conversationId);
  const shown = (location ? message.blocks.slice(0, 1) : message.blocks)
    .map((block, blockIndex) => ({ block, blockIndex }))
    .filter(({ blockIndex }) => !echoesCommandReceipt(message.blocks, blockIndex) && !repeatsDrawnSurface(message.blocks, blockIndex));
  // Each block is its own surface for view state (`surface-view-state.tsx`): the message and the block's place in it,
  // which a stored message never changes, so a block scrolled away and back finds the view it was left in.
  const draw = ({ block, blockIndex }: (typeof shown)[number]): ReactElement | null => {
    const drawn = renderBlock(block, blockIndex, renderSurface, blockActions, client, t, locale);
    return drawn === null ? null : (
      <SurfaceViewScope key={drawn.key ?? blockIndex} id={`${message.messageId}#${String(blockIndex)}`}>
        {drawn}
      </SurfaceViewScope>
    );
  };
  return (
    <TranscriptRow role={message.role} index={index} settled={settled}>
      {foldWorkSteps(shown, (entry) => isWorkBlock(entry.block), (entry) => countsAsStep(entry.block)).map((run) =>
        run.kind === "item" ? (
          draw(run.item)
        ) : (
          <SurfaceViewScope key={`steps-${run.entries[0]!.item.blockIndex}`} id={`${message.messageId}#steps-${String(run.entries[0]!.item.blockIndex)}`}>
            <WorkStepsFold count={run.count} failed={run.entries.filter((entry) => entry.item.block.status === "failed").length}>
              {run.entries.map((entry) => draw(entry.item))}
            </WorkStepsFold>
          </SurfaceViewScope>
        ),
      )}
      {location && (
        <SurfaceViewScope id={`${message.messageId}#location`}>
          <ReadmeLocation {...location} />
        </SurfaceViewScope>
      )}
    </TranscriptRow>
  );
}

export const TimelineMessageRow = memo(TimelineMessageRowComponent);
