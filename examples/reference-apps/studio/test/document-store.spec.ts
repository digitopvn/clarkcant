import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDocumentStore } from "../widgets/shared/store.js";

/** A node that refuses the first write of widget state and takes the ones after it. */
function nodeRefusingOnce() {
  let value: unknown;
  let revision = 0;
  let writes = 0;
  return {
    writes: () => writes,
    api: {
      state: {
        get: () => value,
        revision: () => revision,
        update: async (_from: number, next: unknown) => {
          writes += 1;
          if (writes === 1) throw new Error("REFUSED");
          value = next;
          revision += 1;
        },
      },
      artifacts: {
        create: async () => ({ id: "file" }),
        write: async (ref: unknown) => ref,
        finalize: async (ref: unknown) => ref,
        discard: async () => undefined,
      },
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("window", { TextEncoder, TextDecoder });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("saving versions of a document", () => {
  it("refuses a change that was built on one the node refused, and takes the next one", async () => {
    const node = nodeRefusingOnce();
    const store = createDocumentStore({ api: node.api, parse: JSON.parse, serialize: JSON.stringify, nameOf: () => "deck", onElsewhere: () => undefined });
    await store.load();
    // The store is plain script: its types say nothing of what a save resolves to.
    const commit = (next: object) => store.commit(next, "you") as unknown as Promise<{ ok: boolean }>;
    const [first, second] = await Promise.all([commit({ a: 1 }), commit({ a: 1, b: 2 })]);
    expect(first.ok).toBe(false);
    expect(second.ok).toBe(false);
    expect(node.writes()).toBe(1);
    expect((await commit({ b: 2 })).ok).toBe(true);
    expect(store.document()).toEqual({ b: 2 });
  });
});
