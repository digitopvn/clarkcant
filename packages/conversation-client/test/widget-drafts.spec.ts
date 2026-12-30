import { describe, expect, it } from "vitest";

import type { WidgetDraftRead, WidgetDraftWriteRequest } from "@clarkcant/contracts";

import { GatewayError } from "../src/api.ts";
import { keepLeftDraft, type LeftDraftStorage, stopKeepingLeftDrafts, sweepLeftDrafts } from "../src/left-drafts.ts";
import { createDraftStore, type DraftNode } from "../src/widget-drafts.ts";

/** A node that keeps one draft per widget by the gateway's rules, and a clock the test moves. */
function fakeNode() {
  const held = new Map<string, { version: number; draft: Record<string, unknown> | null }>();
  const writes: { instanceId: string; draft: Record<string, unknown> | null; keepalive: boolean }[] = [];
  let failing = false;
  let refusal: GatewayError | undefined;
  let attempts = 0;
  const node: DraftNode = {
    async read(_conversationId, instanceId): Promise<WidgetDraftRead> {
      if (failing) throw new Error("offline");
      const row = held.get(instanceId);
      return { version: row?.version ?? 0, ...(row?.draft === null || row === undefined ? {} : { draft: row.draft }) };
    },
    async write(_conversationId, instanceId, request: WidgetDraftWriteRequest, options) {
      attempts += 1;
      if (failing) throw new Error("offline");
      if (refusal !== undefined) throw refusal;
      writes.push({ instanceId, draft: request.draft, keepalive: options.keepalive === true });
      const row = held.get(instanceId) ?? { version: 0, draft: null };
      if (JSON.stringify(row.draft) === JSON.stringify(request.draft)) return { version: row.version };
      if (row.version !== request.expectedVersion) {
        throw new GatewayError(409, "DRAFT_CHANGED", "changed", { version: row.version, ...(row.draft === null ? {} : { draft: row.draft }) });
      }
      held.set(instanceId, { version: row.version + 1, draft: request.draft });
      return { version: row.version + 1 };
    },
  };
  return {
    node,
    held,
    writes,
    offline: (value: boolean) => {
      failing = value;
    },
    refuseWrites: (value: GatewayError | undefined) => {
      refusal = value;
    },
    attempts: () => attempts,
  };
}

function clock() {
  const waiting = new Set<() => void>();
  return {
    schedule: (run: () => void) => {
      waiting.add(run);
      return () => void waiting.delete(run);
    },
    async pass() {
      for (const run of [...waiting]) {
        waiting.delete(run);
        run();
      }
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    },
  };
}

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

describe("the draft store", () => {
  it("writes once when the person pauses, and gives the words back to a page that reloads", async () => {
    const node = fakeNode();
    const time = clock();
    const first = createDraftStore(node.node, { schedule: time.schedule });
    first.load("conv", "w1");
    await settle();
    first.change("conv", "w1", { body: "e" });
    first.change("conv", "w1", { body: "eggs" }, 2);
    expect(node.writes).toHaveLength(0);
    await time.pass();
    expect(node.writes.map((write) => write.draft)).toEqual([{ body: "eggs" }]);
    expect(first.snapshot("conv", "w1").save).toBe("kept");

    const reloaded = createDraftStore(node.node, { schedule: time.schedule });
    expect(reloaded.snapshot("conv", "w1").status).toBe("loading");
    reloaded.load("conv", "w1");
    await settle();
    expect(reloaded.snapshot("conv", "w1")).toMatchObject({ status: "ready", draft: { body: "eggs" } });
  });

  it("writes what is waiting at once when the page goes away", async () => {
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    store.change("conv", "w1", { body: "half a sent" });
    store.flushAll({ keepalive: true });
    await settle();
    expect(node.writes).toEqual([{ instanceId: "w1", draft: { body: "half a sent" }, keepalive: true }]);
  });

  it("does not leave a draft too large to be sent on leaving waiting for a pause", async () => {
    // A browser refuses a `keepalive` body over 64 KiB, so what waits for the page to go would be lost with it.
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    // Under the limit in characters and over it in bytes: what is counted is what is sent.
    const long = { values: Object.fromEntries(Array.from({ length: 8 }, (_, at) => [`part${String(at)}`, "ệ".repeat(3_000)])) };
    store.change("conv", "w1", long);
    expect(node.writes.map((write) => write.draft)).toEqual([long]);
    await settle();

    const longer = { values: { ...long.values, part0: `${"ệ".repeat(3_000)}a` } };
    store.change("conv", "w1", longer);
    expect(node.writes.map((write) => write.draft)).toEqual([long, longer]);
  });

  it("sends a last write the browser would refuse without keepalive", async () => {
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    const long = { values: { notes: "a".repeat(70_000) } };
    store.change("conv", "w1", { values: { notes: "a" } });
    // Typed while the node is away, so it is still unwritten when the page goes.
    node.offline(true);
    await time.pass();
    store.change("conv", "w1", long);
    await time.pass();
    node.offline(false);
    store.flushAll({ keepalive: true });
    expect(node.writes.at(-1)).toEqual({ instanceId: "w1", draft: long, keepalive: false });
  });

  it("asks the person which words to keep when another window wrote different ones", async () => {
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    node.held.set("w1", { version: 3, draft: { body: "from the other window" } });
    store.change("conv", "w1", { body: "mine" });
    await time.pass();
    expect(store.snapshot("conv", "w1")).toMatchObject({ draft: { body: "mine" }, conflict: { draft: { body: "from the other window" } } });
    expect(node.held.get("w1")?.draft).toEqual({ body: "from the other window" });

    store.keepMine("conv", "w1");
    await settle();
    expect(node.held.get("w1")?.draft).toEqual({ body: "mine" });

    node.held.set("w1", { version: 9, draft: { body: "newer elsewhere" } });
    store.change("conv", "w1", { body: "mine again" });
    await time.pass();
    const before = store.snapshot("conv", "w1").generation;
    store.takeTheirs("conv", "w1");
    expect(store.snapshot("conv", "w1")).toMatchObject({ draft: { body: "newer elsewhere" }, generation: before + 1 });
    expect(store.snapshot("conv", "w1").conflict).toBeUndefined();
  });

  it("drops what was sent, and keeps what was typed after it was sent", async () => {
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    store.change("conv", "w1", { values: { who: "An" } });
    await time.pass();
    const sent = store.snapshot("conv", "w1").draft;
    store.settle("conv", "w1", sent);
    await settle();
    expect(node.held.get("w1")?.draft).toBeNull();
    expect(store.snapshot("conv", "w1").draft).toBeUndefined();

    store.change("conv", "w1", { body: "saved" });
    const saved = store.snapshot("conv", "w1").draft;
    store.change("conv", "w1", { body: "saved, then more" });
    store.settle("conv", "w1", saved, 4);
    await time.pass();
    expect(node.held.get("w1")?.draft).toEqual({ body: "saved, then more" });
    expect(store.snapshot("conv", "w1").baseRevision).toBe(4);
  });

  it("keeps the words on screen while the node is away and writes them once it answers", async () => {
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    node.offline(true);
    store.change("conv", "w1", { body: "offline words" });
    await time.pass();
    expect(store.snapshot("conv", "w1")).toMatchObject({ draft: { body: "offline words" }, save: "failed" });
    node.offline(false);
    store.retryFailed();
    await settle();
    expect(node.held.get("w1")?.draft).toEqual({ body: "offline words" });
    expect(store.snapshot("conv", "w1").save).toBe("kept");
  });

  it("does not try again what the node would refuse every time, and says which refusal it was", async () => {
    for (const [status, code, save] of [
      [400, "INVALID_SCHEMA", "refused"],
      [404, "RESOURCE_NOT_FOUND", "gone"],
    ] as const) {
      const node = fakeNode();
      const time = clock();
      const store = createDraftStore(node.node, { schedule: time.schedule });
      store.load("conv", "w1");
      await settle();
      node.refuseWrites(new GatewayError(status, code, "no"));
      store.change("conv", "w1", { body: "words" });
      await time.pass();
      await time.pass();
      store.retryFailed();
      await settle();
      expect(node.attempts()).toBe(1);
      expect(store.snapshot("conv", "w1")).toMatchObject({ draft: { body: "words" }, save });

      // The next change is a new request, which may be one the node takes.
      node.refuseWrites(undefined);
      store.change("conv", "w1", { body: "fewer" });
      await time.pass();
      expect(node.held.get("w1")?.draft).toEqual({ body: "fewer" });
      expect(store.snapshot("conv", "w1").save).toBe("kept");
    }
  });

  it("tries again after an answer that can change, like a limit or a fault", async () => {
    for (const status of [429, 500]) {
      const node = fakeNode();
      const time = clock();
      const store = createDraftStore(node.node, { schedule: time.schedule });
      store.load("conv", "w1");
      await settle();
      node.refuseWrites(new GatewayError(status, "BUSY", "later"));
      store.change("conv", "w1", { body: "words" });
      await time.pass();
      expect(store.snapshot("conv", "w1").save).toBe("failed");
      node.refuseWrites(undefined);
      await time.pass();
      expect(node.held.get("w1")?.draft).toEqual({ body: "words" });
    }
  });

  it("drops a draft another window saved, and keeps one that says something else", async () => {
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    store.change("conv", "w1", { body: "shared words" });
    await time.pass();

    // The other window saved exactly these words, so the node dropped the draft.
    node.held.set("w1", { version: 2, draft: null });
    store.recheck("conv", "w1", { body: "shared words" });
    await settle();
    expect(store.snapshot("conv", "w1")).toMatchObject({ draft: undefined, save: "idle" });

    // It saved something else: these words are still unsaved, so they are kept again.
    store.change("conv", "w1", { body: "only here" });
    await time.pass();
    node.held.set("w1", { version: 4, draft: null });
    store.recheck("conv", "w1", { body: "what was saved" });
    await settle();
    expect(node.held.get("w1")).toEqual({ version: 5, draft: { body: "only here" } });
    expect(store.snapshot("conv", "w1")).toMatchObject({ draft: { body: "only here" }, save: "kept" });

    // It holds a different draft: the person chooses.
    node.held.set("w1", { version: 6, draft: { body: "typed over there" } });
    store.recheck("conv", "w1", { body: "what was saved" });
    await settle();
    expect(store.snapshot("conv", "w1")).toMatchObject({ draft: { body: "only here" }, conflict: { draft: { body: "typed over there" } } });
  });

  it("keeps words whose write was still unanswered when a save elsewhere dropped them", async () => {
    const node = fakeNode();
    const time = clock();
    let answer: (() => void) | undefined;
    const held: DraftNode = {
      read: node.node.read,
      async write(...args) {
        const written = await node.node.write(...args);
        await new Promise<void>((resolve) => (answer = resolve));
        return written;
      },
    };
    const store = createDraftStore(held, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    store.change("conv", "w1", { body: "only here" });
    await time.pass();

    node.held.set("w1", { version: 2, draft: null });
    store.recheck("conv", "w1", { body: "saved elsewhere" });
    await settle();
    answer?.();
    await settle();
    expect(node.held.get("w1")).toEqual({ version: 3, draft: { body: "only here" } });
  });

  it("reads again when the node could not be read after a save elsewhere", async () => {
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    store.change("conv", "w1", { body: "only here" });
    await time.pass();

    node.held.set("w1", { version: 2, draft: null });
    node.offline(true);
    store.recheck("conv", "w1", { body: "saved elsewhere" });
    await settle();
    node.offline(false);
    await time.pass();
    await settle();
    expect(node.held.get("w1")).toEqual({ version: 3, draft: { body: "only here" } });
  });

  it("keeps what waits on an approval until that has run, and leaves newer words alone", async () => {
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    store.change("conv", "w1", { values: { who: "An" } });
    await time.pass();
    store.awaitApproval("conv", "w1", store.snapshot("conv", "w1").draft, "appr_1");
    await settle();
    expect(node.held.get("w1")?.draft).toEqual({ values: { who: "An" }, awaitingApproval: "appr_1" });
    store.approvalsRan("conv", "w1", new Set(["appr_other"]));
    expect(store.snapshot("conv", "w1").draft).toBeDefined();
    const before = store.snapshot("conv", "w1").generation;
    store.approvalsRan("conv", "w1", new Set(["appr_1"]));
    await settle();
    expect(store.snapshot("conv", "w1")).toMatchObject({ draft: undefined, generation: before + 1 });
    expect(node.held.get("w1")?.draft).toBeNull();

    store.change("conv", "w1", { values: { who: "An" } });
    const sent = store.snapshot("conv", "w1").draft;
    store.change("conv", "w1", { values: { who: "Binh" } });
    store.awaitApproval("conv", "w1", sent, "appr_2");
    await time.pass();
    expect(node.held.get("w1")?.draft).toEqual({ values: { who: "Binh" } });
  });

  it("drops a form's values that another window sent, so they are not sent again", async () => {
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    store.change("conv", "w1", { values: { who: "An" } });
    await time.pass();
    await expect(store.recheckForm("conv", "w1")).resolves.toBe(false);

    // The other window sent these values, so the node dropped the draft.
    node.held.set("w1", { version: 2, draft: null });
    const before = store.snapshot("conv", "w1").generation;
    await expect(store.recheckForm("conv", "w1")).resolves.toBe(true);
    expect(store.snapshot("conv", "w1")).toMatchObject({ draft: undefined, sentElsewhere: "done", generation: before + 1 });
    await time.pass();
    expect(node.held.get("w1")).toEqual({ version: 2, draft: null });

    // New words are a new send, and nothing is said about the old one.
    store.change("conv", "w1", { values: { who: "Binh" } });
    expect(store.snapshot("conv", "w1").sentElsewhere).toBeUndefined();
  });

  it("answers every read begun before another window's send was seen that the form no longer stands", async () => {
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    store.change("conv", "w1", { values: { who: "An" } });
    await time.pass();
    node.held.set("w1", { version: 2, draft: null });
    // One as the window is returned to, and one as Send is pressed in the same moment.
    const onReturn = store.recheckForm("conv", "w1");
    const onPress = store.recheckForm("conv", "w1");
    await expect(onReturn).resolves.toBe(true);
    await expect(onPress).resolves.toBe(true);
  });

  it("says a form's values are waiting on an approval another window asked for, and keeps them", async () => {
    const node = fakeNode();
    const time = clock();
    const store = createDraftStore(node.node, { schedule: time.schedule });
    store.load("conv", "w1");
    await settle();
    store.change("conv", "w1", { values: { who: "An" } });
    await time.pass();
    node.held.set("w1", { version: 2, draft: { values: { who: "An" }, awaitingApproval: "appr_1" } });
    await expect(store.recheckForm("conv", "w1")).resolves.toBe(true);
    expect(store.snapshot("conv", "w1")).toMatchObject({ draft: { values: { who: "An" }, awaitingApproval: "appr_1" }, sentElsewhere: "waiting" });
    expect(store.snapshot("conv", "w1").conflict).toBeUndefined();

    // Other values written elsewhere are the person's to choose between, before these are sent.
    node.held.set("w1", { version: 3, draft: { values: { who: "Chi" } } });
    await expect(store.recheckForm("conv", "w1")).resolves.toBe(true);
    expect(store.snapshot("conv", "w1").conflict).toMatchObject({ draft: { values: { who: "Chi" } } });
  });
});

/** The browser's storage, which outlives the page that wrote to it. */
function device(): LeftDraftStorage & { keys: () => string[] } {
  const held = new Map<string, string>();
  return {
    getItem: (key) => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
    removeItem: (key) => void held.delete(key),
    key: (index) => [...held.keys()][index] ?? null,
    get length() {
      return held.size;
    },
    keys: () => [...held.keys()],
  };
}

/** A node whose writes are answered only when the test says, as a slow connection does. */
function heldBack(node: DraftNode): { node: DraftNode; answer: () => Promise<void> } {
  const waiting: (() => Promise<void>)[] = [];
  return {
    node: {
      read: (conversationId, instanceId) => node.read(conversationId, instanceId),
      write: (conversationId, instanceId, request, how) =>
        new Promise((resolve, reject) => {
          waiting.push(() => node.write(conversationId, instanceId, request, how).then(resolve, reject));
        }),
    },
    async answer() {
      for (const run of waiting.splice(0)) await run();
      await settle();
    },
  };
}

describe("words still on their way when the page closes", () => {
  /** Far larger than a browser lets a request carry past its page. */
  const long = (word: string): Record<string, unknown> => ({ values: { story: word.repeat(70_000) } });

  async function typedWhileWriting() {
    const node = fakeNode();
    const time = clock();
    const storage = device();
    const slow = heldBack(node.node);
    const page = createDraftStore(slow.node, { schedule: time.schedule, left: storage });
    page.load("conv", "w1");
    await settle();
    page.change("conv", "w1", long("a"));
    page.change("conv", "w1", long("b"), 3);
    // The page goes: the write in flight is cut off and so is the one made on the way out.
    page.flushAll({ keepalive: true });
    const next = async (from: DraftNode = node.node) => {
      const reloaded = createDraftStore(from, { schedule: time.schedule, left: storage });
      reloaded.load("conv", "w1");
      await settle();
      return reloaded;
    };
    return { node, storage, slow, page, next };
  }

  it("are taken up and written by the next page", async () => {
    const { node, storage, next } = await typedWhileWriting();
    const reloaded = await next();
    expect(reloaded.snapshot("conv", "w1")).toMatchObject({ status: "ready", draft: long("b"), baseRevision: 3, conflict: undefined });
    expect(node.held.get("w1")?.draft).toEqual(long("b"));
    expect(storage.keys()).toEqual([]);
  });

  it("are taken up when only the write already in flight arrived", async () => {
    const { node, next } = await typedWhileWriting();
    node.held.set("w1", { version: 1, draft: long("a") });
    const reloaded = await next();
    expect(reloaded.snapshot("conv", "w1")).toMatchObject({ draft: long("b"), conflict: undefined });
    expect(node.held.get("w1")).toEqual({ version: 2, draft: long("b") });
  });

  it("are asked about when another window changed the draft meanwhile", async () => {
    const { node, storage, next } = await typedWhileWriting();
    node.held.set("w1", { version: 4, draft: { values: { story: "theirs" } } });
    const reloaded = await next();
    expect(reloaded.snapshot("conv", "w1")).toMatchObject({ draft: long("b"), conflict: { draft: { values: { story: "theirs" } } } });
    expect(node.held.get("w1")?.draft).toEqual({ values: { story: "theirs" } });
    // Not decided yet, so leaving again must not lose them.
    reloaded.flushAll({ keepalive: true });
    expect(storage.keys()).toHaveLength(1);
    reloaded.takeTheirs("conv", "w1");
    expect(storage.keys()).toEqual([]);
  });

  it("are not offered again once the form was sent elsewhere", async () => {
    const { node, storage, next } = await typedWhileWriting();
    node.held.set("w1", { version: 3, draft: null });
    const reloaded = await next();
    expect(reloaded.snapshot("conv", "w1").draft).toBeUndefined();
    expect(node.held.get("w1")).toEqual({ version: 3, draft: null });
    expect(storage.keys()).toEqual([]);
  });

  it("are shown while the node cannot be read, and written when it can", async () => {
    const { node, next } = await typedWhileWriting();
    node.offline(true);
    const reloaded = await next();
    expect(reloaded.snapshot("conv", "w1")).toMatchObject({ status: "ready", draft: long("b"), save: "failed" });
    node.offline(false);
    reloaded.retryFailed();
    await settle();
    expect(node.held.get("w1")?.draft).toEqual(long("b"));
  });

  it("are forgotten once the node has answered for them, when the page was only put aside", async () => {
    const { storage, slow } = await typedWhileWriting();
    await slow.answer();
    await slow.answer();
    expect(storage.keys()).toEqual([]);
  });

  it("keep a sent form sent when the page closes before the node dropped its draft", async () => {
    const node = fakeNode();
    const time = clock();
    const storage = device();
    node.held.set("w1", { version: 1, draft: { values: { story: "sent" } } });
    const slow = heldBack(node.node);
    const page = createDraftStore(slow.node, { schedule: time.schedule, left: storage });
    page.load("conv", "w1");
    await settle();
    page.settle("conv", "w1", page.snapshot("conv", "w1").draft);
    page.flushAll({ keepalive: true });
    const reloaded = createDraftStore(node.node, { schedule: time.schedule, left: storage });
    reloaded.load("conv", "w1");
    await settle();
    expect(reloaded.snapshot("conv", "w1").draft).toBeUndefined();
    expect(node.held.get("w1")).toEqual({ version: 2, draft: null });
  });

  it("are still asked about after another reload, and never written over the other window unasked", async () => {
    const { node, next } = await typedWhileWriting();
    node.held.set("w1", { version: 4, draft: { values: { story: "theirs" } } });
    const second = await next();
    second.flushAll({ keepalive: true });
    const third = await next();
    expect(third.snapshot("conv", "w1")).toMatchObject({ draft: long("b"), conflict: { draft: { values: { story: "theirs" } } } });
    expect(node.held.get("w1")).toEqual({ version: 4, draft: { values: { story: "theirs" } } });
  });

  it("do not bring a sent form back when the node could not be read as the page opened", async () => {
    const { node, storage, next } = await typedWhileWriting();
    node.held.set("w1", { version: 3, draft: null });
    node.offline(true);
    const reloaded = await next();
    expect(reloaded.snapshot("conv", "w1")).toMatchObject({ draft: long("b"), save: "failed" });
    node.offline(false);
    // Send is pressed before anything else has read the node: the words are compared first, and are not to be sent.
    await expect(reloaded.recheckForm("conv", "w1")).resolves.toBe(true);
    expect(reloaded.snapshot("conv", "w1").draft).toBeUndefined();
    expect(node.held.get("w1")).toEqual({ version: 3, draft: null });
    expect(storage.keys()).toEqual([]);
  });

  it("keep what was typed over them while the node could not be read", async () => {
    const { node, next } = await typedWhileWriting();
    node.offline(true);
    const reloaded = await next();
    reloaded.change("conv", "w1", { values: { story: "typed offline" } });
    node.offline(false);
    reloaded.retryFailed();
    await settle();
    expect(node.held.get("w1")?.draft).toEqual({ values: { story: "typed offline" } });
  });

  it("are not set down again once this browser stopped being let in", async () => {
    const node = fakeNode();
    const storage = device();
    const store = createDraftStore(node.node, { schedule: clock().schedule, left: storage });
    store.load("conv", "w1");
    await settle();
    store.change("conv", "w1", { body: "mine" });
    stopKeepingLeftDrafts();
    store.flushAll({ keepalive: true });
    expect(storage.keys()).toEqual([]);
  });

  it("ask about a note's words when the node no longer has its draft, rather than writing them back", async () => {
    const node = fakeNode();
    const storage = device();
    keepLeftDraft(storage, "conv", "n1", "gone", { version: 1, draft: { body: "abc and the rest" } });
    node.held.set("n1", { version: 2, draft: null });
    const store = createDraftStore(node.node, { schedule: clock().schedule, left: storage });
    store.load("conv", "n1");
    await settle();
    expect(store.snapshot("conv", "n1")).toMatchObject({ draft: { body: "abc and the rest" }, conflict: { version: 2 } });
    expect(node.held.get("n1")).toEqual({ version: 2, draft: null });
    store.keepMine("conv", "n1");
    await settle();
    expect(node.held.get("n1")?.draft).toEqual({ body: "abc and the rest" });
    expect(storage.keys()).toEqual([]);
  });

  it("send nothing while they cannot be compared, and say a form's values went elsewhere once they can", async () => {
    const { node, next } = await typedWhileWriting();
    node.held.set("w1", { version: 3, draft: null });
    node.offline(true);
    const reloaded = await next();
    await expect(reloaded.recheckForm("conv", "w1")).resolves.toBe(true);
    expect(reloaded.snapshot("conv", "w1")).toMatchObject({ draft: long("b"), save: "failed" });
    node.offline(false);
    await expect(reloaded.recheckForm("conv", "w1")).resolves.toBe(true);
    expect(reloaded.snapshot("conv", "w1")).toMatchObject({ draft: undefined, sentElsewhere: "done" });
  });

  it("do not swallow a press when the node turns out to hold exactly what is shown", async () => {
    const { node, next } = await typedWhileWriting();
    node.held.set("w1", { version: 2, draft: long("b") });
    node.offline(true);
    const reloaded = await next();
    const drawn = reloaded.snapshot("conv", "w1").generation;
    const sent = reloaded.snapshot("conv", "w1").draft;
    node.offline(false);
    await expect(reloaded.recheckForm("conv", "w1")).resolves.toBe(false);
    expect(reloaded.snapshot("conv", "w1")).toMatchObject({ generation: drawn, save: "idle" });
    // The send that follows drops the draft, so the values are not filled in again.
    reloaded.settle("conv", "w1", sent);
    await settle();
    expect(node.held.get("w1")?.draft).toBeNull();
  });

  it("do not offer to wipe newer words with a discard that never arrived", async () => {
    const node = fakeNode();
    const storage = device();
    keepLeftDraft(storage, "conv", "w1", "gone", { version: 1 });
    node.held.set("w1", { version: 3, draft: { values: { story: "newer" } } });
    const store = createDraftStore(node.node, { schedule: clock().schedule, left: storage });
    store.load("conv", "w1");
    await settle();
    expect(store.snapshot("conv", "w1")).toMatchObject({ draft: { values: { story: "newer" } }, conflict: undefined });
    expect(storage.keys()).toEqual([]);
  });

  it("leave the mark of the same words sent for approval from elsewhere", async () => {
    const node = fakeNode();
    const storage = device();
    keepLeftDraft(storage, "conv", "w1", "gone", { version: 0, draft: { values: { who: "An" } } });
    node.held.set("w1", { version: 2, draft: { values: { who: "An" }, awaitingApproval: "appr_1" } });
    const store = createDraftStore(node.node, { schedule: clock().schedule, left: storage });
    store.load("conv", "w1");
    await settle();
    expect(store.snapshot("conv", "w1")).toMatchObject({ draft: { awaitingApproval: "appr_1" }, conflict: undefined });
    expect(node.writes).toEqual([]);
  });

  it("are not removed or replaced by another window's own writes", async () => {
    const node = fakeNode();
    const time = clock();
    const storage = device();
    const other = createDraftStore(node.node, { schedule: time.schedule, left: storage });
    other.load("conv", "w1");
    await settle();
    keepLeftDraft(storage, "conv", "w1", "closed", { version: 0, draft: { body: "from the closed window" } });
    other.change("conv", "w1", { body: "other" });
    await time.pass();
    expect(storage.keys()).toEqual(["cc_left:conv:w1:closed"]);
    other.change("conv", "w1", { body: "other, more" });
    other.flushAll({ keepalive: true });
    expect(storage.keys()).toContain("cc_left:conv:w1:closed");
  });

  it("are removed after a week when no widget came back for them", () => {
    const storage = device();
    keepLeftDraft(storage, "conv", "w1", "page", { version: 0, draft: { body: "old" } }, 1_000);
    storage.setItem("cc_left:conv:w2:page", "{half");
    storage.setItem("cc_onboarded", "1");
    sweepLeftDrafts(storage, 1_000 + 8 * 24 * 60 * 60 * 1000);
    expect(storage.keys()).toEqual(["cc_onboarded"]);
  });
});
