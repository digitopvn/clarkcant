import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { TURN_SCENE_VERSION, workspaceViewSchema, type SceneTarget, type TurnSnapshot } from "@clarkcant/contracts";
import { allRows, upsertArtifact } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { writeBlob } from "../src/blobs.ts";
import { answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { createCodingAgentTool } from "../src/coding-agents/tool.ts";
import { meantByTurn } from "../src/scene-grounding/index.ts";
import { agentNode, conversationId, git, until, type AgentNode } from "./fixtures/coding-agents/node.ts";
import { png } from "./fixtures/selected-images.ts";

/**
 * What the person points at on the canvas while they hand work to an agent. The canvas, the reading of the sentence, the
 * routes and the run are the node's own; the model's one call and the agent's program are scripted.
 */
const { it, settled } = trackedTests(60_000);
let node: AgentNode;

beforeEach(async () => {
  node = agentNode();
  file("art_menu", "text/plain", "Phở bò 45k\n");
  file("art_photo", "image/png", png(7));
  await canvas({
    photo: ["Ảnh quán", shown("art_photo")], menu: ["Thực đơn", shown("art_menu")], idea: ["Ý tưởng", { kind: "note" }],
  });
  node.say("Mình đang làm dự án Atlas");
});
afterEach(async () => {
  await settled();
  await node.close();
});

const digests = new Map<string, string>();
function file(artifactId: string, mimeType: string, bytes: Buffer | string): void {
  const { runtime: { db, dataDir, identity }, conductor } = node.services;
  const content = Buffer.from(bytes);
  const blob = writeBlob({ dataDir, bytes: content, extension: mimeType === "image/png" ? "png" : "txt" });
  digests.set(artifactId, blob.digest);
  upsertArtifact(db, {
    artifactId, digest: blob.digest, sizeBytes: content.length, mimeType, classification: "internal", originNodeId: identity.nodeId, blobPath: blob.blobPath,
    createdAt: conductor.now(),
  });
}
const shown = (artifactId: string): SceneTarget =>
  ({ kind: "artifact", nodeId: node.services.runtime.identity.nodeId, artifactId, revision: digests.get(artifactId) }) as SceneTarget;

let screen: TurnSnapshot;
async function canvas(items: Record<string, readonly [title: string, target: SceneTarget]>): Promise<void> {
  const { scene } = workspaceViewSchema.parse((await node.request("GET", "/workspace")).body);
  const added = await node.request("POST", `/workspace/scenes/${scene.sceneId}/commands`, {
    v: 1, clientId: "client_page", after: scene.cursor,
    commands: Object.entries(items).map(([id, [title, target]], index) => ({
      v: 1, commandId: `cmd_add_${id}`, base: scene.cursor, type: "item.add", itemId: `sitem_${id}`, target, title, ...(target.kind === "note" ? { note: title } : {}),
      position: { x: index * 400, y: 0 }, size: { width: 300, height: 200 },
    })),
  });
  expect(added.status).toBe(200);
  screen = {
    v: TURN_SCENE_VERSION, clientId: "client_page", surface: "canvas", sceneId: scene.sceneId, sceneRevision: scene.revision, settled: true,
    things: Object.entries(items).map(([id, [title]], index) => ({
      ref: `item:sitem_${id}`, kind: "item", label: title, itemId: `sitem_${id}`, revision: index + 1, rect: { x: index * 400, y: 0, width: 300, height: 200 },
    })) as TurnSnapshot["things"],
    selection: [], focus: null, recent: [], pinned: [],
  };
}

const LOOK = "[[run ls .clark-inputs-*]] [[write a.txt|one]]";
/** Stands in for the model's turn: one call, with what the host gave this turn and nothing the test adds. */
function modelCalls(params: Record<string, unknown> = {}): string[] {
  const answers: string[] = [];
  node.services.conductor.composeFromIntent = async ({ userMessageId, origin, pointedAt }) => {
    const { text } = await createCodingAgentTool({
      services: () => node.services, conversationId, principalId: node.services.runtime.identity.ownerPrincipalId,
      origin: () => origin, userMessageId: () => userMessageId, signal: () => new AbortController().signal, pointedAt: () => pointedAt?.() ?? [],
    }).execute({ action: "start", agent: "Claude", project: "Atlas", instructions: LOOK, ...params }, {} as never);
    answers.push(text);
    return { text: "—", block: { type: "text", format: "plain", content: "—", streaming: false } };
  };
  return answers;
}

/** One sentence with something chosen on the canvas, the way the composer sends it or the way a voice session answers it. */
async function tell(how: "typed" | "spoken", text: string, chosen: readonly string[]): Promise<void> {
  const snapshot = { ...screen, selection: chosen.map((id) => `item:sitem_${id}`) as TurnSnapshot["selection"] };
  if (how === "typed") {
    const sent = await node.request("POST", `/conversations/${conversationId}/messages`, { text, turnScene: { version: TURN_SCENE_VERSION, snapshot, captures: null } },
      { "x-clarkcant-surface": "composer" });
    expect([200, 202]).toContain(sent.status);
    return;
  }
  const meant = meantByTurn(node.services, { conversationId, text, source: "voice", evidence: { snapshot, pressed: [], lost: false } });
  await answerSpokenSentence(node.services, {
    conversationId, text, at: node.services.conductor.now(),
    ...(meant.kind === "data" && { pointed: { note: meant.note, data: meant.dataAtStart, things: meant.pointedAt } }),
  });
}

const tasks = () => allRows<{ task_id: string }>(node.db, "SELECT task_id FROM tasks").map(({ task_id }) => task_id);
const onlyTask = async (): Promise<string> => {
  await until("work starts", () => tasks().length > 0);
  expect(tasks()).toHaveLength(1);
  await node.settled(tasks()[0] ?? "");
  return tasks()[0] ?? "";
};

describe.skipIf(process.platform === "win32")("what the person pointed at on the canvas, for an agent they name", () => {
  for (const how of ["typed", "spoken"] as const) {
    for (const [what, id, name] of [["a picture", "photo", "1-Ảnh quán.png"], ["a file", "menu", "1-Thực đơn.txt"]] as const) {
      it(`${what} goes along as the one input of one run when it was ${how}`, async () => {
        const answers = modelCalls();
        await tell(how, "Giao Claude xem cái này", [id]);
        const taskId = await onlyTask();
        expect(node.fake.notes("claude", "launches")).toHaveLength(1);
        expect(node.fake.notes("claude", "ran").map(({ said }) => said)).toEqual([name]);
        expect(node.task(taskId)?.origin).toMatchObject({ codingAgent: { inputs: [{ kind: "artifact", label: name.slice(2).replace(/\.\w+$/u, "") }] } });
        expect(answers.join()).not.toContain(node.dir);
      });
    }
  }

  it("is named as left behind when it is not a file, and the files beside it still go", async () => {
    const answers = modelCalls();
    await tell("typed", "Giao Claude xem mấy cái này", ["idea", "menu"]);
    await onlyTask();
    expect(node.fake.notes("claude", "ran").map(({ said }) => said)).toEqual(["1-Thực đơn.txt"]);
    expect(answers[0]).toContain("could not be handed over: Ý tưởng.");
    expect(answers[0]).toContain("attached or pointed at: Thực đơn.");
  });

  it("is named as left behind also when the agent waits for the person to choose a name in the code", async () => {
    mkdirSync(join(node.project, "src"));
    writeFileSync(join(node.project, "src/other.ts"), "export const getUserID = 2;\n");
    git(node.project, "add", "src/other.ts");
    git(node.project, "commit", "-m", "second spelling");
    const answers = modelCalls({ symbol: "get user ID" });
    await tell("typed", "Giao Claude sửa get user ID theo mấy cái này", ["idea", "menu"]);
    await until("the call was made", () => answers.length > 0);
    expect(answers[0]).toContain("Nothing has started");
    expect(answers[0]).toContain("could not be handed over: Ý tưởng.");
    expect(tasks()).toEqual([]);
  });

  it("belongs to the one message it was said with, and to nothing the person did not choose", async () => {
    const answers = modelCalls({ agent: "Codex" });
    // The agent asked for is not the one the person named, so the first turn hands nothing to anybody.
    await tell("typed", "Giao Claude xem cái này", ["photo"]);
    await until("the first turn is answered", () => answers.length === 1);
    modelCalls();
    await tell("typed", "Giao Claude viết bài kiểm thử", ["menu"]);
    const taskId = await onlyTask();
    expect(node.task(taskId)?.origin).toMatchObject({ codingAgent: { runtimeId: "rt_claude_code" } });
    expect(JSON.stringify(node.task(taskId)?.origin)).not.toContain('"inputs"');
  });

  it("stays behind when it left the canvas while the turn waited, and goes nowhere with guidance to a running agent", async () => {
    const meant = meantByTurn(node.services, {
      conversationId, text: "Giao Claude xem cái này", source: "voice",
      evidence: { snapshot: { ...screen, selection: ["item:sitem_menu"] as TurnSnapshot["selection"] }, pressed: [], lost: false },
    });
    const { scene } = workspaceViewSchema.parse((await node.request("GET", "/workspace")).body);
    await node.request("POST", `/workspace/scenes/${scene.sceneId}/commands`, {
      v: 1, clientId: "client_page", after: scene.cursor, commands: [{ v: 1, commandId: "cmd_remove", base: scene.cursor, type: "item.remove", itemId: "sitem_menu" }],
    });
    expect(meant.kind === "data" && meant.pointedAt()).toEqual([{ label: "Thực đơn" }]);

    const taskId = await node.started("Have Claude work on Atlas", { action: "start", agent: "Claude", project: "Atlas", instructions: "[[wait here]]" });
    await until("the agent works", () => node.fake.reached("claude", "here"));
    const answers = modelCalls({ action: "steer" });
    await tell("typed", "Bảo Claude nhìn cái này", ["photo"]);
    await until("the agent is told", () => answers.length === 1);
    expect(answers[0]).toContain("pointed at was not handed over");
    node.fake.release("claude", "here");
    await node.settled(taskId);
  });
});
