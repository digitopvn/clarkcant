import { chownSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  CODING_AGENT_POSTURE_PREFERENCE, instantSchema, workspaceClientIdSchema, type AttachmentRef, type MessageBlock, type ResourceReference,
} from "@clarkcant/contracts";
import { setPreference } from "@clarkcant/core";
import { confinement, setConfinementForTests } from "@clarkcant/execution-supervisor";
import { inspectionGit } from "@clarkcant/project-work";
import { allRows, messagesSince } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { answerSpokenQuestion, answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { recoverNodeTasks } from "../src/bootstrap/work-bootstrap.ts";
import { createCodingAgentTool } from "../src/coding-agents/tool.ts";
import { pendingForConversation } from "../src/interactions.ts";
import { projectOwnerText } from "../src/project-owner-text.ts";
import { resourceReferencesOf } from "../src/resource-references.ts";
import { interactionDepsFor } from "../src/routes/conversations.ts";
import { agentNode, conversationId, git, until, type AgentNode } from "./fixtures/coding-agents/node.ts";
import { png } from "./fixtures/selected-images.ts";

/**
 * What the person said and pointed at, all the way to the agent they named: the branch, the exact name in the code and
 * the files that came with the message. Speech is a transcript here and the agents' programs are stand-ins; the node,
 * the repository, the worktrees and the message, question and answer routes are real.
 */
const { it, settled } = trackedTests(60_000);
let node: AgentNode;
let heads: Record<"main" | "dev", string>;

function commit(files: Record<string, string>, message: string): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(node.project, path)), { recursive: true });
    writeFileSync(join(node.project, path), content);
    git(node.project, "add", path);
  }
  git(node.project, "commit", "-m", message);
  return git(node.project, "rev-parse", "HEAD");
}

beforeEach(() => {
  node = agentNode();
  const main = git(node.project, "rev-parse", "HEAD");
  git(node.project, "checkout", "-q", "-b", "dev");
  const dev = commit({
    "src/user.ts": "export const getUserId = () => 1;\n", "src/legacy/session.ts": "export const getUserID = () => 2;\nexport const signOut = () => 3;\n",
  }, "two spellings");
  git(node.project, "checkout", "-q", "main");
  heads = { main, dev };
});
afterEach(async () => {
  await settled();
  setConfinementForTests(undefined);
  await node.close();
});

const tasks = () => allRows<{ task_id: string }>(node.db, "SELECT task_id FROM tasks").map(({ task_id }) => task_id);
const onStart = (instructions: string, more: Record<string, unknown> = {}) => ({ action: "start", agent: "Claude Code", project: "Atlas", instructions, ...more });
const headOf = (taskId: string) => git(node.worktree(taskId) ?? "", "rev-parse", "HEAD");
const pending = () => pendingForConversation(interactionDepsFor(node.services, conversationId));
const onlyTask = async (): Promise<string> => {
  const all = tasks();
  expect(all).toHaveLength(1);
  await node.settled(all[0] ?? "");
  return all[0] ?? "";
};

/** Stands in for the model's turn: the one call it makes for whatever message is being answered, however that arrived. */
function modelCalls(params: Record<string, unknown>, pointedAt: readonly ResourceReference[] = []): string[] {
  const answers: string[] = [];
  node.services.conductor.composeFromIntent = async ({ userMessageId, origin }) => {
    const { text, hostBlocks } = await createCodingAgentTool({
      services: () => node.services, conversationId, principalId: node.services.runtime.identity.ownerPrincipalId,
      origin: () => origin, userMessageId: () => userMessageId, signal: () => new AbortController().signal, pointedAt: () => pointedAt,
    }).execute(params, {} as never);
    answers.push(text);
    return { text: "—", block: (hostBlocks?.[0] ?? { type: "text", format: "plain", content: "—", streaming: false }) as MessageBlock };
  };
  return answers;
}

/** One sentence through the route the composer uses, or the one a finished transcript takes. */
async function tell(how: "typed" | "spoken", text: string, files: readonly AttachmentRef[] = []): Promise<void> {
  if (how === "spoken") {
    await answerSpokenSentence(node.services, {
      conversationId, text, at: node.services.conductor.now(), ...(files.length === 0 ? {} : { attachmentRefs: [...files] }),
      // What the recognizer's own vocabulary makes of it: the older question about spelling, which must not come first.
      symbolCollisions: [{ text: "get user ID", candidates: ["getUserId", "getUserID"] }],
    });
    return;
  }
  const sent = await node.request("POST", `/conversations/${conversationId}/messages`, { text, attachmentIds: files.map(({ attachmentId }) => attachmentId) },
    { "x-clarkcant-surface": "composer" });
  expect([200, 202]).toContain(sent.status);
}
async function answer(how: "typed" | "spoken", questionId: string, optionId: string): Promise<{ ok: boolean; said: string }> {
  if (how === "spoken") {
    const result = await answerSpokenQuestion(node.services, { conversationId, questionId, optionIds: [optionId], commandLimit: { forbidden: false } });
    return { ok: result.ok, said: result.message };
  }
  const { status, body } = await node.request("POST", `/conversations/${conversationId}/questions/${questionId}/answer`, { optionIds: [optionId] },
    { "x-clarkcant-surface": "composer" });
  return { ok: status === 200, said: JSON.stringify(body) };
}

/** As a folder mounted into a container often is. Only root can give one to another user. */
describe.skipIf(process.geteuid?.() !== 0)("a project that belongs to another user of the machine", () => {
  const SOMEONE = 54_321;
  const shown = () => messagesSince(node.db, conversationId, 0).at(-1)?.blocks.at(-1);

  for (const language of ["vi", "en"] as const) it(`is explained with the command that puts it right (${language}), and starts once that was done`, async () => {
    setPreference(node.services.conductor, {
      principalId: node.services.runtime.identity.ownerPrincipalId, key: "experience.language", scope: "global", value: language, source: "user",
    });
    chownSync(node.project, SOMEONE, SOMEONE);
    const answers = modelCalls(onStart("[[write a.txt|one]]"));
    await tell("typed", "Have Claude work on Atlas");
    expect(answers.at(-1)).toContain("belongs to another user of this machine");
    const said = projectOwnerText({ path: node.project, owner: SOMEONE, user: 0 }, language);
    expect(said).toContain(`chown -R 0 '${node.project}'`);
    expect(shown()).toMatchObject({ type: "text", content: said });
    expect(tasks()).toEqual([]);
    // Nothing was made an exception of on the way: Git still refuses it.
    await expect(inspectionGit(["rev-parse", "HEAD"], node.project)).rejects.toThrow("dubious ownership");

    chownSync(node.project, 0, 0);
    await tell("typed", "Have Claude work on Atlas");
    expect(answers.at(-1)).toContain(`at commit ${heads.main.slice(0, 12)}`);
    await onlyTask();
  });

  it("is explained the same way when it changed hands while the start waited for a yes", async () => {
    node.policy([{ effectCategory: "local-write", decision: "ask" }]);
    const taskId = await node.started("Have Claude work on Atlas", onStart("[[write a.txt|one]]"));
    await until("the start waits for a yes", () => node.task(taskId)?.state === "waiting_approval");
    chownSync(node.project, SOMEONE, SOMEONE);
    const [item] = await node.waiting();
    await node.decide(item as Parameters<AgentNode["decide"]>[0], "granted");
    expect((await node.settled(taskId)).state).toBe("failed");
    expect(node.said()).toContain(projectOwnerText({ path: node.project, owner: SOMEONE, user: 0 }, "vi"));
    expect(node.fake.notes("claude", "launches")).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("the branch a person named", () => {
  for (const surface of ["composer", "voice"] as const) it(`is where the agent starts when it was ${surface === "voice" ? "spoken" : "typed"}, whatever is checked out`, async () => {
    const answered = await node.call(node.say("Nhờ Claude sửa signOut trong Atlas trên main, à không, nhánh dev", { surface, origin: "person" }),
      onStart("[[write a.txt|one]]", { branch: "dev" }));
    expect(answered).toContain(`from branch dev at commit ${heads.dev.slice(0, 12)}`);
    const taskId = await onlyTask();
    expect(headOf(taskId)).toBe(heads.dev);
    expect(node.task(taskId)?.origin).toMatchObject({ codingAgent: { head: heads.dev, pinnedBranch: { branch: "dev", sourceBranch: "main" } } });
    expect(git(node.project, "branch", "--show-current")).toBe("main");
  });

  it("is used when the call leaves it out, and the one checked out when nobody named any", async () => {
    await node.settled(await node.started("Have Claude work on Atlas on the dev branch", onStart("[[write a.txt|one]]")));
    await node.settled(await node.started("Have Claude work on Atlas", onStart("[[write b.txt|one]]")));
    expect(tasks().map(headOf).sort()).toEqual([heads.dev, heads.main].sort());
  });

  it("goes to the agent they said last when they took the first one back", async () => {
    const said = "Giao Claude, à không, Codex sửa signOut trong Atlas trên nhánh dev";
    expect(await node.ask(said, onStart("[[write a.txt|one]]", { agent: "Claude" }))).toContain("does not name one agent");
    expect(await node.ask("Giao Claude sửa signOut trong Atlas trên nhánh dev, à không, giao Codex", onStart("[[write a.txt|one]]"))).toContain("does not name one agent");
    expect(tasks()).toEqual([]);
  });

  it("is the one whose work it was when they only say to go on", async () => {
    await node.settled(await node.started("Have Claude work on Atlas", onStart("[[write a.txt|one]]")));
    const onward = { action: "continue", agent: "codex", from: "files", instructions: "[[write b.txt|two]]" };
    expect(await node.ask("Cho nó làm tiếp đi", onward)).toContain("does not name Codex");
    expect(tasks()).toHaveLength(1);
    await node.settled(await node.started("Để Codex làm tiếp đi", onward));
  });

  for (const [what, said, branch, why] of [
    ["the call makes up", "Have Claude work on Atlas", "dev", "does not ask for branch dev"],
    ["the person took back", "Nhờ Claude sửa Atlas trên main, à không, nhánh dev", "main", "said branch dev, not main"],
    ["the project does not have", "Have Claude work on Atlas on branch release", "release", "no branch called “release”"],
    ["the person only ruled out", "Have Claude work on Atlas, not on dev", "dev", "does not ask for branch dev"],
    ["is one of two they named", "Have Claude work on Atlas on main and then on dev", "dev", "more than one branch"],
    ["is the one checked out, which they ruled out", "Nhờ Claude sửa signOut trong Atlas, không làm trên main", "", "not to work on main"],
    ["was named before “ý tôi là”", "Nhờ Claude sửa signOut trong Atlas trên main, ý tôi là dev", "main", "said branch dev, not main"],
  ] as const) it(`is refused, with nothing started, when it is one ${what}`, async () => {
    expect(await node.ask(said, onStart("[[write a.txt|one]]", { branch }))).toContain(why);
    expect(tasks()).toEqual([]);
    expect(pending()).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("the project a person named", () => {
  it("is not one they took back or ruled out, whatever the call says, until they name it again", async () => {
    node.say("Mở Atlas đi");
    for (const said of ["Nhờ Claude sửa ở Atlas, à không, Borealis", "Have Claude fix it in Atlas, no wait, Borealis", "Nhờ Claude sửa, không phải Atlas mà là Borealis"]) {
      expect(await node.ask(said, onStart("[[write a.txt|one]]"))).toContain("said of the project “Atlas” is not to use it");
    }
    expect(tasks()).toEqual([]);
    expect(await node.ask("Thôi, nhờ Claude cứ sửa Atlas", onStart("[[write a.txt|one]]"))).toContain("Handed to Claude Code");
    await onlyTask();
  });
});

describe.skipIf(process.platform === "win32")("a code name with more than one spelling", () => {
  const SAID = "Giao Claude sửa get user ID trong Atlas trên main, à không, nhánh dev";
  const params = onStart("Sửa get user ID [[write done.txt|yes]]", { branch: "dev", symbol: "get user ID" });

  for (const how of ["typed", "spoken"] as const) it(`is the only thing asked when the request was ${how}, and the answer starts one run on that branch`, async () => {
    const answers = modelCalls(params);
    await tell(how, SAID);
    const [card] = await until("the person is asked", () => pending().length > 0 && pending());
    expect(answers.join()).toContain("Nothing has started");
    expect(tasks()).toEqual([]);
    expect(pending()).toHaveLength(1);
    expect(card?.prompt).toContain("dev");
    expect(card?.options.map(({ label, description }) => [label.slice(3), description])).toEqual([
      ["getUserId", "account.ts, src/user.ts"], ["getUserID", "src/legacy/session.ts"],
    ]);

    const wanted = card?.options.find(({ label }) => label.endsWith("getUserID"))?.id ?? "";
    const [first, second] = await Promise.all([answer(how, card?.questionId ?? "", wanted), answer(how, card?.questionId ?? "", wanted)]);
    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    // Work did start, and neither answer nor the conversation may say that it did not.
    expect((first.ok ? second : first).said).toMatch(/đã bắt đầu công việc rồi|already started the work/u);
    expect(node.said()).not.toMatch(/Tui không còn giữ|no longer hold/u);
    const taskId = await onlyTask();
    expect((await answer(how, card?.questionId ?? "", wanted)).ok).toBe(false);
    expect(tasks()).toEqual([taskId]);
    expect(node.fake.notes("claude", "launches")).toHaveLength(1);
    expect(headOf(taskId)).toBe(heads.dev);
    expect(node.fake.notes("claude", "heard")[0]?.words).toMatch(/getUserID.*src\/legacy\/session\.ts/u);
    expect(node.said()).toContain("getUserID (src/legacy/session.ts)");
    // Nobody here chose how far an agent may reach, so the first answer that starts one says it, in writing and aloud.
    expect(node.said().match(/Đó là mặc định, vì bạn chưa chọn mức nào khác/gu)).toHaveLength(1);
    expect((first.ok ? first : second).said).toContain("toàn quyền trên máy này");
    // A voice reads neither a file nor a commit.
    if (how === "spoken") expect(first.said + second.said).not.toMatch(/session\.ts|[0-9a-f]{12}/u);
  });

  it("is not asked about when it was typed letter for letter, or has one spelling there", async () => {
    await node.settled(await node.started("Have Claude fix getUserId in Atlas on dev", onStart("[[write a.txt|one]]", { symbol: "getUserId" })));
    await node.settled(await node.started("Have Claude fix sign out in Atlas on dev", onStart("[[write b.txt|one]]", { symbol: "sign out" })));
    expect(pending()).toEqual([]);
    const [first, second] = node.fake.notes("claude", "heard").map(({ words }) => String(words));
    expect(first).toMatch(/getUserId.*src\/user\.ts/u);
    expect(second).toMatch(/signOut.*src\/legacy\/session\.ts/u);
  });

  it("starts once however the call for it is made again while the person is asked, or after they answered", async () => {
    const answers: string[] = [];
    node.services.conductor.composeFromIntent = async ({ userMessageId, origin }) => {
      const call = createCodingAgentTool({
        services: () => node.services, conversationId, principalId: node.services.runtime.identity.ownerPrincipalId,
        origin: () => origin, userMessageId: () => userMessageId, signal: () => new AbortController().signal,
      });
      const asked = await call.execute(params, {} as never);
      for (const again of [params, onStart("Sửa nó [[write b.txt|yes]]", { branch: "dev" })]) answers.push((await call.execute(again, {} as never)).text);
      return { text: "—", block: asked.hostBlocks?.[0] as MessageBlock };
    };
    await tell("spoken", SAID);
    const [card] = await until("the person is asked", () => pending().length > 0 && pending());
    expect(answers).toEqual([expect.stringContaining("Nothing has started"), expect.stringContaining("Nothing has started")]);
    expect((await answer("spoken", card?.questionId ?? "", card?.options[0]?.id ?? "")).ok).toBe(true);
    const taskId = await onlyTask();
    const messageId = allRows<{ message_id: string }>(node.db, "SELECT message_id FROM messages WHERE role = 'user'")[0]?.message_id ?? "";
    expect(await node.call(messageId, params)).toContain(`started ${taskId}`);
    expect(tasks()).toEqual([taskId]);
  });

  it("is asked about on one card when one answer of the model makes the call twice at the same time", async () => {
    const cards: MessageBlock[] = [];
    node.services.conductor.composeFromIntent = async ({ userMessageId, origin }) => {
      const call = createCodingAgentTool({
        services: () => node.services, conversationId, principalId: node.services.runtime.identity.ownerPrincipalId,
        origin: () => origin, userMessageId: () => userMessageId, signal: () => new AbortController().signal,
      });
      const both = await Promise.all([params, { ...params, instructions: "Sửa giúp get user ID" }].map((one) => call.execute(one, {} as never)));
      cards.push(...both.flatMap(({ hostBlocks }) => (hostBlocks ?? []) as unknown as MessageBlock[]));
      return { text: "—", block: cards[0]! };
    };
    await tell("spoken", SAID);
    const [card] = await until("the person is asked", () => pending().length > 0 && pending());
    expect(cards).toHaveLength(1);
    expect((await answer("spoken", card?.questionId ?? "", card?.options[0]?.id ?? "")).ok).toBe(true);
    await onlyTask();
  });

  it("does not swallow other work asked for in the same message while it is asked about", async () => {
    const answers: string[] = [];
    node.services.conductor.composeFromIntent = async ({ userMessageId, origin }) => {
      const call = createCodingAgentTool({
        services: () => node.services, conversationId, principalId: node.services.runtime.identity.ownerPrincipalId,
        origin: () => origin, userMessageId: () => userMessageId, signal: () => new AbortController().signal,
      });
      const asked = await call.execute(params, {} as never);
      answers.push((await call.execute(onStart("Viết README cho Atlas"), {} as never)).text);
      return { text: "—", block: asked.hostBlocks?.[0] as MessageBlock };
    };
    await tell("typed", "Hai việc cho Claude trong Atlas trên nhánh dev: sửa get user ID, và viết README");
    await until("the person is asked", () => pending().length > 0 && pending());
    // Only what the question is about starts with its answer, and the model is told so rather than left to think both wait.
    expect(answers[0]).toContain("Sửa get user ID");
    expect(answers[0]).toMatch(/not started/u);
    expect(tasks()).toEqual([]);
  });

  it("has to be one the person said, and not one they took back", async () => {
    const messageId = node.say("Giao Claude sửa get user ID, à không, sign out trong Atlas trên nhánh dev", { surface: "voice", origin: "person" });
    expect(await node.call(messageId, onStart("[[write a.txt|one]]", { symbol: "get user ID" }))).toContain("took “get user ID” back");
    expect(await node.call(messageId, onStart("[[write a.txt|one]]", { symbol: "delete account" }))).toContain("did not say the name “delete account”");
    expect(tasks()).toEqual([]);
    await node.call(messageId, onStart("[[write a.txt|one]]", { symbol: "sign out" }));
    expect(node.task(await onlyTask())?.goal).toContain("signOut");
  });

  for (const [what, more] of [
    ["writes one spelling into its own words", onStart("Fix getUserId [[write a.txt|one]]")], ["says nothing about a name", onStart("[[write a.txt|one]]")],
  ] as const) it(`is asked about when the call ${what}`, async () => {
    modelCalls(more);
    await tell("spoken", SAID);
    const [card] = await until("the person is asked", () => pending().length > 0 && pending());
    expect(card?.options).toHaveLength(2);
    expect(tasks()).toEqual([]);
  });

  it("is not asked about for a plain word nobody called a name", async () => {
    commit({ "src/login.ts": "export const login = 1;\nexport class Login {}\n" }, "a word in two cases");
    node.say("Dự án là Atlas");
    for (const said of ["Nhờ Claude sửa login", "Nhờ Claude sửa login trong Atlas"]) {
      expect(await node.call(node.say(said, { surface: "voice", origin: "person" }), onStart("[[write a.txt|one]]"))).toContain("Handed to Claude Code");
    }
    for (const taskId of tasks()) await node.settled(taskId);
  });

  it("is asked about in the commit's own code, whatever is changed in the original folder", async () => {
    git(node.project, "checkout", "-q", "dev");
    writeFileSync(join(node.project, "src/user.ts"), "export const getUserID = () => 9;\n");
    git(node.project, "add", "src/user.ts");
    modelCalls(onStart("[[write a.txt|one]]", { symbol: "get user ID" }));
    await tell("typed", "Have Claude fix get user ID in Atlas");
    const [card] = await until("the person is asked", () => pending().length > 0 && pending());
    expect(card?.options.map(({ label }) => label.slice(3)).sort()).toEqual(["getUserID", "getUserId"]);
  });

  it("starts nothing once the branch has moved, the answer is nobody's, or the node has restarted", async () => {
    const asked = async () => {
      modelCalls(params);
      await tell("typed", SAID);
      const [card] = await until("the person is asked", () => pending().length > 0 && pending());
      return { questionId: card?.questionId ?? "", option: card?.options[0]?.id ?? "" };
    };
    const one = await asked();
    const byProgram = await node.request("POST", `/conversations/${conversationId}/questions/${one.questionId}/answer`, { optionIds: [one.option] },
      { "x-clarkcant-surface": "mcp" });
    expect(byProgram.status).toBe(409);
    expect((await answer("typed", one.questionId, "another")).ok).toBe(false);
    expect(pending()).toHaveLength(1);

    git(node.project, "checkout", "-q", "dev");
    heads.dev = commit({ "src/new.ts": "export {};\n" }, "moved");
    git(node.project, "checkout", "-q", "main");
    expect((await answer("typed", one.questionId, one.option)).said).toMatch(/đã thay đổi từ lúc|changed since I asked/u);
    expect(pending()).toEqual([]);

    const two = await asked();
    node.restart();
    node.wire();
    expect((await answer("typed", two.questionId, two.option)).said).toMatch(/không còn giữ yêu cầu|no longer hold/u);
    expect(tasks()).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("what a person attached for an agent", () => {
  const look = "[[run ls -A .clark-inputs-*; cat .clark-inputs-*/*.txt .clark-inputs-*/*.md]] [[write a.txt|one]]";

  for (const how of ["typed", "spoken"] as const) it(`is there to read while it works, is no change of its own, and does not stay, when ${how}`, async () => {
    const files = [node.attach("notes.md", "Keep the old name.\n"), node.attach("selection.txt", "const picked = 1;\n"), node.attach("Screen shot.png", png(9), "image/png")];
    modelCalls(onStart(look));
    await tell(how, "Have Claude work on Atlas with these", files);
    await until("work starts", () => tasks().length > 0);
    const taskId = await onlyTask();
    const [ran] = node.fake.notes("claude", "ran");
    expect(ran?.said).toContain("Keep the old name.");
    expect(ran?.said).toContain("const picked = 1;");
    expect(ran?.said).toContain("3-Screen shot.png");
    expect(node.fake.notes("claude", "heard")[0]?.words).toMatch(/\.clark-inputs-[0-9a-f]{8}\/1-notes\.md/u);
    const checkout = node.worktree(taskId) ?? "";
    expect(readdirSync(checkout).filter((name) => name.startsWith(".clark"))).toEqual([]);
    expect(git(checkout, "status", "--porcelain")).toBe("?? a.txt");
    // The words it was given are quoted back, and here they hold the folder's name. Nothing else that is said does.
    expect(node.said().replaceAll(/"\[\[run .*?…"/gu, "")).not.toContain("clark-inputs");
    expect(node.task(taskId)?.state).toBe("succeeded");
  });

  it("reaches the agent whatever it is called, and is still the kind of file it was", async () => {
    const file = node.attach(`${"ậ".repeat(150)}.txt`, "Keep the old name.\n");
    await node.call(node.say("Have Claude work on Atlas with this", undefined, [file]), onStart("[[run cat .clark-inputs-*/*.txt]]"));
    await onlyTask();
    expect(node.fake.notes("claude", "ran")[0]?.said).toBe("Keep the old name.");
  });

  it("cannot be added to by the call, and can be narrowed by it", async () => {
    const [first, second, earlier] = [node.attach("one.txt", "one\n"), node.attach("two.txt", "two\n"), node.attach("old.txt", "old\n")];
    node.say("Here is another file", undefined, [earlier]);
    const messageId = node.say("Have Claude work on Atlas with the first one", undefined, [first, second]);
    for (const inputs of [[earlier.attachmentId], [first.attachmentId, "att_made_up"], "one.txt"]) {
      expect(await node.call(messageId, onStart(look, { inputs }))).toContain("Nothing was started or changed");
    }
    expect(tasks()).toEqual([]);
    await node.call(messageId, onStart(look, { inputs: [first.attachmentId] }));
    await onlyTask();
    expect(node.fake.notes("claude", "ran")[0]?.said).not.toContain("two");
  });

  it("is looked at again when the agent starts, and refused in its own words when it is not what it was", async () => {
    const references = resourceReferencesOf(node.services.runtime);
    const principalId = node.services.runtime.identity.ownerPrincipalId;
    const issue = (name: string, ttlMs = 60_000, at = node.services.conductor.now()): ResourceReference => {
      const file = node.attach(name, `${name}\n`);
      const issued = references.issue({
        principalId, at: instantSchema.parse(at),
        request: { v: 1, clientId: workspaceClientIdSchema.parse("client_test"), kind: "attachment", resourceId: file.attachmentId, source: { surface: "canvas" }, ttlMs },
      });
      if (!issued.ok) throw new Error(issued.message);
      return issued.reference;
    };
    const revoked = issue("revoked.txt");
    references.revoke({ principalId, handle: revoked.handle, at: instantSchema.parse(node.services.conductor.now()) });
    const gone = issue("gone.txt");
    node.db.prepare("DELETE FROM attachments WHERE filename = 'gone.txt'").run();
    const changed = issue("changed.txt");
    node.db.prepare("UPDATE attachments SET sha256 = ? WHERE filename = 'changed.txt'").run(`sha256:${"0".repeat(64)}`);
    const expired = issue("expired.txt", 1_000, new Date(Date.now() - 60_000).toISOString() as never);
    const good = issue("good.txt");
    for (const [reference, words] of [
      [revoked, "was taken back"], [gone, "is no longer on this computer"], [changed, "changed after you pointed at it"], [expired, "too long ago"],
      [{ ...good, nodeId: "node_somewhere_else" as ResourceReference["nodeId"] }, "is on another computer"],
      [{ ...good, revision: "sha256:other" }, "changed after you pointed at it"],
    ] as const) {
      const answers = modelCalls(onStart(look), [reference]);
      const before = tasks().length;
      await tell("typed", "Have Claude work on Atlas with that");
      await until("the call was made", () => answers.length > 0);
      expect(answers[0]).toContain(words);
      expect(tasks()).toHaveLength(before);
    }

    // Allowed when it was asked for and taken back while the start waited for the person's yes.
    node.policy([{ effectCategory: "local-write", decision: "ask" }]);
    const answers = modelCalls(onStart(look), [good]);
    await tell("typed", "Have Claude work on Atlas with that one");
    await until("the call was made", () => answers.length > 0);
    await until("the start waits for a yes", () => tasks().some((taskId) => node.task(taskId)?.state === "waiting_approval"));
    const [item] = await node.waiting();
    references.revoke({ principalId, handle: good.handle, at: instantSchema.parse(node.services.conductor.now()) });
    await node.decide(item as Parameters<AgentNode["decide"]>[0], "granted");
    const [taskId = ""] = tasks();
    expect((await node.settled(taskId)).state).toBe("failed");
    expect(node.said()).toMatch(/đã được rút lại|was taken back/u);
    expect(node.fake.notes("claude", "launches")).toEqual([]);
  });

  it("is not given to an agent when its text holds what looks like a key", async () => {
    const file = node.attach("config.txt", `key = ${"sk-ant-" + "api03-" + "A1b2C3d4".repeat(10)}\n`);
    const taskId = /as (task_agent_[0-9a-f]{64})/u.exec(await node.call(node.say("Have Claude work on Atlas with this", undefined, [file]), onStart(look)))?.[1] ?? "";
    expect((await node.settled(taskId)).state).toBe("failed");
    expect(node.said()).toMatch(/mật khẩu hoặc khóa|password or key/u);
    expect(node.fake.notes("claude", "launches")).toEqual([]);
  });

  it("is not given to an agent when the key is far into a long text", async () => {
    const line = "a line of an ordinary log, with nothing in it to hide\n";
    const file = node.attach("server.log", line.repeat(12_000) + `key = ${"sk-ant-" + "api03-" + "A1b2C3d4".repeat(10)}\n` + line);
    const taskId = /as (task_agent_[0-9a-f]{64})/u.exec(await node.call(node.say("Have Claude work on Atlas with this", undefined, [file]), onStart(look)))?.[1] ?? "";
    expect((await node.settled(taskId)).state).toBe("failed");
    expect(node.said()).toMatch(/“server\.log” (?:có vẻ chứa mật khẩu hoặc khóa|looks like it holds a password or key)/u);
    expect(node.fake.notes("claude", "launches")).toEqual([]);
  });

  it("goes along when earlier work is gone on from, and a message to a running agent says it did not", async () => {
    const taskId = await node.started("Have Claude work on Atlas", onStart("[[wait here]]"));
    await until("the agent works", () => node.fake.reached("claude", "here"));
    const file = node.attach("notes.txt", "Use tabs.\n");
    expect(await node.call(node.say("Tell Claude to look at this", undefined, [file]), { action: "steer", agent: "claude", instructions: "Look at this." }))
      .toContain("was not handed over");
    node.fake.release("claude", "here");
    await node.settled(taskId);
    await node.settled(/as (task_agent_[0-9a-f]{64})/u.exec(await node.call(
      node.say("Have Claude carry on with this", undefined, [file]), { action: "continue", agent: "claude", instructions: "[[run cat .clark-inputs-*/*.txt]]" },
    ))?.[1] ?? "");
    expect(node.fake.notes("claude", "ran")[0]?.said).toBe("Use tabs.");
    expect(existsSync(join(node.worktree(taskId) ?? "", "a.txt"))).toBe(false);
  });
});

describe.skipIf(!confinement().available)("what a person attached for an agent the system holds", () => {
  it("is within its reach, however freely it may work in its copy, and nothing outside that is", async () => {
    for (const posture of ["restricted", "own-copy"] as const) {
      expect((await node.request("PUT", `/preferences/${CODING_AGENT_POSTURE_PREFERENCE}`, { value: posture })).status).toBe(200);
      for (const agent of ["claude", "codex"] as const) {
        const file = node.attach("notes.txt", `For ${agent}, ${posture}.\n`);
        const taskId = /as (task_agent_[0-9a-f]{64})/u.exec(await node.call(node.say(`Have ${agent} work on Atlas with this`, undefined, [file]), {
          action: "start", agent, project: "Atlas", instructions: `[[run cat .clark-inputs-*/*.txt]] [[run ls ${node.dir}/node/blobs]] [[write ${posture}.txt|one]]`,
        }))?.[1] ?? "";
        expect((await node.settled(taskId)).state).toBe("succeeded");
        expect(node.run(taskId)?.posture).toBe(posture);
        const [read, outside] = node.fake.notes(agent, "ran").slice(-2);
        expect(read).toMatchObject({ status: 0, said: `For ${agent}, ${posture}.` });
        expect(outside?.status).not.toBe(0);
        expect(git(node.worktree(taskId) ?? "", "status", "--porcelain", "--ignored")).toBe(`?? ${posture}.txt`);
      }
    }
  });
});

describe.skipIf(process.platform !== "linux")("what a person attached for a run that was cut short", () => {
  it("is taken away before anybody goes on in that copy", async () => {
    const file = node.attach("notes.txt", "Keep the old name.\n");
    const taskId = /as (task_agent_[0-9a-f]{64})/u.exec(await node.call(
      node.say("Have Claude work on Atlas with this", undefined, [file]), onStart("[[write a.txt|one]] [[wait on]]"),
    ))?.[1] ?? "";
    await until("the agent works", () => node.fake.reached("claude", "on"));
    await until("its session is written down", () => node.run(taskId)?.state === "running");
    node.restart();
    node.wire();
    recoverNodeTasks(node.services, node.journal.nodeBootId);
    const checkout = node.worktree(taskId) ?? "";
    expect(git(checkout, "status", "--porcelain")).toBe("?? a.txt");
    await node.settled(await node.started("Have Claude carry on", { action: "continue", agent: "claude", instructions: "[[write b.txt|two]]" }));
    expect(readdirSync(checkout).sort()).toEqual([".git", "a.txt", "account.ts", "b.txt"]);
  });
});
