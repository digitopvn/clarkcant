import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { conversationIdSchema, DEFAULT_EXECUTION_POLICY_CONFIG, type MessageRecord } from "@clarkcant/contracts";
import { type ModelTurnInput, requestApproval } from "@clarkcant/core";
import { FakePiAdapter } from "@clarkcant/pi-adapter";
import { appendMessage, createConversation, nextMessageSequence } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import type { BrowserHandoff, HandoffOutcome } from "../src/browser-handoff.ts";
import { acceptedHomepageTarget, homepageLaunch, homepageProposal } from "../src/homepage-launch.ts";
import { createModelTurn } from "../src/model-turn.ts";
import { createNodeTools } from "../src/node-tools.ts";
import { createOpenHomepageTool } from "../src/open-homepage-tool.ts";
import { ownedResources } from "../src/preflight.ts";
import { decideApprovalForNode } from "../src/routes/conversations.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { VoiceWebsiteRequest, websiteDestination } from "../src/voice-website-request.ts";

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

  it("takes the address from the host's own list and accepts nothing else", () => {
    expect(homepageLaunch("Google")).toEqual({ target: "Google", address: "https://www.google.com/", elsewhere: false, issued: false });
    expect(homepageLaunch("Google.example")).toBeUndefined();
    expect(homepageLaunch(undefined, new VoiceWebsiteRequest("Open Google", "Google").current())).toBeUndefined();
    const scope = homepageLaunch("Google")!;
    expect(homepageProposal(scope, "open_homepage", { address: scope.address })).toBe(true);
    for (const address of [
      "https://google.org", "https://google.com/path", "http://www.google.com/", "https://www.facebook.com/", "https://google.com",
      "https://www.google.com/ && echo second", "https://www.google.com.evil.example/", "file:///etc/hosts", undefined, 1,
    ]) expect(homepageProposal(scope, "open_homepage", { address })).toBe(false);
    expect(homepageProposal(scope, "open_homepage", { address: scope.address, why: "extra" })).toBe(false);
    expect(homepageProposal(scope, "run_command", { command: 'xdg-open "https://www.google.com/"' })).toBe(false);
    expect(homepageProposal(scope, "start_browser_task", { urls: ["https://www.google.com/"] })).toBe(false);
    expect(homepageProposal(scope, "ask_user", {})).toBe(false);
    expect(homepageProposal({ ...scope, issued: true }, "open_homepage", { address: scope.address })).toBe(false);
  });

  it("knows a site on that list by its own address too, and still guesses nothing beside it", () => {
    for (const [said, address] of [
      ["Open github.com", "https://github.com/"], ["mở google.com", "https://www.google.com/"], ["Mở trang web www.youtube.com", "https://www.youtube.com/"],
    ] as const) expect(homepageLaunch(websiteDestination(said))?.address, said).toBe(address);
    for (const said of ["Open google.net", "open www.google.com.uk", "open google.com.evil.example", "open github.io"]) {
      expect(homepageLaunch(websiteDestination(said)), said).toBeUndefined();
    }
    const scope = homepageLaunch("github.com")!;
    expect(homepageProposal(scope, "open_homepage", { address: scope.address })).toBe(true);
    expect(homepageProposal(scope, "open_homepage", { address: "https://gitlab.com/" })).toBe(false);
  });

  /** The browser of this computer, recording what it was handed. */
  const browserOf = (outcome: HandoffOutcome = { handed: true }) => {
    const opened: string[] = [];
    const browser: BrowserHandoff = {
      available: () => outcome.handed || outcome.why !== "no-browser",
      open: async (address) => { opened.push(address); return outcome; },
    };
    return { browser, opened };
  };

  const turnWith = async (
    adapter: FakePiAdapter,
    browser: BrowserHandoff,
    options: { mode?: "ask" | "guarded" | "autonomous"; language?: "vi" | "en"; prohibited?: boolean; ran?: string[] } = {},
  ) => {
    const { search, projects, conductor, runtime } = services;
    return (await createModelTurn({
      env: { CC_MODEL_PROVIDER: "test-provider", CC_MODEL_ID: "test-model" }, cwd: dir, adapter,
      homepageTarget: (message) => acceptedHomepageTarget(runtime, message),
      extraTools: ({ origin, commandsForbidden, homepage }) => createNodeTools({
        search, projects, origin, commandsForbidden,
        homepage: { launch: homepage, browser, nodeLabel: "Studio" },
        command: {
          approvals: () => conductor,
          autonomy: () => ({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: options.mode ?? "guarded", ...(options.prohibited ? { prohibition: "all" as const } : {}) }),
          resources: () => ownedResources([dir]), fallbackCwd: () => dir, newId: () => conductor.newId("tool"),
          language: () => options.language ?? "en",
          run: async ({ command }) => { options.ran?.push(command); return { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false }; },
        },
      }),
    }))!;
  };
  const receipts = (reply: Awaited<ReturnType<NonNullable<Awaited<ReturnType<typeof createModelTurn>>>["answer"]>>) =>
    (reply.segments ?? []).flatMap((segment) => segment.kind === "block" && segment.block.type === "tool-activity" ? [segment.block] : []);

  it.each([
    ["voice", "Mở website Google", "Facebook"],
    ["chat", "Mở website Google", "Google"],
    ["voice", "website Google đi", "Google"],
    ["chat", "website Google đi", "Google"],
  ] as const)("hands exactly one %s request for %s to the browser, at its final destination", async (channel, text, target) => {
    const input = request(text, channel);
    const speech = new VoiceWebsiteRequest(input.text, "Google");
    if (channel === "voice") {
      if (target !== "Google") {
        speech.hold(() => {});
        expect(speech.replace(target, false)).toBe(true);
      }
      input.voiceRevision = speech.current;
    }
    const { address } = homepageLaunch(target)!;
    const adapter = new FakePiAdapter({ script: [
      { callTools: [
        { name: "open_homepage", params: { address: "https://github.com/" } },
        { name: "open_homepage", params: { address, where: "somewhere" } },
        { name: "open_homepage", params: { address } },
        { name: "open_homepage", params: { address } },
      ], reply: "Handed over" }, "Hello",
    ] });
    const { browser, opened } = browserOf();
    const ran: string[] = [];
    const turn = await turnWith(adapter, browser, { ran });
    try {
      const reply = await turn.answer(input);
      expect(adapter.activeToolNames("fake-session-1")).toEqual(["open_homepage"]);
      expect(adapter.allPrompts()[0]).toContain(JSON.stringify({ address }));
      expect(opened).toEqual([address]);
      expect(ran).toEqual([]);
      expect(receipts(reply)).toMatchObject([{ name: "open_homepage", args: { address } }]);
      expect(receipts(reply)[0]!.result).toBe(`Handed ${address} to the browser on “Studio”. Clark cannot see whether the page loaded.`);
      if (channel === "chat") {
        await turn.answer(request("Hello"));
        expect(adapter.activeToolNames("fake-session-1")).toContain("find_project");
        expect(adapter.activeToolNames("fake-session-1")).not.toContain("open_homepage");
      }
    } finally {
      await turn.dispose();
    }
  });

  it("is not offered for a message that asked for no known site, and opens nothing if it is called anyway", async () => {
    const adapter = new FakePiAdapter({ script: ["Nothing to open"] });
    const { browser, opened } = browserOf();
    const turn = await turnWith(adapter, browser);
    try {
      await turn.answer(request("What is on Google's front page today?"));
      expect(adapter.activeToolNames("fake-session-1")).toContain("run_command");
      expect(adapter.activeToolNames("fake-session-1")).not.toContain("open_homepage");
    } finally {
      await turn.dispose();
    }
    const tool = createOpenHomepageTool({
      launch: () => undefined, browser, nodeLabel: "Studio", autonomy: () => DEFAULT_EXECUTION_POLICY_CONFIG, newId: () => "tool-1",
    });
    expect((await tool.execute({ address: "https://www.google.com/" }, "call-1")).text).toContain("Nothing was opened");
    expect(opened).toEqual([]);
  });

  it.each([
    ["a computer with no desktop", "no-browser", {}, "vi", "không có trình duyệt nào"],
    ["a computer with no desktop", "no-browser", {}, "en", "has no browser to hand the page to"],
    ["a person at a browser on another machine", undefined, { elsewhere: true }, "vi", "bạn đang dùng trình duyệt ở máy khác"],
    ["a person at a browser on another machine", undefined, { elsewhere: true }, "en", "you are at a browser on another machine"],
    ["an opener that fails", "failed", {}, "en", "could not hand the address to a browser"],
  ] as const)("says so and gives the link for %s", async (_who, why, place, language, words) => {
    const { browser, opened } = browserOf(why === undefined ? { handed: true } : { handed: false, why });
    const address = "https://www.google.com/";
    const adapter = new FakePiAdapter({ script: [{ callTools: [{ name: "open_homepage", params: { address } }], reply: "Here" }] });
    const turn = await turnWith(adapter, browser, { language, mode: why === "failed" ? "guarded" : "ask" });
    try {
      const reply = await turn.answer({ ...request("Mở Google"), ...place });
      const [receipt] = receipts(reply);
      expect(receipt!.result).toContain(words);
      expect(receipt!.result).toContain(address);
      expect(opened).toEqual(why === "failed" ? [address] : []);
      // Nothing is asked when nothing would open.
      expect(reply.segments?.some((segment) => segment.kind === "host-card")).toBe(false);
    } finally {
      await turn.dispose();
    }
  });

  it("opens nothing on a node whose owner refuses every effect", async () => {
    const { browser, opened } = browserOf();
    const adapter = new FakePiAdapter({ script: [{ callTools: [{ name: "open_homepage", params: { address: "https://www.google.com/" } }], reply: "No" }] });
    const turn = await turnWith(adapter, browser, { prohibited: true });
    try {
      const reply = await turn.answer(request("Mở Google"));
      expect(opened).toEqual([]);
      expect(receipts(reply)[0]!.result).toContain("Your current permissions do not let Clark open pages");
    } finally {
      await turn.dispose();
    }
  });

  it("asks once on a card when the owner is asked about everything, and opens only what the card showed", async () => {
    const { browser, opened } = browserOf();
    services.browser = browser;
    const address = "https://www.google.com/";
    const adapter = new FakePiAdapter({ script: [
      { callTools: [{ name: "open_homepage", params: { address } }, { name: "open_homepage", params: { address } }], reply: "Waiting" },
    ] });
    const turn = await turnWith(adapter, browser, { mode: "ask" });
    try {
      const reply = await turn.answer(request("Mở Google"));
      const cards = (reply.segments ?? []).flatMap((segment) => segment.kind === "host-card" ? [segment.block as Record<string, unknown>] : []);
      expect(cards).toHaveLength(1);
      expect(opened).toEqual([]);
      const { db, nodeId, now, newId } = services.conductor;
      const show = (card: Record<string, unknown>) => appendMessage(db, {
        messageId: newId("msg"), conversationId, role: "assistant", authorNodeId: nodeId, createdAt: now(), delivery: "accepted",
        blocks: [card as never],
      }, nextMessageSequence(db, conversationId));
      show(cards[0]!);
      const decide = (card: Record<string, unknown>) => decideApprovalForNode(services, {
        conversationId, approvalId: String(card["approvalId"]), decision: "granted", digest: String(card["operationDigest"]),
        principal: { principalId: services.runtime.identity.ownerPrincipalId, kind: "user", nodeId }, at: now(),
      });
      expect(await decide(cards[0]!)).toMatchObject({ ok: true, outcome: expect.stringContaining(address) });
      expect(opened).toEqual([address]);
      expect((await decide(cards[0]!)).ok).toBe(false);
      expect(opened).toEqual([address]);

      // A card whose payload names another site than its digest covers opens neither.
      const approval = requestApproval(services.conductor, {
        operationDigest: String(cards[0]!["operationDigest"]), operationDescription: "Open", effectCategory: "local-write", ttlMs: 60_000,
      });
      const forged = { ...cards[0]!, approvalId: approval.approvalId, payload: JSON.stringify({ kind: "open-homepage", address: "https://www.bing.com/" }) };
      show(forged);
      expect(await decide(forged)).toMatchObject({ ok: false, code: "APPROVAL_FORGED" });
      expect(opened).toEqual([address]);
    } finally {
      await turn.dispose();
    }
  });
});
