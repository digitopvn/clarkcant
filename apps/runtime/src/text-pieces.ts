import { setImmediate } from "node:timers/promises";

import { ATTACHMENT_LIMITS, type AppIntentLocale } from "@clarkcant/contracts";

/**
 * The text of a file in pieces small enough to be read one at a time, so that all of a long file can be looked through
 * without holding up everything else this node is doing.
 *
 * Each piece begins with the end of the one before it. Whatever lies across a cut, such as a key, is whole in one of the
 * two, as long as it is shorter than that overlap; the longest private key in use is a quarter of it.
 */
export const TEXT_PIECE = { bytes: 256 * 1024, overlap: 16 * 1024 } as const;

/** The longest text that is looked through for a password or a key: the most one attached file can hold. */
export const CHECKED_TEXT_BYTES = ATTACHMENT_LIMITS.maxBytes;

/** How the text of these bytes is written, or undefined when they are a picture or another file that is not text. */
export function textEncodingOf(bytes: Uint8Array): "utf-8" | "utf-16le" | "utf-16be" | undefined {
  // Written by some Windows programs. Its every other byte is zero, and it is text all the same.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  const head = bytes.subarray(0, TEXT_PIECE.bytes);
  if (!head.includes(0)) return "utf-8";
  // Without that mark, its zeros still stand in one of every two places and hardly ever in the other.
  const zeros = [0, 0] as [number, number];
  for (const [at, byte] of head.entries()) if (byte === 0) zeros[at % 2 === 0 ? 0 : 1] += 1;
  const [even, odd] = zeros.map((count) => count / (head.length / 2)) as [number, number];
  if (odd > 0.4 && even < 0.02) return "utf-16le";
  if (even > 0.4 && odd < 0.02) return "utf-16be";
  // A log that was cut short while it was written has a gap of zeros in it and is text around that. A picture is not.
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
    return "utf-8";
  } catch {
    return undefined;
  }
}

/**
 * The last place at or before `at` where the text can be cut between two words. Half of `task-list` or of
 * `password = read()` can look like a key when the whole does not. A text with no such place nearby is cut where it is.
 */
function cutBefore(text: string, at: number): number {
  for (const mark of ["\n", " ", ",", ";"]) {
    const found = text.lastIndexOf(mark, at - 1);
    if (found >= 0 && found >= at - TEXT_PIECE.overlap) return found + 1;
  }
  return Math.max(0, at);
}

/** Every piece of the text, in order. None for bytes that are not text. */
export function* textPieces(bytes: Uint8Array): Generator<string, void, undefined> {
  const encoding = textEncodingOf(bytes);
  if (encoding === undefined) return;
  const decoder = new TextDecoder(encoding);
  let text = "";
  for (let from = 0; from < bytes.length; from += TEXT_PIECE.bytes) {
    const to = from + TEXT_PIECE.bytes;
    text += decoder.decode(bytes.subarray(from, to), { stream: to < bytes.length });
    if (to >= bytes.length) break;
    const end = cutBefore(text, text.length);
    yield text.slice(0, end);
    text = text.slice(cutBefore(text, end - TEXT_PIECE.overlap));
  }
  if (text !== "") yield text;
}

/**
 * Show every piece of a file's text to `look`, one at a time with a pause between, so a long file holds nothing else up.
 *
 * It ends early once `look` answers false or `signal` is aborted. A text longer than can be read is answered
 * "too-large" without a look, because nobody could say what is in it. A file that is not text has nothing to show.
 */
export async function lookThroughText(bytes: Uint8Array, look: (piece: string) => boolean, signal?: AbortSignal): Promise<"seen" | "ended" | "too-large"> {
  if (textEncodingOf(bytes) === undefined) return "seen";
  if (bytes.byteLength > CHECKED_TEXT_BYTES) return "too-large";
  for (const piece of textPieces(bytes)) {
    if (!look(piece)) return "ended";
    await setImmediate();
    if (signal?.aborted === true) return "ended";
  }
  return "seen";
}

const CHECKED_MB = String(CHECKED_TEXT_BYTES / 1024 / 1024);

/** The start of the sentence that says why a file was held back for what is in it. Each caller says what did not happen. */
export const heldBackText: Readonly<Record<AppIntentLocale, { secret: (name: string) => string; tooLarge: (name: string) => string }>> = {
  en: {
    secret: (name) => `“${name}” holds what looks like a password or key`,
    tooLarge: (name) => `“${name}” is too large to be checked for passwords and keys (${CHECKED_MB} MB at most)`,
  },
  vi: {
    secret: (name) => `“${name}” có vẻ chứa mật khẩu hoặc khóa`,
    tooLarge: (name) => `“${name}” quá lớn để kiểm tra xem có mật khẩu hoặc khóa hay không (tối đa ${CHECKED_MB} MB)`,
  },
};
