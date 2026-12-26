import { describe, expect, it } from "vitest";

import type { WidgetDraftRead, WidgetDraftWriteRequest } from "@clarkcant/contracts";

import { GatewayError } from "../src/api.ts";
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
