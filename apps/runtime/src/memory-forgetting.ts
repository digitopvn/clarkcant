import type { MessageRecord } from "@clarkcant/contracts";
import {
  type Database,
  type MemoryRecordInput,
  forgetLeftOutText,
  forgottenAt,
  latestUserMessages,
  listMemoryRevisions,
  markForgotten,
  onlyInMemoryVersions,
  outdateMemoryGiven,
  removeFromMemoryVersions,
} from "@clarkcant/storage";

import { projectNameMatcher } from "./project-name.ts";
import { messageDigest, nameCandidates, noteDigest, ownSentences, projectNameDigest, relatedTexts } from "./memory-words.ts";

/**
 * Making a removal hold.
 *
 * A removed note goes from every earlier version, and what is kept of it is digests: its words now and before, the
 * messages they came from, and any other message in which the owner said the same thing. The last is found now, while the
 * words are still here to compare, so neither a later check nor Clark can bring it back from there in other words.
 */

/** How many messages a removal looks through, the newest ones. Past this the oldest are the ones that matter least. */
const MESSAGES_SCANNED = 2_000;

export function ownText(message: Pick<MessageRecord, "blocks">): string {
  return message.blocks.flatMap((block) => (block.type === "text" ? [block.content] : [])).join("\n");
}

/** Record that these notes were removed. The caller owns the transaction and deletes the live rows. */
export function forgetNotes(db: Database, principalId: string, notes: readonly MemoryRecordInput[], at: string): void {
  // Everything a note ever said goes with it: an earlier wording is the same thing the owner wants gone.
  const before = notes.flatMap((note) => listMemoryRevisions<MemoryRecordInput>(db, principalId, note.memoryId).map(({ was }) => was));
  for (const note of notes) removeFromMemoryVersions(db, principalId, note.memoryId);
  // The same words can stand in an earlier version under another id, from a file or a check that was taken back.
  const words = new Set([...notes, ...before].map((note) => noteDigest(note.text)));
  for (const copy of onlyInMemoryVersions(db, principalId)) {
    if (!words.has(noteDigest(copy.text))) continue;
    removeFromMemoryVersions(db, principalId, copy.memoryId);
    outdateMemoryGiven(db, [copy.memoryId]);
  }
  forgetWords(db, principalId, [...notes, ...before], at);
  for (const note of notes) markForgotten(db, principalId, [], at, noteDigest(note.text));
}

/** Record that these words no longer hold, for a note that stays under new ones. */
export function forgetWords(db: Database, principalId: string, notes: readonly MemoryRecordInput[], at: string): void {
  if (notes.length === 0) return;
  const digests = new Set<string>();
  for (const note of notes) {
    digests.add(noteDigest(note.text));
    if (note.sourceMessageId !== undefined) digests.add(messageDigest(note.sourceMessageId));
  }
  const gone = relatedTexts<MemoryRecordInput>((note) => note.text);
  for (const note of notes) gone.add(note);
  const mentioned = (text: string): boolean => gone.of(text).length > 0;
  for (const message of latestUserMessages(db, MESSAGES_SCANNED)) {
    if (ownSentences(ownText(message)).some(mentioned)) digests.add(messageDigest(message.messageId));
  }
  markForgotten(db, principalId, digests, at);
  forgetLeftOutText(db, principalId, mentioned);
  // A model session that was given one of these still holds it, and ends for that (`memory-sessions.ts`).
  outdateMemoryGiven(db, new Set(notes.map((note) => note.memoryId)));
}

/**
 * Whether a note is about a project: written down as such, or only naming it, whether or not anything said so then.
 * What the settings count before the owner decides and what then goes are both this.
 */
export function aboutProject(projectId: string, names: readonly string[]) {
  const long = names.filter((name) => name.trim().length >= PROJECT_NAME_MIN_CHARS);
  return (note: Pick<MemoryRecordInput, "projectId" | "text">, mentions = projectNameMatcher(note.text)): boolean =>
    note.projectId === projectId || long.some(mentions);
}

/** Shorter than this and a name is any word. */
export const PROJECT_NAME_MIN_CHARS = 3;

/** When the owner last removed everything about a project this text names, or nothing when it names none. */
export function forgottenProjectNamed(db: Database, principalId: string, text: string): string | undefined {
  let latest: string | undefined;
  for (const name of nameCandidates(text)) {
    const at = forgottenAt(db, principalId, projectNameDigest(name));
    if (at !== undefined && (latest === undefined || at > latest)) latest = at;
  }
  return latest;
}
