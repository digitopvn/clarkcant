/** The day headings in the drawer: each one stands over the first message of that day. */
export function dayStarts(
  messages: readonly { readonly messageId: string; readonly createdAt: string }[],
  now: Date,
  locale: string,
  words: { readonly today: string; readonly yesterday: string },
): ReadonlyMap<string, string> {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const starts = new Map<string, string>();
  let seen: string | undefined;
  for (const message of messages) {
    const at = new Date(message.createdAt);
    if (Number.isNaN(at.getTime())) continue;
    const day = at.toDateString();
    if (day === seen) continue;
    seen = day;
    starts.set(
      message.messageId,
      day === now.toDateString()
        ? words.today
        : day === yesterday.toDateString()
          ? words.yesterday
          : new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) }).format(at),
    );
  }
  return starts;
}
