import {
  MEMORY_BRIEF_MAX_CHARS,
  MEMORY_BRIEF_MAX_ROWS,
  MEMORY_TEXT_MAX_CHARS,
  memoryRecordSchema,
  redactSecrets,
  type MemoryKind,
  type MemoryRecord,
  type MemoryScope,
  type MessageRecord,
} from "@clarkcant/contracts";
import {
  clearForgotten,
  countEarlierRevisions,
  countMemoryRecordsForBrief,
  deleteMemoryRecord,
  forgottenAt,
  getConversation,
  getMemoryRecord,
  insertMemoryRecord,
  latestMessages,
  listMemoryRecords,
  memoryRecordsForBrief,
  transaction,
  type Database,
  type GivenNote,
  type MemoryRecordInput,
} from "@clarkcant/storage";

import { conversationLabel } from "./composer-suggestions.ts";
import { isOwnerSpeaking, type EvidenceDeps } from "./memory-evidence.ts";
import { forgetNotes, ownText } from "./memory-forgetting.ts";
import { asksNotToKeep, forgetRequest, givesSecret, noteDigest, ownSentences, relationOf, saysAllOf } from "./memory-words.ts";

/**
 * What the node remembers, and what it is willing to put in front of the model.
 *
 * Two rules decide everything here. Nothing is written before it has been redacted, because a secret that reaches
 * this table is a secret in a prompt on every later turn. And the brief is read fresh on each turn rather than
 * cached in the process, so a record somebody deletes stops being sent immediately instead of at the next
 * restart - which is what "see the source, then delete" has to mean to be true.
 */

export interface MemoryDeps {
  db: Database;
  /** The instant a record is written. Injected, so a brief's ordering is testable. */
  now: () => string;
  /** Ids come from the node's own generator, as everywhere else. */
  newId: (prefix: string) => string;
}

export interface RememberInput {
  principalId: string;
  conversationId: string;
  kind: MemoryKind;
  scope: MemoryScope;
  text: string;
  /** The message of the owner's this rests on, and when they said it. Only when the turn knew which one it was. */
  sourceMessageId?: string | undefined;
  saidAt?: string | undefined;
}

/** What the model is told when it tries to remember something that cannot be remembered. */
export type RememberOutcome = MemoryRecord | { refused: string };

/**
 * Write one thing down.
 *
 * Refusal is an answer rather than a throw: the caller is a tool the model invoked, and a model told why something
 * could not be remembered can say so, where a thrown error becomes a failed turn.
 */
export function rememberMemory(deps: MemoryDeps, input: RememberInput): RememberOutcome {
  // Redaction happens before the length check, because redacting shortens: a note that is too long only because
  // of a pasted key becomes storable once the key is gone.
  const text = redactSecrets(input.text).trim();
  if (text.length === 0) return { refused: "không có gì để ghi nhớ" };
  if (givesSecret(text)) return { refused: "đó là mật khẩu, mã PIN hoặc khoá; những thứ này không được ghi nhớ" };
  if (text.length > MEMORY_TEXT_MAX_CHARS) {
    return { refused: `một điều ghi nhớ tối đa ${MEMORY_TEXT_MAX_CHARS} ký tự` };
  }

  return transaction(deps.db, () => write(deps, input, text));
}

function write(deps: MemoryDeps, input: RememberInput, text: string): RememberOutcome {
  const digest = noteDigest(text);
  const removed = forgottenAt(deps.db, input.principalId, digest);
  if (removed !== undefined) {
    // Clark deciding to write down something the person removed is not the person asking for it back.
    if (!saidAgain(deps.db, input.conversationId, text, removed)) {
      return { refused: "người dùng đã xoá điều này; chỉ ghi lại khi chính họ nói lại" };
    }
    clearForgotten(deps.db, input.principalId, digest);
  }
  // Said twice is still one thing to remember.
  const known = listMemoryRecords(deps.db, { principalId: input.principalId }).find((note) => noteDigest(note.text) === digest &&
    (note.scope === "node" || (input.scope === "conversation" && note.conversationId === input.conversationId)));
  if (known !== undefined) return toRecord(known);

  const record = memoryRecordSchema.parse({
    memoryId: deps.newId("mem"),
    kind: input.kind,
    scope: input.scope,
    text,
    ...(input.sourceMessageId === undefined ? {} : { sourceMessageId: input.sourceMessageId }),
    ...(input.saidAt === undefined ? {} : { saidAt: input.saidAt }),
    sourceConversationId: input.conversationId,
    at: deps.now(),
  });

  insertMemoryRecord(deps.db, {
    memoryId: record.memoryId,
    principalId: input.principalId,
    conversationId: input.conversationId,
    ...(record.sourceMessageId === undefined ? {} : { sourceMessageId: record.sourceMessageId }),
    kind: record.kind,
    scope: record.scope,
    text: record.text,
    at: record.at,
    ...(record.saidAt === undefined ? {} : { saidAt: record.saidAt }),
  });

  return record;
}

/** Whether the person themselves said this in the conversation after it was removed. */
function saidAgain(db: Database, conversationId: string, text: string, removed: string): boolean {
  return latestMessages(db, conversationId, 6).some((message) =>
    message.role === "user" && message.origin === "person" && message.createdAt > removed &&
    ownSentences(ownText(message)).some((sentence) => relationOf(sentence, text) !== "unrelated"));
}

/** Everything this person's node remembers, newest first, each with the conversation it came from by name. */
export function listMemories(deps: MemoryDeps, principalId: string): MemoryRecord[] {
  const titles = conversationTitles(deps.db);
  const earlier = countEarlierRevisions(deps.db, principalId);
  return listMemoryRecords(deps.db, { principalId }).map((row) => toRecord(row, titles(row.conversationId), earlier.get(row.memoryId)));
}

/**
 * What a conversation is called in the words that say where something came from; nothing when it was deleted.
 *
 * The same name the conversation picker shows, so a person finds it there: most are never given a title, and "you said
 * this in “Conversation”" points at nothing.
 */
export function conversationTitles(db: Database): (conversationId: string) => string | undefined {
  const known = new Map<string, string | undefined>();
  return (conversationId) => {
    if (!known.has(conversationId)) {
      const conversation = getConversation(db, conversationId);
      const label = conversation === undefined ? "" : redactSecrets(conversationLabel(db, conversationId, conversation.title)).slice(0, 200);
      known.set(conversationId, label === "" ? undefined : label);
    }
    return known.get(conversationId);
  };
}

/** How much is remembered of each kind, so a screen can say so without reading every row. */
export function memoryCounts(deps: MemoryDeps, principalId: string): Record<MemoryKind, number> {
  const all = listMemoryRecords(deps.db, { principalId });
  return {
    preference: all.filter((row) => row.kind === "preference").length,
    "project-fact": all.filter((row) => row.kind === "project-fact").length,
    decision: all.filter((row) => row.kind === "decision").length,
  };
}

/**
 * “Do not remember that”, said right after it was kept, takes the note away again. Only a note that rests on this
 * message or on the owner's one before it, and none they have changed since. Says whether anything went.
 */
export function forgetTakenBack(deps: MemoryDeps & EvidenceDeps, message: MessageRecord): boolean {
  const { db, nodeId, principalId } = deps;
  let removed = false;
  try {
    const asked = asksNotToKeep(ownText(message));
    if (asked === undefined || !isOwnerSpeaking(message, nodeId, principalId)) return false;
    // "Đừng nhớ chuyện mình thích trà" says which one. It is not about whatever else was just kept.
    const named = forgetRequest(ownText(message))?.about;
    const said = latestMessages(db, message.conversationId, 12).filter((one) => isOwnerSpeaking(one, nodeId, principalId)).map((one) => one.messageId);
    const meant = said.slice(asked === "before" ? -2 : -1);
    for (const note of listMemoryRecords(db, { principalId })) {
      if (named !== undefined && !saysAllOf(named, note.text).all) continue;
      if (note.sourceMessageId !== undefined && note.editedAt === undefined && meant.includes(note.sourceMessageId as never)) {
        removed = deleteMemory(deps, principalId, note.memoryId) || removed;
      }
    }
  } catch (cause) {
    // The message stands and still gets its answer. The note is in the settings, where the owner can remove it.
    process.stderr.write(`memory: a note the owner took back was not removed (${cause instanceof Error ? cause.message : String(cause)})\n`);
  }
  return removed;
}

/**
 * Remove one, and say whether anything went.
 *
 * It goes from the earlier versions as well, and stays gone: a background check, a file or an earlier version cannot
 * bring it back (`memory-forgetting.ts`). Only the person saying it again can.
 */
export function deleteMemory(deps: MemoryDeps, principalId: string, memoryId: string): boolean {
  return transaction(deps.db, () => {
    const note = getMemoryRecord(deps.db, memoryId);
    if (note === undefined || !deleteMemoryRecord(deps.db, principalId, memoryId)) return false;
    forgetNotes(deps.db, principalId, [note], deps.now());
    return true;
  });
}

/**
 * What to put in the prompt for one turn, or nothing at all.
 *
 * Read from the database every turn rather than kept in the process: a deletion takes effect on the next turn,
 * which is the difference between a memory the person controls and one that keeps being sent until a restart.
 *
 * The cap is stated in the text rather than swallowed, so a model that needed something left out knows it was
 * left out instead of concluding nothing else was remembered. `given` hears which notes the text holds.
 */
export function memoryBrief(
  deps: MemoryDeps, input: { principalId: string; conversationId: string }, given: (notes: readonly GivenNote[]) => void = () => undefined,
): string {
  const rows = memoryRecordsForBrief(deps.db, input.principalId, input.conversationId, MEMORY_BRIEF_MAX_ROWS);
  given(rowsThatFit(rows));
  return briefFromRows(rows, () => countMemoryRecordsForBrief(deps.db, input.principalId, input.conversationId));
}

/** The rows a brief has room for, in the order they come. */
export function rowsThatFit<T extends { kind: string; text: string }>(rows: readonly T[]): T[] {
  const fit: T[] = [];
  let used = 0;
  for (const row of rows) {
    const { length } = briefLine(row);
    if (fit.length >= MEMORY_BRIEF_MAX_ROWS || used + length > MEMORY_BRIEF_MAX_CHARS) break;
    fit.push(row);
    used += length + 1;
  }
  return fit;
}

const briefLine = (row: { kind: string; text: string }): string => `- (${row.kind}) ${row.text}`;

/**
 * The brief's text for rows already chosen, newest first.
 *
 * Shared with the context planner, so "nothing matched this turn" produces exactly this brief rather than a second
 * implementation of it. `total` is a function because it is only worth counting when something will be sent.
 */
export function briefFromRows(rows: readonly { kind: string; text: string }[], total: () => number): string {
  if (rows.length === 0) return "";

  const lines = rowsThatFit(rows).map(briefLine);
  // Every line could have been too long to fit, in which case there is nothing to say.
  if (lines.length === 0) return "";

  const remaining = total() - lines.length;
  return [
    "[Điều đã ghi nhớ cho người dùng này]",
    ...lines,
    ...(remaining > 0 ? [`[còn ${remaining} điều đã ghi nhớ khác]`] : []),
  ].join("\n");
}

/** One repository row as the contract's record. */
export function toRecord(row: MemoryRecordInput, sourceTitle?: string, earlier?: number): MemoryRecord {
  return memoryRecordSchema.parse({
    memoryId: row.memoryId,
    kind: row.kind,
    scope: row.scope,
    text: row.text,
    ...(row.sourceMessageId === undefined ? {} : { sourceMessageId: row.sourceMessageId }),
    sourceConversationId: row.conversationId,
    at: row.at,
    origin: row.origin ?? "asked",
    ...(sourceTitle === undefined ? {} : { sourceTitle }),
    ...(row.saidAt === undefined ? {} : { saidAt: row.saidAt }),
    ...(row.editedAt === undefined ? {} : { editedAt: row.editedAt }),
    ...(earlier === undefined ? {} : { earlier }),
    ...(row.projectId === undefined ? {} : { project: { projectId: row.projectId, name: row.projectName ?? row.projectId } }),
  });
}
