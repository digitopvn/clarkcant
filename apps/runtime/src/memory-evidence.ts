import { dataClassOfText, type MessageRecord } from "@clarkcant/contracts";
import {
  type Database, type ProjectRecord, forgottenAt, latestMessages, listProjects, messageById, saidWhilePaused, userMessagesAfter, userMessagesFollowing,
} from "@clarkcant/storage";

import { forgottenProjectNamed, ownText } from "./memory-forgetting.ts";
import {
  asksNotToKeep, asksToRemember, carriesSecret, givesSecret, isQuestion, messageDigest, ownSentences, projectDigest, readsAsPermission, saysSo,
} from "./memory-words.ts";
import { projectNameMatcher } from "./project-name.ts";

/**
 * The only thing a background check may learn from: sentences the owner typed or said themselves.
 *
 * Clark's replies, tool output, web pages, attached files, other people in a channel, other devices and AI clients are
 * not here at all, so nothing a model produced can come back as a reason to believe it. Each message is read once.
 */

export interface OwnerSentence {
  /** What the model calls it. A position in this one reading, never an identity in the database. */
  ref: string;
  text: string;
  messageId: string;
  conversationId: string;
  at: string;
  project?: { projectId: string; name: string };
}

export interface OwnerSentences {
  sentences: OwnerSentence[];
  /** Everything up to this message has been considered, whether or not it gave a sentence. */
  through?: { at: string; messageId: string };
}

/** How much one check reads: enough for a day of talking, bounded so one check has a bounded cost. */
export const SENTENCES_PER_PASS = 80;
export const CHARS_PER_PASS = 8_000;
/** How many messages are taken out of the database at a time. One check goes on past those that give it nothing. */
const MESSAGES_AT_ONCE = 400;

export interface EvidenceDeps {
  db: Database;
  nodeId: string;
  principalId: string;
}

/** Whether a stored message is the owner's own, from the composer or their microphone on this node. */
export function isOwnersOwnMessage(message: MessageRecord, nodeId: string, principalId: string): boolean {
  return message.role === "user" && message.authorNodeId === nodeId && message.delivery === "accepted" && !message.hostWritten &&
    message.origin === "person" && (message.surface === "composer" || message.surface === "voice") &&
    (message.authorPrincipalId === undefined || message.authorPrincipalId === principalId);
}

/** The owner writing to Clark: here, or from their own linked account on a channel. Nobody else on that channel is. */
export function isOwnerSpeaking(message: MessageRecord, nodeId: string, principalId: string): boolean {
  return isOwnersOwnMessage(message, nodeId, principalId) ||
    (message.role === "user" && message.authorNodeId === nodeId && message.delivery === "accepted" && !message.hostWritten &&
      message.origin === "channel" && message.authorPrincipalId === principalId);
}

/** How far past a message to look for the owner's next one, when others in the conversation spoke in between. */
const FOLLOWING_MESSAGES = 5;

/** Whether the owner took this message back: they asked in it or right after it not to keep it, or removed the note it gave. */
export function takenOut(deps: EvidenceDeps, message: MessageRecord): boolean {
  const { db, nodeId, principalId } = deps;
  if (asksNotToKeep(ownText(message)) !== undefined || forgottenAt(db, principalId, messageDigest(message.messageId)) !== undefined) return true;
  const next = userMessagesFollowing(db, message, FOLLOWING_MESSAGES).find((later) => isOwnerSpeaking(later, nodeId, principalId));
  return next !== undefined && asksNotToKeep(ownText(next)) === "before";
}

/** How far back Clark may look for the words a note rests on: this conversation's recent talk, not all of it. */
const RECENT_MESSAGES = 40;

export type OwnersWords =
  | { ok: true; messageId: string; saidAt: string }
  /** `not-owner`: somebody or something else asked. `not-wanted`: they said not to. `not-asked`: nobody asked, and Clark may not by itself. `not-said`: the words are not theirs. */
  | { ok: false; reason: "not-owner" | "not-wanted" | "not-asked" | "not-said" };

/**
 * Which of the owner's messages a note Clark wants to write rests on.
 *
 * Clark writes the note, so it could come from a page it read, a tool's answer or something it said itself. It counts
 * only when the turn is the owner's, they asked for it or let Clark remember by itself (`unasked`), and one of their own
 * messages says it. Asking opens nothing else: a request to remember can stand beside a page that wants to be remembered.
 * What they said while remembering was paused counts only when they ask for it.
 */
export function ownersWordsFor(
  deps: EvidenceDeps, turn: { conversationId: string; messageId: string | undefined; unasked: boolean }, note: string,
): OwnersWords {
  const { db, nodeId, principalId } = deps;
  const asking = turn.messageId === undefined ? undefined : messageById(db, turn.conversationId, turn.messageId);
  if (asking === undefined || !isOwnerSpeaking(asking, nodeId, principalId)) return { ok: false, reason: "not-owner" };
  const asked = asksToRemember(ownText(asking));
  if (asked === false) return { ok: false, reason: "not-wanted" };
  if (asked !== true && (!turn.unasked || readsAsPermission(note))) return { ok: false, reason: "not-asked" };
  const paused = asked ? () => false : saidWhilePaused(db, principalId);
  const said = latestMessages(db, turn.conversationId, RECENT_MESSAGES).filter((message) => message.messageId !== asking.messageId).concat(asking).reverse()
    .find((message) => {
      if (!isOwnerSpeaking(message, nodeId, principalId) || paused(message.createdAt)) return false;
      const sentences = ownSentences(ownText(message));
      return saysSo(asked ? sentences : sentences.filter((sentence) => !isQuestion(sentence)), note) && !takenOut(deps, message);
    });
  return said === undefined ? { ok: false, reason: "not-said" } : { ok: true, messageId: said.messageId, saidAt: said.createdAt };
}

export function readOwnerSentences(deps: EvidenceDeps, after: { at: string; messageId: string }, maxChars = CHARS_PER_PASS): OwnerSentences {
  const { db, nodeId, principalId } = deps;
  const projects = listProjects(db, nodeId, -1).filter((project) => project.name.trim().length >= 3);
  const sentences: OwnerSentence[] = [];
  // Skipped for good: the reading goes on past what was said while it was paused, and never comes back to it.
  const paused = saidWhilePaused(db, principalId);
  let characters = 0;
  let through: OwnerSentences["through"];
  // Stopping after a number of messages, whatever they held, would leave everything behind a long pause unread for good: a
  // node does not check by itself until it sees enough to check.
  for (const message of messagesAfter(db, after)) {
    const found = isOwnersOwnMessage(message, nodeId, principalId) && !paused(message.createdAt) && !ownText(message).trimStart().startsWith("/") && !takenOut(deps, message)
      ? sentencesOf(deps, message, projects) : [];
    const length = found.reduce((total, sentence) => total + sentence.text.length, 0);
    // A message is read whole or left for the next check: half of one could be the half that is then taken back.
    if (sentences.length > 0 && (sentences.length + found.length > SENTENCES_PER_PASS || characters + length > maxChars)) break;
    characters += length;
    for (const sentence of found) sentences.push({ ...sentence, ref: `s${String(sentences.length + 1)}` });
    through = { at: message.createdAt, messageId: message.messageId };
  }
  return { sentences, ...(through === undefined ? {} : { through }) };
}

function* messagesAfter(db: Database, after: { at: string; messageId: string }): Generator<MessageRecord> {
  for (let from = after; ;) {
    const messages = userMessagesAfter(db, from, MESSAGES_AT_ONCE);
    yield* messages;
    const last = messages.at(-1);
    if (last === undefined || messages.length < MESSAGES_AT_ONCE) return;
    from = { at: last.createdAt, messageId: last.messageId };
  }
}

function sentencesOf(deps: EvidenceDeps, message: MessageRecord, projects: readonly ProjectRecord[]): Omit<OwnerSentence, "ref">[] {
  const { db, principalId } = deps;
  const chosen = message.blocks.flatMap((block) => (block.type === "reference" && block.reference.kind === "project" ? [block.reference] : []));
  const kept: Omit<OwnerSentence, "ref">[] = [];
  for (const text of ownSentences(ownText(message))) {
    // A key, or anything classed with one, never leaves for a check, whatever model would have read it.
    if (carriesSecret(text) || givesSecret(text) || dataClassOfText(text) === "secret") continue;
    const named = forgottenProjectNamed(db, principalId, text);
    if (named !== undefined && named >= message.createdAt) continue;
    const mentions = projectNameMatcher(text);
    const about = projects.filter((project) => [project.name, ...project.aliases].some(mentions));
    const one = chosen.length === 1
      ? { projectId: chosen[0]!.projectId, name: chosen[0]!.label }
      : about.length === 1 ? { projectId: about[0]!.projectId, name: about[0]!.name } : undefined;
    if (one !== undefined) {
      const forgotten = forgottenAt(db, principalId, projectDigest(one.projectId));
      if (forgotten !== undefined && forgotten >= message.createdAt) continue;
    }
    kept.push({ text, messageId: message.messageId, conversationId: message.conversationId, at: message.createdAt, ...(one && { project: one }) });
  }
  return kept;
}
