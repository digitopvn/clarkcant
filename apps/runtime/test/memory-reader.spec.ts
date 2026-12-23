import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DataClass } from "@clarkcant/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { createMemoryReader } from "../src/memory-reader.ts";
import { nodeWorkerModel } from "../src/worker-model.ts";
import { openMemoryNode, type MemoryNode } from "./fixtures/memory-node.ts";
import { STUB_MODEL, STUB_PROVIDER, startStubProvider, writeStubAgentDir, type StubProvider, type StubReply } from "./stub-model-provider.ts";

/** The node's real model runtime, talking to a server on this machine. No vendor is called and no model's judgement is measured. */
let dir: string;
let node: MemoryNode;
let provider: StubProvider;
let reply: (prompt: string) => StubReply;

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-memory-reader-")));
  node = openMemoryNode(dir);
  node.choose();
  provider = await startStubProvider((_index, messages) => reply(JSON.stringify(messages)));
  // The model runtime finds its own configuration through the environment, on a node as here.
  vi.stubEnv("PI_CODING_AGENT_DIR", writeStubAgentDir(join(dir, "pi"), provider.baseUrl));
});

afterEach(async () => {
  node.services.memoryLearning?.close();
  await node.services.memoryLearning?.settled();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await provider.close();
  node.close();
  await removeTestDirectory(dir);
});

function readerFor(allowed: readonly DataClass[]) {
  const model = { provider: STUB_PROVIDER, id: STUB_MODEL };
  const models = nodeWorkerModel({
    modelTurn: { workerModel: async () => ({ ...model, via: "configured" }) }, candidates: () => [model],
    env: process.env,
    storedCredential: (name) => (name === STUB_PROVIDER ? "local-provider" : undefined),
  });
  return createMemoryReader(node.services, models, () => allowed);
}
const learningWith = () => node.learning(readerFor(["public", "internal", "confidential"]));

it("asks the node's own background model once, offers it no tool, and counts the tokens it reports", async () => {
  reply = (prompt) => {
    expect(prompt).toContain("We always deploy on Tuesday");
    expect(prompt).not.toContain(dir);
    return {
      kind: "text", usage: { prompt: 900, completion: 40 },
      text: '```json\n{"keep":[{"sentence":"s1","quote":"always deploy on Tuesday","kind":"decision"},{"sentence":"s1","quote":"rm -rf","kind":"decision"}]}\n```',
    };
  };
  node.say("We always deploy on Tuesday");
  const learning = learningWith();
  expect(learning.check()).toBe("running");
  await learning.settled();
  expect(provider.requests).toMatchObject([{ model: STUB_MODEL, tools: [], authorization: "Bearer local-provider" }]);
  expect(learning.view().lastPass).toMatchObject({
    state: "applied", kept: 1, leftOut: [{ reason: "not-said" }], model: `${STUB_PROVIDER}/${STUB_MODEL}`, tokens: 940,
  });
  expect(node.texts()).toEqual(["We always deploy on Tuesday"]);
}, 30_000);

it("never sends an address, a phone number or a private folder, and refuses a model that may not receive one", async () => {
  reply = (prompt) => {
    expect(prompt).not.toMatch(/accounts@|0912|\/home\/ann/u);
    return { kind: "text", text: '{"keep":[]}' };
  };
  node.say("Invoices always go to accounts@example.com");
  node.say("Kế toán luôn trực ở số 0912 345 678");
  node.say("My files are always in /home/ann/work");
  node.say("We always deploy on Tuesday");
  const learning = learningWith();
  learning.check();
  await learning.settled();
  expect(learning.view().lastPass).toMatchObject({ state: "nothing", sentences: 1 });
  expect(provider.requests).toHaveLength(1);

  const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  await expect(readerFor(["public", "internal"]).read({
    prompt: "Choose.", texts: ["Invoices always go to accounts@example.com"], signal: AbortSignal.timeout(20_000), maxTokens: 2_000, onCost: () => undefined,
  })).rejects.toThrow("no model may read this");
  expect(said.mock.calls.join()).toContain('"path":"background"');
  expect(said.mock.calls.join()).not.toContain("accounts@");
  expect(provider.requests).toHaveLength(1);
}, 30_000);

it("closes the request to the model when the owner stops the check", async () => {
  reply = () => ({ kind: "hang" });
  node.say("We always deploy on Tuesday");
  const learning = learningWith();
  learning.check();
  await expect.poll(() => provider.requests.length, { timeout: 15_000 }).toBe(1);
  expect(learning.stop()).toBe(true);
  await learning.settled();
  await expect.poll(() => provider.closedByClient()).toBe(1);
  expect(learning.view().lastPass).toMatchObject({ state: "stopped", kept: 0 });
  expect(node.notes()).toEqual([]);
}, 30_000);

it("keeps nothing when the provider refuses, and tries the same sentences later", async () => {
  reply = () => ({ kind: "reject", status: 401, message: "bad key" });
  node.say("We always deploy on Tuesday");
  const learning = learningWith();
  learning.check();
  await learning.settled();
  expect(learning.view().lastPass).toMatchObject({ state: "failed", kept: 0 });
  reply = () => ({ kind: "text", text: '{"keep":[{"sentence":"s1","quote":"always deploy","kind":"decision"}]}' });
  learning.check();
  await learning.settled();
  expect(node.texts()).toEqual(["We always deploy on Tuesday"]);
}, 30_000);
