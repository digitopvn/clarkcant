/**
 * A random version 4 UUID that any page can make.
 *
 * `crypto.randomUUID` exists only on a secure page, and a node serves its interface over plain HTTP to another device,
 * where calling it throws. `crypto.getRandomValues` is there on every page, so code that runs in a browser names things
 * with this instead. Keep it self-contained: the widget dev host writes this function's source into its own pages.
 */
export function randomUuid(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
