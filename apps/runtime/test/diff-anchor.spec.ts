import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  diffAnchorResponseSchema, diffAnchorStateSchema, gitObservationResponseSchema, patchLineId, readPatch, selectedPatchResponseSchema,
  type DiffAnchorResponse, type GitObservationBinding, type MessageBlock, type SelectedPatchRequest,
} from "@clarkcant/contracts";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { createAskUserTool } from "../src/ask-user-question.ts";
import { continueConversationAfterInteraction } from "../src/continue-after-interaction.ts";
import { checkPointedLine, lineTurn } from "../src/diff-anchor/turn.ts";
import { asksAboutLine, isBareStop, mentionsDiffLine, readLineAnswer } from "../src/diff-anchor/words.ts";
import { agentRunBinding } from "../src/git-observation.ts";
import { appendHostReply, interactionDepsFor } from "../src/routes/conversations.ts";
import { agentNode, conversationId, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * "This line" of a diff: the node reads the line from the agent's real copy, refuses one from an older revision, and
 * gives Clark a request about it only after the person said yes to what was understood.
 */
const { it, settled } = trackedTests(60_000);

// A selector that would put any message sent during a reply into that reply.
vi.mock("../src/jev-decider.ts", async (original) => ({
  ...(await original<typeof import("../src/jev-decider.ts")>()),
  decideTurnAction: async () => ({ status: "decided", action: "steer", confidence: 1, model: "scripted" }),
}));

const ANCHOR = `/conversations/${conversationId}/diff-anchor`;
const COMPOSER = { "x-clarkcant-surface": "composer" };

describe("the words about a pointed-at line", () => {
  it("knows a sentence that means this line, a question about it, and a yes or a no", () => {
    for (const said of ["dòng này đổi mặc định thành 50", "xoá dòng đó đi", "sua dong nay", "change this line to 50", "what does the selected line do?"]) {
      expect(mentionsDiffLine(said), said).toBe(true);
    }
    for (const said of ["đổi mặc định thành 50", "cái này là gì", "this deadline moved", "dòng tiền tháng này"]) expect(mentionsDiffLine(said), said).toBe(false);
    for (const said of ["dòng này làm gì?", "what does this line do", "giải thích dòng này", "tại sao dòng này lại vậy"]) expect(asksAboutLine(said), said).toBe(true);
    for (const said of ["dòng này đổi mặc định thành 50", "change this line to 50"]) expect(asksAboutLine(said), said).toBe(false);
    for (const said of [
      "Dòng này làm gì vậy?", "dòng này là gì", "giải thích dòng này giúp mình", "cho mình hỏi, sao lại có dòng này?",
      "dong nay lam gi", "Can you explain this line, please?", "what's that line for", "tell me what the selected line does",
    ]) expect(asksAboutLine(said), said).toBe(true);
    // Each of these reads like a question, or holds a question word, and can ask for a change.
    for (const said of [
      "đổi dòng này để làm cho gọn hơn", "đổi chuỗi ở dòng này thành 'Giải thích'", "do change this line to 50",
      "how about changing this line to 50", "why not rename this line", "when this line runs it must return 50, make it so",
      "change this line to 50?", "sao không đổi dòng này thành 50", "dòng này làm gì? đổi nó thành 50", "can this line return 50?",
      "what does this line do, and simplify it", "is it possible to shorten this line?", "dòng này viết gọn lại được không?",
      "tại sao dòng này không trả về 50", "giải thích rồi xoá dòng này", "why don't you drop this line", "this line?",
    ]) expect(asksAboutLine(said), said).toBe(false);
    for (const said of ["đúng", "Đúng, sửa đi.", "đúng rồi nhé", "yes", "Yes, edit it", "ok"]) expect(readLineAnswer(said), said).toBe("yes");
    for (const said of ["không", "không phải dòng này", "no", "Not this line", "wrong line"]) expect(readLineAnswer(said), said).toBe("no");
    for (const said of ["đúng không?", "đổi thành 60", "yes but use 60 instead"]) expect(readLineAnswer(said), said).toBeUndefined();
    // A word that stops something is never an answer, so it reaches what it would have stopped.
    for (const said of ["stop", "Stop!", "thôi", "cancel", "khoan", "hủy", "huỷ", "dừng lại", "please stop", "stop generating"]) {
      expect(isBareStop(said), said).toBe(true);
      expect(readLineAnswer(said), said).toBeUndefined();
    }
    for (const said of ["đúng", "dung", "không", "stop this line"]) expect(isBareStop(said), said).toBe(false);
  });
});

describe("pointing at a line of an agent's diff", () => {
  let node: AgentNode;
  /** What reached the model: the guidance and the data of each turn. */
  let turns: { text: string; note: string; data: string }[];

  beforeEach(() => {
    node = agentNode();
    turns = [];
    node.services.conductor.respondWithModel = async (input) => {
      turns.push({ text: input.text, note: input.note ?? "", data: input.dataAtStart?.() ?? "" });
      return { text: "Đã rõ.", segments: [], provider: "scripted", model: "scripted", elapsedMs: 1 };
    };
  });
  afterEach(async () => {
    vi.useRealTimers();
    await settled();
    await node.close();
  });

  /** A finished run and the revision of its diff, as the page reads it. */
  const worked = async (rewrite?: string): Promise<{ taskId: string; revision: SelectedPatchRequest; lineId: (text: string) => string }> => {
    const taskId = await node.started("Have claude work on Atlas", {
      action: "start", agent: "claude", project: "Atlas", instructions: "[[write account.ts|export function getUserId() { return 2; }]] [[write notes.md|Ghi chú]]",
    });
    expect((await node.settled(taskId)).state).toBe("succeeded");
    // What an agent cannot be told in words is written into its copy afterwards.
    if (rewrite !== undefined) writeFileSync(join(node.worktree(taskId) ?? "", "account.ts"), `${rewrite}\n`);
    const binding = agentRunBinding(node.services, taskId) as GitObservationBinding;
    const checked = gitObservationResponseSchema.parse((await node.request("POST", `/tasks/${taskId}/diff-status`, binding)).body);
    if (checked.status === "unavailable") throw new Error("The diff cannot be read.");
    const revision = { version: 1 as const, binding, headSha: checked.headSha, digest: checked.digest };
    const read = selectedPatchResponseSchema.parse((await node.request("POST", `/tasks/${taskId}/selected-patch`, revision)).body);
    if (read.status !== "available") throw new Error(`The patch is ${read.status}.`);
    const files = readPatch(read.patch);
    const lineId = (text: string): string => {
      for (const file of files) {
        const line = file.hunks.flatMap((hunk) => hunk.lines).find((one) => one.text.includes(text));
        if (line) return patchLineId(revision.digest, file.path, line);
      }
      throw new Error(`No line with ${text}`);
    };
    return { taskId, revision, lineId };
  };

  const point = async (taskId: string, revision: SelectedPatchRequest, lineId?: string): Promise<DiffAnchorResponse> => {
    const answer = await node.request("POST", ANCHOR, { ...revision, taskId, ...(lineId === undefined ? {} : { lineId }) }, COMPOSER);
    expect(answer.status).toBe(200);
    return diffAnchorResponseSchema.parse(answer.body);
  };
  const state = async () => diffAnchorStateSchema.parse((await node.request("GET", ANCHOR, undefined, COMPOSER)).body);
  const type = async (text: string): Promise<void> => {
    expect((await node.request("POST", `/conversations/${conversationId}/messages`, { text }, COMPOSER)).status).toBeLessThan(300);
  };

  it("anchors only a line it reads in that revision, with its own words for it", async () => {
    const { taskId, revision, lineId } = await worked();
    expect(await point(taskId, revision)).toEqual({ status: "watching" });
    expect(await point(taskId, revision, lineId("return 2"))).toEqual({
      status: "anchored",
      line: { lineId: lineId("return 2"), path: "account.ts", side: "new", number: 1, kind: "add", text: "export function getUserId() { return 2; }" },
    });
    expect((await point(taskId, revision, lineId("return 1"))).status).toBe("anchored");
    expect((await state()).line).toMatchObject({ side: "old", number: 1, kind: "remove" });

    // A line the client made up finds nothing, and drops the one held before.
    expect(await point(taskId, revision, `${revision.digest.slice(7, 23)}:new:99:account.ts`)).toEqual({ status: "no-line" });
    expect(await state()).toEqual({});
    // The text of a line is never taken from a client.
    const extra = await node.request("POST", ANCHOR, { ...revision, taskId, text: "return 3" }, COMPOSER);
    expect(extra.status).toBe(400);
    // Another program on the node's machine surfaces cannot say what the person points at.
    expect((await node.request("POST", ANCHOR, { ...revision, taskId }, { "x-clarkcant-surface": "mcp" })).status).toBe(403);
  });

  it("refuses a line of an older revision, when it is pointed at and when it is spoken of", async () => {
    const { taskId, revision, lineId } = await worked();
    const id = lineId("return 2");
    expect((await point(taskId, revision, id)).status).toBe("anchored");
    writeFileSync(join(node.worktree(taskId) ?? "", "account.ts"), "export function getUserId() { return 3; }\n");

    await type("dòng này đổi thành 50");
    expect(node.said()).toContain("thuộc bản cũ");
    expect(turns).toEqual([]);
    expect((await state()).heard).toMatchObject({ state: "stale", lineId: id });
    // A yes afterwards has nothing to confirm.
    await type("đúng");
    expect(turns.map(({ note }) => note).join()).not.toContain("diffLine");

    expect(await point(taskId, revision, id)).toEqual({ status: "changed" });
    expect(await state()).toEqual({});
  });

  it("says what it understood first, and hands Clark the line and the request only after a yes", async () => {
    const { taskId, revision, lineId } = await worked();
    await point(taskId, revision, lineId("return 2"));

    await type("đổi dòng này để trả về 50");
    expect(turns).toEqual([]);
    expect(node.said()).toContain("Tui hiểu là: dòng 1 của account.ts, đang là “export function getUserId() { return 2; }”.");
    expect((await state()).heard).toEqual({ sentence: "đổi dòng này để trả về 50", lineId: lineId("return 2"), state: "asking" });

    await type("đúng, sửa đi");
    expect(turns).toHaveLength(1);
    expect(turns[0]?.note).toContain("diffLine");
    expect(JSON.parse(turns[0]?.data ?? "{}")).toMatchObject({
      request: "đổi dòng này để trả về 50",
      diffLine: { file: "account.ts", side: "new", line: 1, text: "export function getUserId() { return 2; }", run: taskId, revision: { digest: revision.digest } },
    });
    expect((await state()).heard?.state).toBe("sent");
  });

  it("reads back a request that holds a question word, and sends nothing before a yes", async () => {
    const { taskId, revision, lineId } = await worked();
    await point(taskId, revision, lineId("return 2"));

    for (const said of ["đổi dòng này để làm cho gọn hơn", "do change this line to 50", "why not rename this line", "change this line to 50?"]) {
      await type(said);
      expect(turns, said).toEqual([]);
      expect((await state()).heard, said).toMatchObject({ sentence: said, state: "asking" });
    }
  });

  /** A request about the line that waits for a yes. */
  const asking = async (): Promise<void> => {
    const { taskId, revision, lineId } = await worked();
    await point(taskId, revision, lineId("return 2"));
    await type("dòng này đổi thành 50");
    expect((await state()).heard?.state).toBe("asking");
  };
  /** A reply being written here, and what a new message does to it. */
  const replying = (interrupt: () => boolean, steer: () => Promise<boolean>) =>
    ({ running: () => [conversationId], interrupt, steer, runInBackground: async () => "" });
  const reachedWithLine = (): number => turns.filter(({ note }) => note.includes("diffLine")).length;

  it("answers a late yes itself, and stops saying it is asking", async () => {
    await asking();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 3 * 60_000);
    expect((await state()).heard?.state).toBe("expired");
    await type("đúng, sửa đi");
    expect(turns).toEqual([]);
    expect(node.said()).toContain("đã hết hạn");
    expect((await state()).heard).toBeUndefined();
  });

  it("lets a stop through while a question waits", async () => {
    await asking();
    const interrupt = vi.fn(() => true);
    node.services.turnControl = replying(interrupt, async () => false);
    await type("stop");
    expect(interrupt).toHaveBeenCalledWith(conversationId);
    expect(node.said()).not.toContain("tui không sửa gì");
    expect((await state()).heard?.state).toBe("declined");
    delete node.services.turnControl;
    await type("đúng");
    expect(reachedWithLine()).toBe(0);
  });

  for (const [stop, path] of [
    ["the emergency stop", "/stop"],
    ["a stop of this conversation's reply", `/conversations/${conversationId}/stop`],
  ] as const) {
    it(`ends the wait for a yes on ${stop}`, async () => {
      await asking();
      expect((await node.request("POST", path, {}, COMPOSER)).status).toBe(200);
      expect((await state()).heard).toBeUndefined();
      await type("đúng");
      expect(reachedWithLine()).toBe(0);
    });
  }

  it("answers a yes itself once the sheet's No or closing the sheet has ended the question", async () => {
    const { taskId, revision, lineId } = await worked();
    for (const end of [() => point(taskId, revision, undefined), () => node.request("DELETE", ANCHOR, undefined, COMPOSER)]) {
      await point(taskId, revision, lineId("return 2"));
      await type("dòng này đổi thành 50");
      await end();
      await type("đúng");
      expect(turns).toEqual([]);
      expect(node.said()).toContain("không còn chờ trả lời");
    }
  });

  it("takes no yes after a program's message, which may have been answered with another question", async () => {
    await asking();
    const sent = await node.request("POST", `/conversations/${conversationId}/messages`, { text: "Bản dựng đã xong." }, {});
    expect(sent.status).toBeLessThan(300);
    expect((await state()).heard).toBeUndefined();
    await type("đúng");
    expect(reachedWithLine()).toBe(0);
  });

  it("takes no yes once anything else has been written, and no longer says it is asking", async () => {
    await asking();
    // A channel turn, a widget's button and the host's own turns all end the same way: something after the read-back.
    appendHostReply(node.services, { conversationId, text: "Xoá luôn thư mục build nhé?", at: node.services.conductor.now() });
    expect((await state()).heard).toBeUndefined();
    await type("đúng");
    expect(reachedWithLine()).toBe(0);
  });

  it("confirms with nothing but a yes, also when the words changed after they were checked", async () => {
    await asking();
    const check = await checkPointedLine(node.services, conversationId, "đúng", false);
    if (check === undefined) throw new Error("the yes was not taken as an answer");
    const meant = lineTurn(node.services, { conversationId, text: "đổi thành 60", check });
    expect(meant?.kind).toBe("say");
    expect((await state()).heard?.state).toBe("declined");
  });

  /** One text file, uploaded to this conversation. */
  const uploaded = async (): Promise<string> => {
    const file = await node.request("POST", "/attachments", { filename: "a.txt", conversationId, mime: "text/plain", contentBase64: Buffer.from("ghi chú").toString("base64") });
    return (file.body as { attachmentRef: { attachmentId: string } }).attachmentRef.attachmentId;
  };
  const typeWithFile = async (text: string, attachmentId: string): Promise<void> => {
    const sent = await node.request("POST", `/conversations/${conversationId}/messages`, { text, attachmentIds: [attachmentId] }, COMPOSER);
    expect(sent.status).toBeLessThan(300);
  };

  it("takes no change to a line that comes with files, while a question with files is still Clark's", async () => {
    const { taskId, revision, lineId } = await worked();
    await point(taskId, revision, lineId("return 2"));
    const attachmentId = await uploaded();
    await typeWithFile("đổi dòng này theo tệp", attachmentId);
    expect(turns).toEqual([]);
    expect(node.said()).toContain("không gửi kèm tệp được");
    expect((await state()).heard).toBeUndefined();

    await typeWithFile("dòng này làm gì?", attachmentId);
    expect(turns).toHaveLength(1);
  });

  it("takes no change to a line as a background request, with files or without", async () => {
    const { taskId, revision, lineId } = await worked();
    await point(taskId, revision, lineId("return 2"));
    await type("/background đổi dòng này thành 50");
    expect(node.said()).toContain("không chạy nền được");
    await typeWithFile("/background đổi dòng này theo tệp", await uploaded());
    expect(turns).toEqual([]);
  });

  it("takes no yes that brings a file", async () => {
    await asking();
    await typeWithFile("đúng", await uploaded());
    expect(reachedWithLine()).toBe(0);
    await type("đúng");
    expect(reachedWithLine()).toBe(0);
  });

  it("closes the question on a slash command or a message with files", async () => {
    await asking();
    await type("/agents");
    expect((await state()).heard).toBeUndefined();
    await type("ok");
    expect(reachedWithLine()).toBe(0);

    await type("dòng này đổi thành 50");
    await typeWithFile("xem tệp này", await uploaded());
    expect((await state()).heard).toBeUndefined();
    await type("ok");
    expect(reachedWithLine()).toBe(0);
  });

  it("hands Clark one yes when it is said twice at once", async () => {
    await asking();
    await Promise.all([type("đúng"), type("đúng")]);
    expect(turns).toHaveLength(1);
    expect(reachedWithLine()).toBe(1);
  });

  it("ends the wait on an approval answer, also one that writes nothing", async () => {
    await asking();
    await node.request("POST", `/conversations/${conversationId}/approvals/apr_none/decide`, { decision: "denied", digest: "sha256:0" }, COMPOSER);
    expect((await state()).heard).toBeUndefined();
    await type("đúng");
    expect(turns).toEqual([]);
  });

  it("closes the question when another card is answered, so the yes that follows is not taken for it", async () => {
    await asking();
    const asked = await createAskUserTool(interactionDepsFor(node.services, conversationId)).execute({
      question: "Chọn môi trường triển khai.",
      kind: "single-choice",
      options: [{ id: "staging", label: "Staging" }, { id: "production", label: "Production" }],
    });
    const card = asked.hostCard as unknown as MessageBlock & { questionId: string };
    appendHostReply(node.services, { conversationId, blocks: [card], at: node.services.conductor.now() });
    const answered = await node.request("POST", `/conversations/${conversationId}/questions/${card.questionId}/answer`, { optionIds: ["staging"] }, COMPOSER);
    expect(answered.status).toBe(200);
    expect((await state()).heard).toBeUndefined();
    await type("đúng");
    expect(reachedWithLine()).toBe(0);
  });

  it("closes the question when Clark carries on by itself after a card, since it may ask something else", async () => {
    await asking();
    const { identity } = node.services.runtime;
    await continueConversationAfterInteraction(node.services, {
      conversationId,
      principal: { principalId: identity.ownerPrincipalId, kind: "user", nodeId: identity.nodeId },
      at: node.services.conductor.now(),
      offer: { approvalId: "apr_other" },
      text: "Thao tác đã được duyệt và đã thực hiện.",
      note: "Hãy tiếp tục công việc đang làm dở.",
    });
    expect(turns).toHaveLength(1);
    await type("đúng");
    expect(reachedWithLine()).toBe(0);
  });

  it("gives a yes said while a reply is running a turn of its own, with the line", async () => {
    await asking();
    const interrupt = vi.fn(() => true);
    const steer = vi.fn(async () => true);
    node.services.turnControl = replying(interrupt, steer);
    await type("đúng");
    expect(steer).not.toHaveBeenCalled();
    expect(interrupt).toHaveBeenCalledWith(conversationId);
    expect(reachedWithLine()).toBe(1);
  });

  it("keeps the line while the sheet asks about it, and lets a close or a later press win over a slower read", async () => {
    const { taskId, revision, lineId } = await worked();
    await point(taskId, revision, lineId("return 2"));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 8 * 60_000);
    expect((await state()).line).toBeDefined();
    vi.setSystemTime(Date.now() + 8 * 60_000);
    expect((await state()).line).toBeDefined();
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expect(await state()).toEqual({});
    vi.useRealTimers();

    const slow = point(taskId, revision, lineId("return 2"));
    await node.request("DELETE", ANCHOR, undefined, COMPOSER);
    expect(await slow).toEqual({ status: "watching" });
    expect(await state()).toEqual({});

    const [first, second] = [point(taskId, revision, lineId("return 2")), point(taskId, revision, lineId("return 1"))];
    await Promise.all([first, second]);
    expect((await state()).line?.side).toBe("old");
  });

  it("keeps a secret on the line out of what it says back", async () => {
    const secret = `ghp_${"a1".repeat(18)}`;
    const { taskId, revision, lineId } = await worked(`export const TOKEN = "${secret}";`);
    await point(taskId, revision, lineId("TOKEN"));
    await type("dòng này đổi thành 50");
    expect(node.said()).toContain("[redacted]");
    expect(node.said()).not.toContain(secret);
  });

  it("changes nothing on a no, asks about a line without a yes, and asks for one when none is pointed at", async () => {
    const { taskId, revision, lineId } = await worked();
    await point(taskId, revision);
    await type("dòng này đổi thành 50");
    expect(node.said()).toContain("Bạn chưa chỉ dòng nào");

    await point(taskId, revision, lineId("return 2"));
    await type("dòng này đổi thành 50");
    await type("không phải dòng này");
    expect(node.said()).toContain("tui không sửa gì");
    expect(turns).toEqual([]);
    expect((await state()).heard?.state).toBe("declined");

    await type("dòng này làm gì?");
    expect(turns).toHaveLength(1);
    expect(turns[0]?.note).toContain("asking about that line");
    expect(JSON.parse(turns[0]?.data ?? "{}")).toMatchObject({ diffLine: { file: "account.ts", line: 1 } });
    expect(JSON.parse(turns[0]?.data ?? "{}")).not.toHaveProperty("request");

    // Once the diff is closed, "this line" means nothing about it.
    await node.request("DELETE", ANCHOR, undefined, COMPOSER);
    await type("dòng này đổi thành 50");
    expect(turns).toHaveLength(2);
    expect(turns[1]?.note).not.toContain("diffLine");
  });
});
