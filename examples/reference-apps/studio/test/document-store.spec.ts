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

/** A node holding one document another view can also write. */
function sharedNode() {
  let value: unknown;
  let revision = 0;
  let writes = 0;
  let refuse = false;
  let listener: ((state: unknown, revision: number) => void) | undefined;
  const files = new Map<string, Uint8Array>();
  return {
    writes: () => writes,
    value: () => value,
    refuseNext: () => (refuse = true),
    elsewhere: (next: unknown) => {
      value = next;
      revision += 1;
      listener?.(value, revision);
    },
    api: {
      state: {
        get: () => value,
        revision: () => revision,
        update: async (from: number, next: unknown) => {
          writes += 1;
          if (refuse || from !== revision) {
            refuse = false;
            throw new Error("STALE_REVISION");
          }
          value = next;
          revision += 1;
        },
        subscribe: (heard: (state: unknown, revision: number) => void) => ((listener = heard), () => undefined),
      },
      artifacts: {
        create: async () => ({ id: `file-${String(files.size + 1)}` }),
        write: async (ref: { id: string }, bytes: Uint8Array) => (files.set(ref.id, bytes), ref),
        finalize: async (ref: unknown) => ref,
        read: async (ref: { id: string }) => ({ bytes: files.get(ref.id), eof: true }),
        discard: async () => undefined,
      },
    },
  };
}

describe("a screen taken back to what is saved", () => {
  const opened = async () => {
    const node = sharedNode();
    const store = createDocumentStore({ api: node.api, parse: JSON.parse, serialize: JSON.stringify, nameOf: () => "deck", onElsewhere: () => undefined });
    await store.load();
    const commit = (next: object) => store.commit(next, "you") as unknown as Promise<{ ok: boolean }>;
    await commit({ a: 1 });
    await commit({ a: 2 });
    return { node, store, commit };
  };

  it("drops a change drawn before another view's version was read", async () => {
    const { node, store, commit } = await opened();
    store.watch();
    const theirs = node.value();
    node.elsewhere(theirs);
    const before = node.writes();
    expect((await commit({ a: 3 })).ok).toBe(false);
    expect(node.writes()).toBe(before);
    expect((await commit({ a: 4 })).ok).toBe(true);
  });

  it("drops a change drawn before a refused undo", async () => {
    const { node, store, commit } = await opened();
    node.refuseNext();
    const before = node.writes();
    const [undone, saved] = await Promise.all([store.undo() as unknown as Promise<{ ok: boolean }>, commit({ a: 3 })]);
    expect([undone.ok, saved.ok]).toEqual([false, false]);
    expect(node.writes()).toBe(before + 1);
  });
});
