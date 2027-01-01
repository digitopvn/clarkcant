import { createHash, randomBytes } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { sha256Hex } from "../src/sha256.ts";

/** A page served over plain HTTP has no `crypto.subtle`; a digest made there has to match one made anywhere else. */

const expected = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

describe.each([
  ["where the page has its own digest", false],
  ["on a page without one", true],
])("sha256Hex %s", (_name, plain) => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (): void => {
    if (plain) vi.stubGlobal("crypto", { getRandomValues: () => undefined });
  };

  // Lengths around the block and padding boundaries, and some of several blocks.
  it.each([0, 1, 3, 55, 56, 63, 64, 65, 119, 120, 127, 128, 1000, 70_003])("digests %i bytes", async (length) => {
    const bytes = randomBytes(length);
    stub();
    expect(await sha256Hex(new Uint8Array(bytes))).toBe(expected(bytes));
  });

  it("takes a buffer, and only the part of one a view covers", async () => {
    const whole = new Uint8Array(randomBytes(300));
    stub();
    expect(await sha256Hex(whole.buffer)).toBe(expected(whole));
    expect(await sha256Hex(new Uint8ClampedArray(whole.buffer, 7, 100))).toBe(expected(whole.subarray(7, 107)));
    expect(await sha256Hex(new DataView(whole.buffer, 12, 40))).toBe(expected(whole.subarray(12, 52)));
  });

  it("answers the published value for abc", async () => {
    stub();
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
