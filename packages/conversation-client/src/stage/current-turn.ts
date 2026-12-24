/** Which stored messages the stage shows with the chat closed: the current turn, and anything a person is using. */

/**
 * Where the current turn starts: at the newest message the person sent. While a message is still on its way it is drawn
 * after the list, so nothing stored belongs to its turn yet. The row the notice Undo sits under is never cut off.
 */
export function currentTurnStart(messages: readonly { readonly role: string }[], undoIndex: number, pending: boolean): number {
  const lastSent = messages.findLastIndex((message) => message.role === "user");
  const start = pending ? messages.length : Math.max(lastSent, 0);
  return undoIndex >= 0 ? Math.min(start, undoIndex) : start;
}

/** The messages after the newest one seen before: what arrived at the end of the conversation since. */
export function arrivedAfter(messages: readonly { readonly messageId: string }[], seenTail: string | undefined): string[] {
  if (seenTail === undefined) return [];
  const at = messages.findLastIndex((message) => message.messageId === seenTail);
  return at < 0 ? [] : messages.slice(at + 1).map((message) => message.messageId);
}
