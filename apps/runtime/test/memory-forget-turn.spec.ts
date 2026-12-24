import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COMPOSER_SURFACE_HEADER, conversationIdSchema } from "@clarkcant/contracts";
import { setPreference } from "@clarkcant/core";
import { createConversation, messagesSince } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { handleRequest } from "../src/gateway.ts";
import { rememberedTurn } from "../src/memory-forget-turn.ts";
import { forgetRequest } from "../src/memory-words.ts";
import { listMemories, rememberMemory } from "../src/memory.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

const here = conversationIdSchema.parse("conv_here");
const elsewhere = conversationIdSchema.parse("conv_elsewhere");
let dir: string;
let services: NodeServices;
/** The text of every turn that went to Clark. */
let asked: string[];

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-forget-turn-")));
  asked = [];
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "Forgetting" });
  services.conductor.respondWithModel = async ({ text }) => {
    asked.push(text);
    return { text: "Clark trả lời.", segments: [{ kind: "text", text: "Clark trả lời." }], provider: "test-provider", model: "test-model", elapsedMs: 1 };
  };
  for (const conversationId of [here, elsewhere]) {
    createConversation(services.runtime.db, { conversationId, homeNodeId: services.conductor.nodeId, title: conversationId, at: services.conductor.now() });
  }
});

afterEach(async () => {
  services.runtime.close();
  await removeTestDirectory(dir);
});

const owner = () => services.runtime.identity.ownerPrincipalId;
const memory = () => ({ db: services.runtime.db, now: services.conductor.now, newId: services.conductor.newId });
const kept = () => listMemories(memory(), owner()).map(({ text }) => text).sort();

function keep(...texts: string[]) {
  for (const text of texts) {
    const written = rememberMemory(memory(), { principalId: owner(), conversationId: elsewhere, kind: "preference", scope: "node", text });
    if ("refused" in written) throw new Error(written.refused);
  }
}

async function say(text: string) {
  return (await answerSpokenSentence(services, { conversationId: here, text, at: services.conductor.now(), heard: { text, revision: 1 } })).reply;
}

async function type(text: string, surface = "composer") {
  const response = await handleRequest({ services }, {
    method: "POST", path: `/conversations/${here}/messages`, query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [COMPOSER_SURFACE_HEADER]: surface }, body: JSON.stringify({ text }),
  });
  expect(response.status).toBeLessThan(300);
  const block = messagesSince(services.runtime.db, here, 0).at(-1)?.blocks[0];
  return block?.type === "text" ? block.content : "";
}

describe("forgetting a note by saying what it is about", () => {
  const tea = "Mình thích uống trà buổi sáng";
  const short = "Mình thích câu trả lời ngắn";

  it.each([
    "Quên chuyện mình thích uống trà đi", "quên giúp mình chuyện uống trà nhé", "Đừng nhớ là mình thích trà nữa", "Xóa ghi nhớ về trà", "xóa chuyện uống trà khỏi bộ nhớ",
    "Clark ơi, quên điều mình thích uống trà buổi sáng đi", "quen chuyen minh thich uong tra di", "bỏ ghi chú về trà buổi sáng giúp mình",
  ])("removes the one it is about at “%s”, and says which", async (words) => {
    keep(tea, short);
    expect(await say(words)).toContain(`Đã quên: “${tea}”`);
    expect(kept()).toEqual([short]);
    expect(asked).toEqual([]);
  });

  it.each([
    "Forget that I like green tea", "please forget about the green tea", "don't remember that I like green tea any more", "delete the note about green tea", "remove green tea from your memory",
  ])("does the same in English at “%s”, typed", async (words) => {
    setPreference(memory(), { principalId: owner(), key: "experience.language", value: "en", scope: "global", source: "user" });
    keep("I like green tea", "I like short answers");
    expect(await type(words)).toContain("“I like green tea”");
    expect(kept()).toEqual(["I like short answers"]);
  });

  it("removes nothing when several could be meant, and names them", async () => {
    keep(tea, "Mình không uống trà sau 5 giờ chiều", short);
    const reply = await say("Quên chuyện uống trà đi");
    expect(reply).toContain("Chưa quên điều gì");
    expect(reply).toContain(tea);
    expect(reply).toContain("sau 5 giờ chiều");
    expect(kept()).toHaveLength(3);
    expect(await say("Quên chuyện không uống trà sau 5 giờ chiều đi")).toContain("Đã quên");
    expect(kept()).toEqual([short, tea].sort());
  });

  it("does not take one loose word for a request to forget", async () => {
    keep("Deadline của atlas là thứ Sáu");
    const reply = await say("quên chuyện deadline đi");
    expect(reply).toContain("Hiện chưa quên điều gì");
    expect(kept()).toHaveLength(1);
    expect(await say("xóa ghi nhớ về deadline")).toContain("Đã quên");
    expect(kept()).toEqual([]);
  });

  it("leaves to Clark what no note is about, and says so when it was asked of the notes themselves", async () => {
    keep(short);
    await say("quên chuyện hôm qua họp trễ đi");
    expect(asked).toEqual(["quên chuyện hôm qua họp trễ đi"]);
    expect(await say("xóa ghi nhớ về trà")).toContain("Mình không có ghi nhớ nào về điều đó");
    expect(kept()).toEqual([short]);
  });

  it("takes away only the note that was named, not the one just kept", async () => {
    const text = "Nhớ giúp mình là dự án này dùng pnpm";
    await type(text);
    const source = messagesSince(services.runtime.db, here, 0).find((message) => message.role === "user")!;
    rememberMemory(memory(), { principalId: owner(), conversationId: here, kind: "preference", scope: "node", text: "Dự án này dùng pnpm", sourceMessageId: source.messageId });
    keep(tea);
    expect(await type("Đừng nhớ là mình thích uống trà nữa")).toContain(`Đã quên: “${tea}”`);
    expect(kept()).toEqual(["Dự án này dùng pnpm"]);
  });

  it("is the person's alone: the same words from a tool or another surface remove nothing", async () => {
    keep(tea);
    await type("Quên chuyện mình thích uống trà đi", "cli-api");
    expect(kept()).toEqual([tea]);
  });

  it.each([
    "tôi quên chuyện mua trà rồi", "đừng quên chuyện uống trà", "don't forget that I like tea", "bạn có quên chuyện mình thích trà không?", "quên chuyện này đi", "forget it", "quên mất rồi",
    "xóa ảnh trà", "quên điều đó đi nhé",
  ])("“%s” asks for no named note to go", (words) => {
    expect(forgetRequest(words)).toBeUndefined();
    keep(tea);
    expect(rememberedTurn(services, here, words)).toEqual({});
  });
});
