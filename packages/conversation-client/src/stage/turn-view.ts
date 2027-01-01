/**
 * What the stage takes out of a turn and draws somewhere of its own: the results, as cards, and the steps, as chips.
 *
 * Everything here is read from the stored messages. A block taken out is replaced by a placeholder that draws nothing,
 * so the blocks around it keep their places, and with them the view state a person left them in.
 */
import { modelNoteSchema } from "@clarkcant/contracts";

import { echoesCommandReceipt } from "../command-receipts.ts";
import { repeatsDrawnSurface } from "../surface-refs.ts";
import { sentByPerson } from "./current-turn.ts";

type Block = Record<string, unknown>;

export interface StageMessage {
  readonly messageId: string;
  readonly role: string;
  readonly blocks: Block[];
  readonly hostWritten?: unknown;
}

/** The type of a block that was taken out. No renderer knows it, so it draws nothing. */
export const LIFTED_BLOCK = "stage-lifted";

/**
 * The blocks that are something made or asked for, rather than something said. A terminal and the live control of a
 * browser or a computer stay in the transcript: they need its width.
 */
const RESULT_TYPES: ReadonlySet<string> = new Set([
  "surface",
  "artifact",
  "attachment",
  "code-diff-card",
  "task-summary-card",
  "task-progress-card",
  "task-overview-card",
  "marketplace-results",
  "project-picker-card",
  "form-card",
  "question-card",
  "approval-card",
  "command-card",
  "changelog-card",
  "feedback-card",
  "connection-card",
  "credential-card",
  "reconnect-card",
  "system-card",
]);

/** The note of which model answered: bookkeeping, drawn as one quiet line, and never a result. */
function isModelNote(block: Block): boolean {
  return block.type === "system-card" && block.subject === "connection" && block.status === "done";
}

export function isStageResult(block: Block): boolean {
  if (typeof block.type !== "string" || !RESULT_TYPES.has(block.type)) return false;
  if (isModelNote(block)) return false;
  // A website review is pointed at inside the transcript's scroll area (`website-reviews.ts`), so its card stays there.
  return block.type !== "task-summary-card" || (block.websitePreview === undefined && block.websiteShots === undefined);
}

/** A README draft is followed by the folder and branch it was written for, and the three are drawn as one. */
function isReadmeResult(message: StageMessage): boolean {
  const [first] = message.blocks;
  return message.blocks.length === 3 && first?.type === "task-summary-card" && first.readmeReview !== undefined;
}

/** One card on the stage: a block of a message, or the whole message when its blocks only make sense together. */
export interface StageResult<M extends StageMessage = StageMessage> {
  readonly key: string;
  readonly message: M;
  /** Absent when the whole message is the card. */
  readonly blockIndex?: number;
}

export function resultsIn<M extends StageMessage>(messages: readonly M[], from: number, to: number): StageResult<M>[] {
  const results: StageResult<M>[] = [];
  for (const message of messages.slice(Math.max(from, 0), to)) {
    if (message.role !== "assistant" || (message.hostWritten !== undefined && message.hostWritten !== null)) continue;
    if (isReadmeResult(message)) {
      if (isStageResult(message.blocks[0]!)) results.push({ key: message.messageId, message });
      continue;
    }
    message.blocks.forEach((block, blockIndex) => {
      if (!isStageResult(block) || echoesCommandReceipt(message.blocks, blockIndex) || repeatsDrawnSurface(message.blocks, blockIndex)) return;
      results.push({ key: `${message.messageId}#${String(blockIndex)}`, message, blockIndex });
    });
  }
  return results;
}

/**
 * What a turn made. It stays on the stage until a later turn makes something new, so a follow-up never clears the card
 * it is about. Questions, approvals, command answers and host notices are part of the talk and go with their turn.
 */
const MADE_TYPES: ReadonlySet<string> = new Set([
  "surface",
  "artifact",
  "attachment",
  "code-diff-card",
  "task-summary-card",
  "task-progress-card",
  "task-overview-card",
  "marketplace-results",
  "project-picker-card",
  "changelog-card",
]);

function blockOf(result: StageResult): Block | undefined {
  return result.message.blocks[result.blockIndex ?? 0];
}

function isMade(result: StageResult): boolean {
  const type = blockOf(result)?.type;
  return typeof type === "string" && MADE_TYPES.has(type);
}

/**
 * The most results the stage holds; older ones stay in their rows. Loaded messages that hold nothing the person sent
 * are all one turn, and without a bound the stage would lift every result in them.
 */
export const MOST_STAGE_RESULTS = 12;

/**
 * The results the stage holds, in the order they were made: those of the turn starting at `turnStart`; when it has made
 * nothing yet, the ones the newest turn that made something left; and a question the person has just answered, while
 * its answer is being handled.
 */
export function stageResults<M extends StageMessage>(
  messages: readonly M[],
  turnStart: number,
  answeredQuestions: readonly string[] = [],
): StageResult<M>[] {
  const current = resultsIn(messages, turnStart, messages.length);
  const kept: StageResult<M>[] = [];
  if (!current.some(isMade)) {
    let to = Math.min(turnStart, messages.length);
    while (to > 0 && kept.length === 0) {
      let from = to - 1;
      while (from > 0 && !sentByPerson(messages[from]!)) from -= 1;
      kept.push(...resultsIn(messages, from, to).filter(isMade));
      to = from;
    }
  }
  const asked = turnStart < messages.length && sentByPerson(messages[turnStart]!) ? messages.slice(0, turnStart).findLastIndex(sentByPerson) : -1;
  const answered =
    asked < 0
      ? []
      : resultsIn(messages, asked, turnStart).filter((result) => {
          const block = blockOf(result);
          return (
            (block?.type === "question-card" || block?.type === "form-card") &&
            typeof block.questionId === "string" &&
            answeredQuestions.includes(block.questionId)
          );
        });
  const earlier = [...kept, ...answered.filter((result) => !kept.some((other) => other.key === result.key))];
  const at = new Map(messages.map((message, index) => [message.messageId, index]));
  earlier.sort((a, b) => at.get(a.message.messageId)! - at.get(b.message.messageId)! || (a.blockIndex ?? 0) - (b.blockIndex ?? 0));
  return [...earlier, ...current].slice(-MOST_STAGE_RESULTS);
}

/** A message from an earlier turn, down to the results it left on the stage. */
export function onlyResults<M extends StageMessage>(message: M, keys: ReadonlySet<string>): M {
  if (keys.has(message.messageId)) return message;
  return {
    ...message,
    blocks: message.blocks.map((block, blockIndex) => (keys.has(`${message.messageId}#${String(blockIndex)}`) ? block : { type: LIFTED_BLOCK })),
  };
}

export type StepStatus = "running" | "done" | "failed";

export interface TurnStep {
  readonly key: string;
  /** The node's own words for what the step was for. */
  readonly label: string;
  readonly status: StepStatus;
  /** Only when the node recorded both ends. */
  readonly durationMs?: number;
}

function durationOf(block: Block): number | undefined {
  if (typeof block.startedAt !== "string" || typeof block.endedAt !== "string") return undefined;
  const ms = Date.parse(block.endedAt) - Date.parse(block.startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

export function turnSteps(messages: readonly StageMessage[], from: number): TurnStep[] {
  const steps: TurnStep[] = [];
  for (const message of messages.slice(Math.max(from, 0))) {
    if (message.role !== "assistant") continue;
    message.blocks.forEach((block, blockIndex) => {
      if (block.type !== "tool-activity" || typeof block.label !== "string") return;
      const status: StepStatus = block.status === "failed" ? "failed" : block.status === "running" ? "running" : "done";
      const durationMs = durationOf(block);
      steps.push({ key: `${message.messageId}#${String(blockIndex)}`, label: block.label, status, ...(durationMs === undefined ? {} : { durationMs }) });
    });
  }
  return steps;
}

/** How long the node measured the turn as taking, from its note of which model answered. */
export function turnElapsedMs(messages: readonly StageMessage[], from: number): number | undefined {
  let elapsed: number | undefined;
  for (const message of messages.slice(Math.max(from, 0))) {
    for (const block of message.blocks) {
      if (!isModelNote(block)) continue;
      const note = modelNoteSchema.safeParse(block.modelNote);
      if (note.success) elapsed = note.data.elapsedMs;
    }
  }
  return elapsed;
}

/** A model note saying a fallback answered is a warning, so it stays on screen whatever else is shown. */
function isQuietModelNote(block: Block): boolean {
  if (!isModelNote(block)) return false;
  const note = modelNoteSchema.safeParse(block.modelNote);
  return note.success && note.data.fallback === undefined;
}

export interface Lifting {
  /** The cards drawn on the stage, taken out of the transcript. */
  readonly results: ReadonlySet<string>;
  /** Messages from this index on have their steps drawn as chips; `undefined` leaves every step where it is. */
  readonly stepsFrom: number | undefined;
}

/** A message without what the stage draws elsewhere. The same object is returned when nothing is taken out. */
export function withoutLifted<M extends StageMessage>(message: M, index: number, lifting: Lifting): M {
  if (message.role !== "assistant") return message;
  const chips = lifting.stepsFrom !== undefined && index >= lifting.stepsFrom;
  const timed = chips && message.blocks.some((block) => block.type === "tool-activity") && message.blocks.some(isQuietModelNote);
  const whole = lifting.results.has(message.messageId);
  let taken = false;
  const blocks = message.blocks.map((block, blockIndex) => {
    const lifted = (at: number): boolean => lifting.results.has(`${message.messageId}#${String(at)}`);
    // A reference that only repeats a card says nothing on its own, so it goes with the card it repeats.
    const repeats =
      (block.type === "widget-ref" && message.blocks.some((other, at) => other.type === "surface" && lifted(at) && repeatsDrawnSurface(message.blocks, blockIndex))) ||
      (blockIndex > 0 && lifted(blockIndex - 1) && echoesCommandReceipt(message.blocks, blockIndex));
    // The note is only dropped where the chips say the same time.
    const out = whole || lifted(blockIndex) || repeats || (chips && block.type === "tool-activity") || (timed && isQuietModelNote(block));
    if (!out) return block;
    taken = true;
    return { type: LIFTED_BLOCK };
  });
  return taken ? { ...message, blocks } : message;
}

/** A short name for a card, for the chat to say what is on the stage: its own words, or none. */
export function resultTitle(result: StageResult): string | undefined {
  const block = result.message.blocks[result.blockIndex ?? 0];
  if (block === undefined) return undefined;
  const snapshot = typeof block.snapshot === "object" && block.snapshot !== null ? (block.snapshot as Block) : {};
  const title = [block.title, block.goal, block.label, block.summary, block.filename, snapshot.textAlternative].find(
    (value): value is string => typeof value === "string" && value.trim() !== "",
  );
  if (title === undefined) return undefined;
  const line = title.trim().split("\n")[0]!;
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/** Markdown as one run of plain words, for the line beside the Orb. */
function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gmu, "")
    .replace(/[*_`~]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

export interface Headline {
  readonly head: string;
  readonly detail: string;
}

/** What Clark last said, as its first sentence and the rest. */
export function replyHeadline(messages: readonly StageMessage[]): Headline | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (sentByPerson(message)) return undefined;
    if (message.role !== "assistant") continue;
    const said = message.blocks
      .filter((block) => block.type === "text" && typeof block.content === "string")
      .map((block) => plainText(block.content as string))
      .join(" ")
      .trim();
    if (said === "") continue;
    const end = /[.!?…](?=\s)/u.exec(said);
    return end === null ? { head: said, detail: "" } : { head: said.slice(0, end.index + 1), detail: said.slice(end.index + 1).trim() };
  }
  return undefined;
}

/** A sentence as it is compared with what the microphone heard. */
export function sameWords(text: string): string {
  return plainText(text).toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
