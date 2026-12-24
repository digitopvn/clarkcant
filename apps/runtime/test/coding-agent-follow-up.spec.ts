import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { questionCardBlockSchema, workEntrySchema } from "@clarkcant/contracts";
import { messagesSince, openTaskFollowUps, taskFollowUp } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { performEmergencyStop } from "../src/application/emergency-stop.ts";
import { recoverNodeTasks } from "../src/bootstrap/work-bootstrap.ts";
import { waitsInWords } from "../src/coding-agents/after-words.ts";
import { CODING_AGENTS } from "../src/coding-agents/discovery.ts";
import { followUpWorkSource, releaseFollowUps } from "../src/coding-agents/follow-up.ts";
import { stopTask } from "../src/task-dispatch.ts";
import { agentNode, conversationId, git, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

// Each of these runs two or three agents one after the other, every one a program of its own.
vi.setConfig({ testTimeout: 90_000 });

/** One agent's work after another's, on a real node over a real repository with stand-in agents. */
let node: AgentNode;
beforeEach(() => { node = agentNode({ posture: "full-access" }); });
afterEach(async () => { await node.close(); });

/** What it does is not in the words it is given, because the next agent is told those words too. */
const claudeStarts = async (steps = "[[write a.txt|one]] [[wait on]]"): Promise<string> => {
  node.fake.script("claude", steps);
  const taskId = await node.started("Have Claude fix the sign-in of Atlas", { action: "start", agent: "claude", project: "Atlas", instructions: "Fix the sign-in" });
  await until("Claude works", () => node.fake.reached("claude", "on"));
  return taskId;
};
const letClaudeFinish = async (taskId: string): Promise<void> => {
  node.fake.release("claude", "on");
  await node.settled(taskId);
};
const begun = (taskId: string) => until("the later one starts", () => node.task(taskId));
const waiting = () => followUpWorkSource(node.services).list();
const launches = (agent: "claude" | "codex"): number => node.fake.notes(agent, "launches").length;
const asked = () => messagesSince(node.db, conversationId, 0).flatMap(({ blocks }) => blocks)
  .flatMap((block) => (block.type === "question-card" ? [questionCardBlockSchema.parse(block)] : []));
const press = (questionId: string, optionId: string) => node.request(
  "POST", `/conversations/${conversationId}/questions/${questionId}/answer`, { optionIds: [optionId] }, { "x-clarkcant-surface": "composer" },
);
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

const REVIEW = "Khi Claude xong thì Codex rà lại";

describe.skipIf(process.platform === "win32")("work that waits for another agent's", () => {
  it("has the second agent read exactly what the first one made, once the first one is done", async () => {
    const first = await claudeStarts();
    const answer = await node.ask(REVIEW, { action: "review", agent: "codex", after: first });
    const later = /as (task_agent_[0-9a-f]{64})/u.exec(answer)?.[1] ?? "";
    expect(answer).toMatch(/^Codex waits for Claude Code/u);
    expect(node.task(later)).toBeUndefined();
    expect(waiting()).toEqual([expect.objectContaining({ workId: later, agent: "Codex", waitsFor: "Claude Code", state: "queued", conversationId })]);
    expect(await node.ask("Các agent sao rồi?", { action: "list" })).toContain(`${later} · Codex · waits for Claude Code (${first}), not started`);
    expect(launches("codex")).toBe(0);

    await letClaudeFinish(first);
    await begun(later);
    expect((await node.settled(later)).state).toBe("succeeded");
    expect(node.task(later)?.origin).toMatchObject({ codingAgent: { review: { taskId: first } } });
    expect(waiting()).toEqual([]);
    expect(node.said()).toContain("Claude Code đã xong nên Codex bắt đầu làm.");
    expect(launches("codex")).toBe(1);
  });

  it("goes on in the first one's copy when the sentence is about that work, and is told what is there", async () => {
    const first = await claudeStarts();
    const later = await node.started("Once Claude is done, have Codex write the tests",
      { action: "start", agent: "codex", after: first, instructions: "[[write a.test.txt|two]]" });
    await letClaudeFinish(first);
    await begun(later);
    expect((await node.settled(later)).state).toBe("succeeded");
    const copy = node.worktree(first) ?? "";
    expect(readFileSync(join(copy, "a.txt"), "utf8").trim()).toBe("one");
    expect(readFileSync(join(copy, "a.test.txt"), "utf8").trim()).toBe("two");
    expect(node.run(later)?.checkoutTaskId).toBe(first);
    expect(node.task(later)?.goal).toMatch(/^Trước bạn, Claude Code đã làm trong thư mục này việc: /u);
  });

  it("goes back to the same agent's own session", async () => {
    const first = await claudeStarts();
    const later = await node.started("Khi Claude xong thì nhờ Claude viết test luôn",
      { action: "continue", agent: "claude", after: first, instructions: "[[write b.txt|two]]" });
    await letClaudeFinish(first);
    await begun(later);
    expect((await node.settled(later)).state).toBe("succeeded");
    expect((node.fake.notes("claude", "launches")[1] as { args: string[] }).args)
      .toEqual(expect.arrayContaining(["--resume", node.run(first)?.nativeSessionId]));
  });

  it("only waits when the person names another branch for it", async () => {
    git(node.project, "branch", "docs");
    const first = await claudeStarts();
    const later = await node.started("Khi Claude xong thì Codex viết tài liệu trên nhánh docs của Atlas",
      { action: "start", agent: "codex", after: first, project: "Atlas", branch: "docs", instructions: "[[write docs.txt|two]]" });
    await letClaudeFinish(first);
    await begun(later);
    expect((await node.settled(later)).state).toBe("succeeded");
    const copy = node.worktree(later) ?? "";
    expect(copy).not.toBe(node.worktree(first));
    expect([existsSync(join(copy, "docs.txt")), existsSync(join(copy, "a.txt"))]).toEqual([true, false]);
  });

  it("starts the second of three only after the first, and the third only after the second", async () => {
    const first = await claudeStarts();
    const second = await node.started(REVIEW, { action: "review", agent: "codex", after: first });
    const third = await node.started("Khi Codex rà xong thì Claude sửa theo góp ý",
      { action: "continue", agent: "claude", after: second, with_review: true, instructions: "[[write c.txt|three]]" });
    expect(waiting().map(({ workId, waitsFor }) => [workId, waitsFor])).toEqual([[second, "Claude Code"], [third, "Codex"]]);
    await letClaudeFinish(first);
    await begun(third);
    expect((await node.settled(third)).state).toBe("succeeded");
    expect(node.run(third)?.checkoutTaskId).toBe(first);
    expect([launches("claude"), launches("codex")]).toEqual([2, 1]);
  });

  it("says that there is nothing to read when the first one changed no file", async () => {
    const first = await claudeStarts("[[wait on]]");
    const later = await node.started(REVIEW, { action: "review", agent: "codex", after: first });
    await letClaudeFinish(first);
    await until("it is taken off", () => taskFollowUp(node.db, later)?.state === "dropped");
    expect(node.said()).toContain("Claude Code đã xong và không sửa tệp nào nên Codex không có gì để đọc.");
    expect(launches("codex")).toBe(0);
  });
});

describe.skipIf(process.platform === "win32")("two pieces of work that wait for the same one", () => {
  it("take turns in its copy, and both get done", async () => {
    const first = await claudeStarts();
    const a = await node.started("Khi Claude xong thì Codex viết test", { action: "start", agent: "codex", after: first, instructions: "[[write t.txt|t]]" });
    const b = await node.started("Khi Claude xong thì nhờ Claude viết tài liệu", { action: "continue", agent: "claude", after: first, instructions: "[[write d.txt|d]]" });
    await letClaudeFinish(first);
    await begun(a);
    await begun(b);
    expect([(await node.settled(a)).state, (await node.settled(b)).state]).toEqual(["succeeded", "succeeded"]);
    const copy = node.worktree(first) ?? "";
    expect([existsSync(join(copy, "t.txt")), existsSync(join(copy, "d.txt"))]).toEqual([true, true]);
  });

  it("lets the reader read before another agent writes in that copy", async () => {
    const first = await claudeStarts();
    const writer = await node.started("Khi Claude xong thì nhờ Claude viết tài liệu", { action: "continue", agent: "claude", after: first, instructions: "[[write d.txt|d]]" });
    const reader = await node.started(REVIEW, { action: "review", agent: "codex", after: first });
    await letClaudeFinish(first);
    await begun(reader);
    await begun(writer);
    expect([(await node.settled(reader)).state, (await node.settled(writer)).state]).toEqual(["succeeded", "succeeded"]);
    expect(node.task(reader)?.origin).toMatchObject({ codingAgent: { review: { taskId: first } } });
    expect(asked()).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("what counts as the person asking for held work to start", () => {
  const held = async (): Promise<string> => {
    const first = await claudeStarts("[[write a.txt|one]] [[wait on]] [[error]]");
    const later = await node.started(REVIEW, { action: "review", agent: "codex", after: first });
    await letClaudeFinish(first);
    await until("the person is asked", () => asked().length === 1);
    return later;
  };

  it("starts nothing on a question, a no, or the agent's name alone", async () => {
    const later = await held();
    for (const words of [
      "Đừng chạy Codex", "Khoan hãy cho Codex chạy", "Không cần cho Codex rà đâu", "Don't start Codex", "Codex đang chờ gì vậy?", "Did Codex start?",
      "Codex thì sao", "Chạy lại máy chủ của trang giới thiệu giúp tôi trước khi tôi đi ngủ nhé",
    ]) {
      expect(await node.ask(words, { action: "start_anyway", run: later }), words).toMatch(/^Nothing was started/u);
    }
    expect([launches("codex"), taskFollowUp(node.db, later)?.state]).toEqual([0, "held"]);
  });

  it.each(["Cứ chạy đi", "Cho Codex rà được không?", "Không sao, cứ cho Codex rà đi", "Start Codex anyway"])("starts it once on “%s”", async (words) => {
    const later = await held();
    expect(await node.ask(words, { action: "start_anyway", run: later })).toContain("Codex đã bắt đầu.");
    await node.settled(later);
    expect(launches("codex")).toBe(1);
  });
});

describe.skipIf(process.platform === "win32")("a restart while work waits", () => {
  it("starts it once when the first one had succeeded, however often that is looked at", async () => {
    const first = await claudeStarts();
    const later = await node.started(REVIEW, { action: "review", agent: "codex", after: first });
    // The node goes down with the first one done and the second one not yet looked at.
    delete node.services.codingAgents;
    await letClaudeFinish(first);
    await settle();
    expect(node.task(later)).toBeUndefined();

    node.restart();
    node.wire();
    recoverNodeTasks(node.services, node.journal.nodeBootId);
    releaseFollowUps(node.services);
    await begun(later);
    releaseFollowUps(node.services);
    expect((await node.settled(later)).state).toBe("succeeded");
    node.restart();
    node.wire();
    recoverNodeTasks(node.services, node.journal.nodeBootId);
    releaseFollowUps(node.services);
    await settle();
    expect(launches("codex")).toBe(1);
    expect(taskFollowUp(node.db, later)?.state).toBe("started");
  });

  it("does not start it when nobody knows how the first one ended, and one press does", async () => {
    const first = await claudeStarts();
    const later = await node.started("Khi Claude xong thì Codex viết test", { action: "start", agent: "codex", after: first, instructions: "[[write t.txt|two]]" });
    await until("its session is written down", () => node.run(first)?.state === "running");
    node.restart();
    node.wire();
    recoverNodeTasks(node.services, node.journal.nodeBootId);
    await until("the person is asked", () => asked().length === 1);
    expect(node.said()).toContain("Chưa rõ việc của Claude Code kết thúc ra sao nên Codex chưa bắt đầu “[[write t.txt|two]]”.");
    await settle();
    expect(launches("codex")).toBe(0);

    const [card] = asked();
    expect((await press(card?.questionId ?? "", "start")).status).toBe(200);
    expect((await node.settled(later)).state).toBe("succeeded");
    expect(readFileSync(join(node.worktree(first) ?? "", "t.txt"), "utf8").trim()).toBe("two");
    expect((await press(card?.questionId ?? "", "start")).status).not.toBe(200);
    expect(launches("codex")).toBe(1);
  });
});

describe.skipIf(process.platform === "win32")("when the first one does not succeed", () => {
  it.each([
    ["failed", "[[write a.txt|one]] [[wait on]] [[error]]", "Claude Code chưa làm xong việc của nó nên Codex chưa bắt đầu"],
    ["stopped", "[[write a.txt|one]] [[wait on]]", "Claude Code đã bị dừng nên Codex chưa bắt đầu"],
  ])("%s: says why, starts nothing, and starts it when the person asks Clark to", async (how, steps, why) => {
    const first = await claudeStarts(steps);
    const later = await node.started(REVIEW, { action: "review", agent: "codex", after: first });
    if (how === "stopped") expect(stopTask(node.services.conductor, node.dispatcher, first)).toMatchObject({ ok: true });
    await letClaudeFinish(first);
    await until("the person is asked", () => asked().length === 1);
    expect(node.said()).toContain(why);
    expect(asked()[0]).toMatchObject({ prompt: "Bạn có muốn vẫn cho Codex bắt đầu không? Nó sẽ nhận các tệp như Claude Code để lại." });
    expect((await node.waiting()).length).toBe(1);
    await settle();
    expect(launches("codex")).toBe(0);
    expect(await node.ask("Các agent sao rồi?", { action: "list" })).toContain("· Codex · not started, because what it waited for did not succeed");

    // Clark cannot decide it: the person's words have to.
    expect(await node.ask("Mấy giờ rồi?", { action: "start_anyway", run: later })).toMatch(/^Nothing was started/u);
    expect(await node.ask("Cứ cho Codex rà đi", { action: "start_anyway", agent: "codex" })).toContain("Codex đã bắt đầu.");
    expect((await node.settled(later)).state).toBe("succeeded");
    expect((await node.waiting()).length).toBe(0);
    expect(launches("codex")).toBe(1);
  });

  it("asks nothing when there is nothing to read, and says that what it waited for is gone", async () => {
    const first = await claudeStarts();
    const later = await node.started(REVIEW, { action: "review", agent: "codex", after: first });
    node.db.prepare("UPDATE task_follow_ups SET after_task_id = 'task_agent_gone' WHERE task_id = ?").run(later);
    releaseFollowUps(node.services);
    await until("it is taken off", () => taskFollowUp(node.db, later)?.state === "dropped");
    expect(node.said()).toContain("Việc mà Codex đang chờ không còn nữa");
    expect(asked()).toEqual([]);
    await letClaudeFinish(first);
  });

  it("leaves it off when the person says so", async () => {
    const first = await claudeStarts("[[write a.txt|one]] [[wait on]] [[error]]");
    const later = await node.started(REVIEW, { action: "review", agent: "codex", after: first });
    await letClaudeFinish(first);
    await until("the person is asked", () => asked().length === 1);
    expect((await press(asked()[0]?.questionId ?? "", "leave")).status).toBe(200);
    expect(taskFollowUp(node.db, later)?.state).toBe("dropped");
    expect(node.said()).toContain("Đã bỏ việc này. Codex chưa bắt đầu gì.");
    await settle();
    expect(launches("codex")).toBe(0);
  });
});

describe.skipIf(process.platform === "win32")("stopping what waits", () => {
  it("takes it off the list like any other work, and it never starts", async () => {
    const first = await claudeStarts();
    const later = await node.started(REVIEW, { action: "review", agent: "codex", after: first });
    const source = followUpWorkSource(node.services);
    expect(workEntrySchema.parse(source.list()[0])).toMatchObject({ waitsFor: "Claude Code" });
    expect(source.cancel(later)).toBe("stopped");
    expect(source.cancel(later)).toBe(false);
    expect(node.said()).toContain("Codex không chờ Claude Code nữa. Nó chưa bắt đầu gì.");
    await letClaudeFinish(first);
    await settle();
    expect(launches("codex")).toBe(0);
  });

  it("goes with everything else on an emergency stop, and asks nothing after it", async () => {
    const first = await claudeStarts();
    const later = await node.started(REVIEW, { action: "review", agent: "codex", after: first });
    const { conductor, runtime } = node.services;
    await performEmergencyStop({
      db: node.db, nodeId: conductor.nodeId, ownerPrincipalId: runtime.identity.ownerPrincipalId, newId: conductor.newId,
      taskDispatch: node.dispatcher, work: { cancelBackground: () => 0 },
    });
    await node.settled(first);
    await settle();
    expect(taskFollowUp(node.db, later)?.state).toBe("dropped");
    expect(asked()).toEqual([]);
    expect(launches("codex")).toBe(0);
  });
});

describe.skipIf(process.platform === "win32")("the person's own words", () => {
  it("have the second one wait when the call leaves that out", async () => {
    const first = await claudeStarts();
    expect(await node.ask(REVIEW, { action: "review", agent: "codex" })).toMatch(/^Codex waits for Claude Code/u);
    expect(await node.ask("Have Codex write the tests once Claude is done", { action: "start", agent: "codex", instructions: "[[write t.txt|two]]" }))
      .toMatch(/^Codex waits for Claude Code/u);
    expect(openTaskFollowUps(node.db, node.services.conductor.nodeId)).toHaveLength(2);
    expect(launches("codex")).toBe(0);
    await letClaudeFinish(first);
  });

  it("start nothing early when the first one was not given its part yet, or has none", async () => {
    node.fake.script("claude", "[[write a.txt|one]] [[wait on]]");
    const both = node.say("Nhờ Claude sửa a.txt của Atlas, xong thì Codex rà lại");
    expect(await node.call(both, { action: "review", agent: "codex" })).toContain("has not been given its part yet");
    const answer = await node.call(both, { action: "start", agent: "claude", project: "Atlas", instructions: "Fix a.txt" });
    const first = /as (task_agent_[0-9a-f]{64})/u.exec(answer)?.[1] ?? "";
    expect(await node.call(both, { action: "review", agent: "codex" })).toMatch(/^Codex waits for Claude Code/u);
    // Said twice by one message, it is one piece of work.
    expect(await node.call(both, { action: "review", agent: "codex", after: first })).toMatch(/^Codex waits for Claude Code/u);
    expect(waiting()).toHaveLength(1);
    await until("Claude works", () => node.fake.reached("claude", "on"));
    await letClaudeFinish(first);
    const none = { action: "start", agent: "claude", project: "Atlas", instructions: "x", after: "task_agent_none" };
    expect(await node.ask("Khi Codex xong thì nhờ Claude viết test cho Atlas", none)).toMatch(/^Nothing was started/u);
  });

  const agents = CODING_AGENTS.map((adapter) => ({ adapter }));
  it.each([
    [REVIEW, "codex", "claude"],
    ["khi claude xong thi codex ra lai", "codex", "claude"],
    ["Once Codex is done, have Claude write the tests", "claude", "codex"],
    ["Have Claude write the tests once Codex is done", "claude", "codex"],
    ["Nhờ Claude sửa login. Khi nó xong thì nhờ Codex rà lại.", "codex", "claude"],
    ["After Claude finishes, ask Codex to review it", "codex", "claude"],
    ["Khi cờ lốt xong thì cô đéc rà lại", "codex", "claude"],
    ["Claude xong chưa? Nhờ Codex sửa footer", "codex", undefined],
    ["Claude xong rồi, Codex rà đi", "codex", undefined],
    ["When the build is done, have Codex write release notes", "codex", undefined],
    ["Nhờ Claude sửa login cho tới khi xong", "claude", undefined],
    ["Have Claude fix login and Codex fix the footer", "codex", undefined],
  ])("“%s”: %s waits for %s", (said, agent, first) => {
    const called = (name: string) => agents.find(({ adapter }) => adapter.spokenNames.includes(name)) as (typeof agents)[number];
    expect(waitsInWords(agents, said, called(agent))?.first).toBe(first === undefined ? undefined : called(first));
  });
});
