/** Which stored messages the stage shows with the chat closed: the current turn, and anything a person is using. */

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
