import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { conversationIdSchema, DEFAULT_EXECUTION_POLICY_CONFIG, type MessageRecord } from "@clarkcant/contracts";
import type { ModelTurnInput } from "@clarkcant/core";
import { FakePiAdapter } from "@clarkcant/pi-adapter";
import { appendMessage, createConversation, nextMessageSequence } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { acceptedHomepageTarget, homepageLaunch, homepageProposal } from "../src/homepage-launch.ts";
import { createModelTurn } from "../src/model-turn.ts";
import { createNodeTools } from "../src/node-tools.ts";
import { ownedResources } from "../src/preflight.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { VoiceWebsiteRequest } from "../src/voice-website-request.ts";

const conversationId = conversationIdSchema.parse("conv_homepage");
let dir: string;
let services: NodeServices;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-homepage-")));
  services = bootNodeServices({ dataDir: dir, label: "Browser handoff" });
  const { db, nodeId, now } = services.conductor;
  createConversation(db, { conversationId, homeNodeId: nodeId, at: now() });
});

afterEach(async () => {
  services.runtime.close();
  await removeTestDirectory(dir);
});

function request(text: string, channel: "voice" | "chat" = "chat", fields: Partial<MessageRecord> = {}): ModelTurnInput {
  const { db, nodeId, now, newId } = services.conductor;
  const userMessageId = newId("msg");
  appendMessage(db, {
    messageId: userMessageId, conversationId, role: "user", authorNodeId: nodeId, createdAt: now(),
    origin: "person", surface: channel === "voice" ? "voice" : "composer", delivery: "accepted",
    blocks: [{ type: "text", format: "markdown", content: text, streaming: false }], ...fields,
  }, nextMessageSequence(db, conversationId));
  return {
    conversationId, text, channel, origin: "person", userMessageId, messageId: newId("msg"),
    principal: { kind: "user", nodeId: nodeId as never, principalId: services.runtime.identity.ownerPrincipalId as never },
  };
}

describe("a named homepage in the person's default browser", () => {
  it("requires the matching user message, node, owner, surface and complete request", () => {
    const target = (input: ModelTurnInput) => acceptedHomepageTarget(services.runtime, input);
    const text = "Mở Google";
    const input = request(text);
    const yes = request("yes");
    expect(target(input)).toBe("Google");
    expect(target(yes)).toBeUndefined();
    expect(target({ ...input, userMessageId: yes.userMessageId! })).toBeUndefined();
    expect(target({ ...input, text: "Mở Facebook" })).toBeUndefined();
    expect(target({ ...input, channel: "voice" })).toBeUndefined();
    expect(target(request(text, "voice"))).toBeUndefined();
    expect(target({ ...input, attached: true })).toBeUndefined();
    expect(target({ ...input, commandLimit: { forbidden: true } })).toBeUndefined();
    expect(target({ ...input, principal: { ...input.principal, principalId: "p_other" as never } })).toBeUndefined();
    expect(target({ ...input, projectLookupOnly: true })).toBeUndefined();
    expect(target({ ...input, dataAtStart: () => text })).toBeUndefined();
    expect(target(request(text, "chat", { role: "assistant" }))).toBeUndefined();
    expect(target(request(text, "chat", { authorNodeId: "node_other" }))).toBeUndefined();
    expect(target(request(text, "chat", { authorPrincipalId: "p_other" }))).toBeUndefined();
    expect(target(request(text, "chat", { blocks: [
      { type: "text", format: "plain", content: text, streaming: false },
      { type: "text", format: "plain", content: "open Facebook", streaming: false },
    ] }))).toBeUndefined();
  });

  it("builds one platform-specific shell command from the home page catalog", () => {
    expect(homepageLaunch("Google", undefined, "win32")?.command).toBe('start "" "https://www.google.com/"');
    expect(homepageLaunch("Google", undefined, "darwin")?.command).toBe('open "https://www.google.com/"');
    expect(homepageLaunch("Google", undefined, "linux")?.command).toBe('xdg-open "https://www.google.com/"');
    expect(homepageLaunch("Google", undefined, "aix")).toBeUndefined();
    expect(homepageLaunch("Google.example")).toBeUndefined();
    expect(homepageLaunch(undefined, new VoiceWebsiteRequest("Open Google", "Google").current())).toBeUndefined();
    const scope = homepageLaunch("Google")!;
    for (const command of [
      "open https://google.org", "open https://google.com/path", "open http://google.com", "open https://facebook.com",
      "open https://google.com && echo second", "open https://www.google.com.evil.example/",
    ]) expect(homepageProposal(scope, "run_command", { command })).toBe(false);
    expect(homepageProposal(scope, "start_browser_task", { urls: ["https://www.google.com/"] })).toBe(false);
    expect(homepageProposal(scope, "ask_user", {})).toBe(false);
    for (const key of ["cwd", "where", "secretRef", "secretEnvVar", "why"]) {
      expect(homepageProposal(scope, "run_command", { command: scope.command, [key]: "extra" })).toBe(false);
    }
  });

  it.each([
    ["voice", "Mở website Google", "Facebook"],
    ["chat", "Mở website Google", "Google"],
    ["voice", "website Google đi", "Google"],
    ["chat", "website Google đi", "Google"],
  ] as const)("keeps exactly one %s launch on the actual host approval path for %s", async (channel, text, target) => {
    const input = request(text, channel);
    const speech = new VoiceWebsiteRequest(input.text, "Google");
    if (channel === "voice") {
      if (target !== "Google") {
        speech.hold(() => {});
        expect(speech.replace(target, false)).toBe(true);
      }
      input.voiceRevision = speech.current;
    }
    const command = homepageLaunch(target)!.command;
    const proposals = [
      { command: "open https://github.com/" }, { command, where: "somewhere" }, { command, secretRef: "unused" },
      { command: "open https://" + target.toLowerCase() + ".com" }, { command },
    ];
    const adapter = new FakePiAdapter({ script: [
      { callTools: proposals.map((params) => ({ name: "run_command", params })), reply: "Waiting for approval" }, "Hello",
    ] });
    const { search, projects, conductor, runtime } = services;
    const turn = await createModelTurn({
      env: { CC_MODEL_PROVIDER: "test-provider", CC_MODEL_ID: "test-model" }, cwd: dir, adapter,
      homepageTarget: (message) => acceptedHomepageTarget(runtime, message),
      extraTools: ({ origin, commandsForbidden }) => createNodeTools({
        search, projects, origin, commandsForbidden,
        command: {
          approvals: () => conductor, autonomy: () => ({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" }),
          resources: () => ownedResources([dir]), fallbackCwd: () => dir, newId: () => conductor.newId("tool"),
        },
      }),
    });
    try {
      const reply = await turn!.answer(input);
      expect(adapter.activeToolNames("fake-session-1")).toEqual(["run_command"]);
      expect(adapter.allPrompts()[0]).toContain(JSON.stringify({ command }));
      const approvals = reply.segments?.flatMap((segment) =>
        segment.kind === "host-card" && segment.block.type === "approval-card" ? [segment.block] : []);
      expect(approvals).toHaveLength(1);
      expect(JSON.parse(String(approvals![0]!.payload))).toMatchObject({ command, cwd: dir });
      expect(reply.segments?.filter((segment) => segment.kind === "block" && segment.block.type === "tool-activity")).toHaveLength(1);
      expect(runtime.db.prepare("SELECT * FROM events WHERE kind = 'effect.executed'").all()).toHaveLength(0);
      if (channel === "chat") {
        await turn!.answer(request("Hello"));
        expect(adapter.activeToolNames("fake-session-1")).toContain("find_project");
      }
    } finally {
      await turn?.dispose();
    }
  });
});
