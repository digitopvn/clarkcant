import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { randomUuid } from "../src/index.ts";

afterEach(() => vi.unstubAllGlobals());

describe("randomUuid", () => {
  it("makes a version 4 UUID where the page has getRandomValues and no randomUUID", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => real.getRandomValues(bytes) });

    const made = Array.from({ length: 50 }, () => randomUuid());

    for (const id of made) expect(z.uuidv4().safeParse(id).success).toBe(true);
    expect(new Set(made).size).toBe(made.length);
  });
});
