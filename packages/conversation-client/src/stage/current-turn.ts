/** Which stored messages the stage shows with the chat closed: the current turn, and anything a person is using or owes an answer to. */

/**
 * Whether a person sent this message. The node writes one itself to carry a turn on after an approval, and that is
 * still the turn the person asked for.
 */
export function sentByPerson(message: { readonly role: string; readonly hostWritten?: unknown }): boolean {
  return message.role === "user" && (message.hostWritten === undefined || message.hostWritten === null);
}

/**
 * Where the current turn starts: at the newest message the person sent. While a message is still on its way it is drawn
 * after the list, so nothing stored belongs to its turn yet. The row the notice Undo sits under is never cut off.
 */
export function currentTurnStart(messages: readonly { readonly role: string; readonly hostWritten?: unknown }[], undoIndex: number, pending: boolean): number {
  const lastSent = messages.findLastIndex(sentByPerson);
  const start = pending ? messages.length : Math.max(lastSent, 0);
  return undoIndex >= 0 ? Math.min(start, undoIndex) : start;
}

/** The messages after the newest one seen before: what arrived at the end of the conversation since. */
export function arrivedAfter(messages: readonly { readonly messageId: string }[], seenTail: string | undefined): string[] {
  if (seenTail === undefined) return [];
  const at = messages.findLastIndex((message) => message.messageId === seenTail);
  return at < 0 ? [] : messages.slice(at + 1).map((message) => message.messageId);
}

/**
 * The messages holding a question, an approval or a secret request the person has not answered. A later message does not answer it, so it
 * stays in view from whichever turn asked. A stored card never changes: what closed it is the node's own record, which
 * the caller reads from the conversation, or the time it named having passed.
 */
export function waitingOnPerson(
  messages: readonly { readonly messageId: string; readonly blocks: readonly Record<string, unknown>[] }[],
  closed: {
    readonly answeredQuestions?: readonly string[] | undefined;
    readonly decidedApprovals?: readonly string[] | undefined;
    readonly credentialOutcomes?: Readonly<Record<string, string>> | undefined;
  },
  now: number,
): ReadonlySet<string> {
  const waiting = new Set<string>();
  const open = (block: Record<string, unknown>): boolean => {
    if (typeof block.expiresAt === "string" && Date.parse(block.expiresAt) <= now) return false;
    if (block.type === "question-card") {
      return block.status === "waiting" && typeof block.questionId === "string" && closed.answeredQuestions?.includes(block.questionId) !== true;
    }
    if (block.type === "approval-card") {
      return block.decision === "pending" && typeof block.approvalId === "string" && closed.decidedApprovals?.includes(block.approvalId) !== true;
    }
    // Only a card that names when it runs out: an older one without a time would be held on screen for good.
    if (block.type === "credential-card") {
      return typeof block.expiresAt === "string" && typeof block.requestId === "string" && closed.credentialOutcomes?.[block.requestId] === undefined;
    }
    return false;
  };
  for (const message of messages) if (message.blocks.some(open)) waiting.add(message.messageId);
  return waiting;
}
