import { StringDecoder } from "node:string_decoder";

/** The longest line read. An agent can put a whole file in one event; past this it is dropped rather than kept growing. */
export const MAX_LINE_CHARS = 8 * 1024 * 1024;

/**
 * Newline-delimited JSON objects out of a process's output, as it arrives in pieces.
 *
 * A line is read only once it is whole, and only when it is a JSON object: anything else (a warning, a banner, a line
 * cut off by a crash) is not an event and is dropped, never read as words that might mean something.
 */
export function jsonLines(onMessage: (message: Record<string, unknown>) => void, maxChars = MAX_LINE_CHARS) {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  let dropping = false;

  const line = (text: string): void => {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return;
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value)) onMessage(value as Record<string, unknown>);
  };

  const take = (text: string): void => {
    let from = 0;
    for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n", from)) {
      const whole = pending + text.slice(from, end);
      if (!dropping && whole.length <= maxChars) line(whole);
      pending = "";
      dropping = false;
      from = end + 1;
    }
    if (dropping) return;
    pending += text.slice(from);
    if (pending.length > maxChars) {
      pending = "";
      dropping = true;
    }
  };

  return {
    push(chunk: Buffer): void {
      take(decoder.write(chunk));
    },
    /** The process has ended. A last line without its newline counts only if it is a whole object. */
    end(): void {
      take(decoder.end());
      if (!dropping && pending !== "") line(pending);
      pending = "";
    },
  };
}
