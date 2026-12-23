import { dataClassOfText, type MessageRecord } from "@clarkcant/contracts";
import { type Database, type ProjectRecord, forgottenAt, listProjects, userMessagesAfter } from "@clarkcant/storage";

import { forgottenProjectNamed, ownText } from "./memory-forgetting.ts";
import { carriesSecret, messageDigest, ownSentences, projectDigest } from "./memory-words.ts";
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
const MESSAGES_PER_PASS = 400;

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

export function readOwnerSentences(deps: EvidenceDeps, after: { at: string; messageId: string }, maxChars = CHARS_PER_PASS): OwnerSentences {
  const { db, nodeId, principalId } = deps;
  const projects = listProjects(db, nodeId, -1).filter((project) => project.name.trim().length >= 3);
  const sentences: OwnerSentence[] = [];
  let characters = 0;
  let through: OwnerSentences["through"];
  for (const message of userMessagesAfter(db, after, MESSAGES_PER_PASS)) {
    const found = isOwnersOwnMessage(message, nodeId, principalId) && !ownText(message).trimStart().startsWith("/") &&
      forgottenAt(db, principalId, messageDigest(message.messageId)) === undefined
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

function sentencesOf(deps: EvidenceDeps, message: MessageRecord, projects: readonly ProjectRecord[]): Omit<OwnerSentence, "ref">[] {
  const { db, principalId } = deps;
  const chosen = message.blocks.flatMap((block) => (block.type === "reference" && block.reference.kind === "project" ? [block.reference] : []));
  const kept: Omit<OwnerSentence, "ref">[] = [];
  for (const text of ownSentences(ownText(message))) {
    // A key, or anything classed with one, never leaves for a check, whatever model would have read it.
    if (carriesSecret(text) || dataClassOfText(text) === "secret") continue;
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
