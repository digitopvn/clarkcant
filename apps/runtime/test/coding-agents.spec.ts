import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { gitObservationResponseSchema, selectedPatchResponseSchema } from "@clarkcant/contracts";
import { setConfinementForTests } from "@clarkcant/execution-supervisor";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { agentNode, conversationId, git, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * Work handed to an installed coding agent, end to end on a real node: the person's message, the tool, the dispatcher,
 * a Git worktree of a real repository and the real adapters. Only the agents' own programs are stand-ins, which speak
 * the protocol their documentation describes. The fixtures install platform-specific launchers and contact no model.
 */
const { it, settled } = trackedTests(60_000);
let node: AgentNode;

beforeEach(() => {
  node = agentNode({ posture: "restricted" });
});
afterEach(async () => {
  await settled();
  setConfinementForTests(undefined);
  await node.close();
});

const claude = (instructions: string) =>
  node.started(`Have Claude work on Atlas: ${instructions}`, { action: "start", agent: "Claude Code", project: "Atlas", instructions });
const codex = (instructions: string) =>
  node.started(`Ask Codex to work on Atlas: ${instructions}`, { action: "start", agent: "codex", project: "Atlas", instructions });

describe("work handed to a coding agent", () => {
  it("finishes only with a structured result and a diff the host read, in a worktree of its own", async () => {
    const head = git(node.project, "rev-parse", "HEAD");
    const taskId = await claude("[[write account.ts|export const getUserId = () => 2;]]");

    expect(await node.settled(taskId)).toMatchObject({ state: "succeeded" });
    expect(node.run(taskId)).toMatchObject({
      state: "succeeded", runtimeName: "Claude Code", runtimeVersion: "2.1.357", posture: "restricted", checkoutTaskId: taskId,
    });
    const [launch] = node.fake.notes("claude", "launches") as { args: string[]; cwd: string; names: string[] }[];
    const checkout = node.worktree(taskId);
    expect(launch?.cwd).toBe(checkout);
    expect(checkout).not.toBe(node.project);
    expect(git(checkout ?? "", "rev-parse", "HEAD")).toBe(head);
    expect(readFileSync(join(checkout ?? "", "account.ts"), "utf8")).toContain("=> 2");
    // The original folder is untouched, and the copy is still there for the person.
    expect(git(node.project, "status", "--porcelain")).toBe("");
    expect(node.said()).toContain(checkout);
    expect(node.said()).toContain("Xong: đã sửa các tệp được yêu cầu.");
  });

  it("gives an agent none of this node's own settings", async () => {
    await node.settled(await claude("[[write a.txt|one]]"));
    const [launch] = node.fake.notes("claude", "launches") as { names: string[] }[];
    expect(launch?.names).not.toContain("NODE_OWN_SETTING");
    expect(launch?.names).toContain("HOME");
  });

  it("starts Claude Code held to its working copy, with nothing it may ask", async () => {
    await node.settled(await claude("[[write a.txt|one]]"));
    const [launch] = node.fake.notes("claude", "launches") as { args: string[] }[];
    expect(launch?.args).toEqual(expect.arrayContaining(["--restricted", "--permission-prompts", "none", "--permission-mode", "acceptEdits"]));
    expect(launch?.args.join(" ")).not.toMatch(/bypass|skip-permissions/u);
    // Named one by one: no way into another worktree of the repository, for it or a subagent, and none to the person's other sessions.
    expect(launch?.args[launch.args.indexOf("--tools") + 1]?.split(",").sort()).toEqual(["Edit", "Glob", "Grep", "NotebookEdit", "Read", "Write"]);
  });

  it("names the agent beside what its run used, never Clark's own worker", async () => {
    await node.settled(await claude("[[write a.txt|one]]"));
    expect(node.cards().map(({ summary }) => summary).join("\n")).toContain("Lần chạy Claude Code này dùng 150 token");
  });

  it("has Claude Code wait for the work it hands out itself, so none of it is cut off when its turn ends", async () => {
    await node.settled(await claude("[[write a.txt|one]]"));
    const [launch] = node.fake.notes("claude", "launches") as { names: string[] }[];
    expect(launch?.names).toContain("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS");
  });

  it("starts Codex writing only in its working copy, without the network, and asking the person for the rest", async () => {
    const stray = `${basename(node.dir)}-left-over`;
    const leave = `[[run echo x > "$TMPDIR/${stray}"]]`;
    const taskId = await codex(`[[write a.txt|one]] ${leave}`);
    expect((await node.settled(taskId)).state).toBe("succeeded");
    const checkout = node.worktree(taskId);
    await node.settled(await node.started("Have Codex carry on", { action: "continue", agent: "codex", instructions: `[[write b.txt|two]] ${leave}` }));
    expect(node.fake.notes("codex", "ran").map(({ status }) => status)).toEqual([0, 0]);
    const launches = node.fake.notes("codex", "launches") as { method: string; temp: string }[];
    expect(launches.map(({ method }) => method)).toEqual(["thread/start", "thread/resume"]);
    for (const launch of launches) {
      // Opened able to write, Codex would mark the person's own project as trusted and run what the repository configures.
      expect(launch).toMatchObject({ params: { cwd: checkout, sandbox: "read-only", approvalPolicy: "on-request", approvalsReviewer: "user" } });
      // A folder of this run's own stands in for the shared temporary one, and goes with it.
      expect(existsSync(join(launch.temp, stray))).toBe(false);
    }
    for (const turn of node.fake.notes("codex", "turns")) {
      expect(turn).toMatchObject({ params: {
        sandboxPolicy: { type: "workspaceWrite", writableRoots: [checkout], networkAccess: false, excludeSlashTmp: true, excludeTmpdirEnvVar: false },
        approvalPolicy: "on-request", approvalsReviewer: "user",
      } });
    }
  });

  it("says that nothing was changed when nothing was", async () => {
    const taskId = await claude("look around");
    expect((await node.settled(taskId)).state).toBe("succeeded");
    expect(node.said()).toMatch(/changed no files|không sửa tệp nào/u);
  });

  for (const [where, branch, commit] of [
    ["on a branch it made", "git checkout -qb feature/answer", "git -c user.name=a -c user.email=a@example.invalid commit -qam done"],
    ["on the one it was given, renamed", "git branch -m feature/answer", "git -c user.name=a -c user.email=a@example.invalid commit -qam done"],
    ["on no branch", "git checkout -q --detach", "true"],
  ] as const) it(`reads back what an agent left ${where}`, async () => {
    const taskId = await node.started("Nhờ Claude sửa Atlas", {
      action: "start", agent: "Claude", project: "Atlas", instructions: `sửa [[run ${branch}]][[write account.ts|changed]][[run ${commit}]]`,
    });
    expect(await node.settled(taskId)).toMatchObject({ state: "succeeded" });
    expect(node.said()).toContain("Thay đổi nằm trong một bản sao riêng");
    const copy = node.worktree(taskId) ?? "";
    expect(readFileSync(join(copy, "account.ts"), "utf8")).toBe("changed\n");
    // Going on in it needs the branch as much as reading it does.
    const more = await node.started("Claude làm tiếp đi", { action: "continue", agent: "Claude", instructions: "thêm [[write more.ts|x]]" });
    expect(await node.settled(more)).toMatchObject({ state: "succeeded" });
  });

  it("reports an agent's structured error as a failure, with its words quoted", async () => {
    for (const taskId of [await claude("[[write a.txt|one]] [[error]]"), await codex("[[write a.txt|one]] [[error]]")]) {
      expect((await node.settled(taskId)).state).toBe("failed");
      expect(node.run(taskId)?.state).toBe("failed");
      // What it did before the error is kept, not thrown away.
      expect(existsSync(join(node.worktree(taskId) ?? "", "a.txt"))).toBe(true);
    }
    expect(node.said()).toContain("The model is overloaded.");
  });

  it("calls a crash unknown, whatever the agent printed about success", async () => {
    const taskId = await claude("[[write a.txt|one]] [[crash]]");
    expect((await node.settled(taskId)).state).toBe("uncertain");
    expect(node.run(taskId)?.state).toBe("unknown");
    expect(node.said()).not.toContain("all tests passed");
    expect(node.said()).toMatch(/outcome is unknown|chưa rõ/u);
  });

  it("calls a clean exit without a result unknown, not success", async () => {
    for (const taskId of [await claude("[[vanish]]"), await codex("[[vanish]]")]) {
      expect((await node.settled(taskId)).state).toBe("uncertain");
      expect(node.run(taskId)?.state).toBe("unknown");
    }
  });
});

describe("an agent that refuses to start", () => {
  for (const version of ["2.1.259", "2.1.273"]) it(`is a failed start with a way on when version ${version} cannot say why`, async () => {
    node.fake.version("claude", version);
    node.fake.set("claude", "refuses-to-start");
    const taskId = await claude("[[write a.txt|one]]");
    expect((await node.settled(taskId)).state).toBe("failed");
    expect(node.run(taskId)?.state).toBe("failed");
    expect(node.said()).toContain(`Claude Code ${version}`);
    expect(node.said()).toMatch(/Update it and ask again|Hãy cập nhật rồi yêu cầu lại/u);
    expect(node.said()).not.toMatch(/outcome is unknown|chưa rõ/u);
    // What it printed to its terminal is not passed on: that is not written for anybody but whoever sits there.
    expect(node.said()).not.toContain("proxy");
  });

  it("stays unknown when the version would have said why, so that something else went wrong", async () => {
    node.fake.version("claude", "2.1.274");
    node.fake.set("claude", "refuses-to-start");
    const taskId = await claude("[[write a.txt|one]]");
    expect((await node.settled(taskId)).state).toBe("uncertain");
    expect(node.run(taskId)?.state).toBe("unknown");
  });

  it("does not take a crash in the middle of the work for one, whatever the version", async () => {
    node.fake.version("claude", "2.1.260");
    const taskId = await claude("[[write a.txt|one]] [[crash]]");
    expect((await node.settled(taskId)).state).toBe("uncertain");
    expect(node.said()).toMatch(/outcome is unknown|chưa rõ/u);
  });
});

describe("two agents at once", () => {
  it("gives each its own copy, and stopping one leaves the other working", async () => {
    const first = await claude("[[write a.txt|from claude]] [[wait one]] [[write b.txt|never]]");
    const second = await codex("[[write a.txt|from codex]] [[wait two]] [[write b.txt|after]]");
    await until("both agents work", () => node.fake.reached("claude", "one") && node.fake.reached("codex", "two"));
    expect(node.worktree(first)).not.toBe(node.worktree(second));
    expect(node.dispatcher.runningAgents?.(conversationId).map(({ name }) => name).sort()).toEqual(["Claude Code", "Codex"]);

    expect((await node.request("POST", `/tasks/${first}/cancel`, {})).status).toBe(200);
    expect((await node.settled(first)).state).toBe("cancelled");
    expect(node.run(first)?.state).toBe("stopped");
    expect(node.run(second)?.state).toBe("running");
    expect(node.task(second)?.state).toBe("running");

    node.fake.release("codex", "two");
    expect((await node.settled(second)).state).toBe("succeeded");
    expect(readFileSync(join(node.worktree(second) ?? "", "b.txt"), "utf8")).toBe("after\n");
    expect(existsSync(join(node.worktree(first) ?? "", "b.txt"))).toBe(false);
  });

  it("lets a third wait its turn and says so, instead of calling it started", async () => {
    const ids = [await claude("one [[wait one]]"), await claude("two [[wait two]]")];
    await until("both work", () => node.fake.reached("claude", "one") && node.fake.reached("claude", "two"));
    const said = await node.ask("Nhờ Codex làm thêm phần ba trong Atlas", { action: "start", agent: "Codex", project: "Atlas", instructions: "three" });
    expect(said).toContain("has not started");
    const third = /as (task_agent_[0-9a-f]{64})/u.exec(said)?.[1] ?? "";
    expect(await node.ask("Mấy agent sao rồi?", { action: "list" })).toContain(`- ${third} · Codex · waiting its turn, not started · three`);
    for (const name of ["one", "two"]) node.fake.release("claude", name);
    for (const taskId of [...ids, third]) expect(await node.settled(taskId)).toMatchObject({ state: "succeeded" });
    expect(await node.ask("Mấy agent sao rồi?", { action: "list" })).toContain(`- ${third} · Codex · succeeded · three`);
  });

  it("says a stop was asked for until the process has gone, and only then that it stopped", async () => {
    const taskId = await claude("[[stubborn]] [[write a.txt|kept]] [[wait on]]");
    await until("the agent works", () => node.fake.reached("claude", "on"));
    // It ignores the polite signal, so for now all that is true is that it was asked.
    expect((await node.request("POST", `/tasks/${taskId}/cancel`, {})).body).toMatchObject({ confirmed: false, state: "cancel_requested" });
    expect(node.run(taskId)).toMatchObject({ state: "stop-requested" });
    expect(node.run(taskId)?.endedAt).toBeUndefined();
    expect((await node.settled(taskId)).state).toBe("cancelled");
    expect(node.run(taskId)?.state).toBe("stopped");
    expect(existsSync(join(node.worktree(taskId) ?? "", "a.txt"))).toBe(true);
  });
});

describe("telling a running agent something", () => {
  it("checks the named agent against the person's own words before trusting a matching agent and id", async () => {
    const first = await claude("[[wait one]]");
    const second = await codex("[[wait two]]");
    await until("both agents work", () => node.fake.reached("claude", "one") && node.fake.reached("codex", "two"));
    const wrong = { action: "steer", agent: "codex", run: second, instructions: "Add tests." };
    expect(await node.ask("Tell Claude to add tests", wrong)).toContain("Nothing was started or changed");
    const corrected = node.say("Nói Codex, à không, Claude viết thêm test", { surface: "voice", origin: "person" });
    expect(await node.call(corrected, wrong)).toContain("Nothing was started or changed");
    expect(await node.ask("Don't tell Codex to add tests", wrong)).toContain("Nothing was started or changed");
    expect(node.fake.notes("codex", "heard")).toEqual([]);
    expect(node.fake.notes("claude", "heard")).toHaveLength(1);
    expect(await node.call(corrected, { ...wrong, agent: "claude", run: first })).toContain("Claude Code has it");
    node.fake.release("claude", "one");
    await node.settled(first);
    expect(await node.ask("Add tests too", { action: "steer", instructions: "Add tests." })).toContain("Codex has it");
    expect(node.fake.notes("codex", "heard")).toMatchObject([{ words: "Add tests." }]);
    node.fake.release("codex", "two");
    await node.settled(second);
  });

  it("reaches the run it names and confirms it from the agent, for both agents", async () => {
    const first = await claude("[[wait one]]");
    const second = await codex("[[wait two]]");
    await until("both agents work", () => node.fake.reached("claude", "one") && node.fake.reached("codex", "two"));
    expect(await node.ask("Tell Claude to keep the old name", { action: "steer", agent: "claude", instructions: "Keep the old name." }))
      .toContain("Claude Code has it");
    expect(await node.ask("Tell Codex to add a test", { action: "steer", instructions: "Add a test." })).toContain("Codex has it");
    expect(node.fake.notes("claude", "heard").at(-1)?.words).toBe("Keep the old name.");
    expect(node.fake.notes("codex", "heard")).toMatchObject([{ words: "Add a test." }]);
    node.fake.release("claude", "one");
    node.fake.release("codex", "two");
    expect([(await node.settled(first)).state, (await node.settled(second)).state]).toEqual(["succeeded", "succeeded"]);
  });

  it("is refused when the run is another agent's, unknown, over, or could be more than one", async () => {
    const first = await claude("[[wait one]]");
    const second = await claude("[[wait two]]");
    await until("both runs work", () => node.fake.reached("claude", "one") && node.fake.reached("claude", "two"));
    const before = node.fake.notes("claude", "heard").length;

    expect(await node.ask("Tell Claude to stop renaming", { action: "steer", agent: "claude", instructions: "No renaming." })).toContain("More than one run fits");
    expect(await node.ask("Tell Codex to stop renaming", { action: "steer", agent: "codex", run: first, instructions: "No renaming." })).toContain("not Codex's");
    expect(await node.ask("Tell Claude to stop renaming", { action: "steer", agent: "claude", run: "task_agent_other", instructions: "No renaming." })).toContain("not one of the runs");
    node.fake.release("claude", "one");
    await node.settled(first);
    expect(await node.ask("Tell Claude to stop renaming", { action: "steer", agent: "claude", run: first, instructions: "No renaming." })).toContain("not one of the runs");
    expect(node.fake.notes("claude", "heard")).toHaveLength(before);
    node.fake.release("claude", "two");
    await node.settled(second);
  });

  it("is refused once the run's session is not the one it started with", async () => {
    const taskId = await claude("[[wait on]]");
    await until("the agent works", () => node.fake.reached("claude", "on"));
    const [live] = node.dispatcher.runningAgents?.(conversationId) ?? [];
    expect(live?.steerable()).toBe(true);
    node.db.prepare("UPDATE coding_agent_runs SET native_session_id = 'another-session' WHERE task_id = ?").run(taskId);
    expect(live?.steerable()).toBe(false);
    expect(await live?.steer("Keep the old name.")).toBe("refused");
    expect(node.fake.notes("claude", "heard")).toHaveLength(1);
    node.fake.release("claude", "on");
    await node.settled(taskId);
  });

  it("is refused once the run's worktree is no longer the one it was given", async () => {
    const taskId = await codex("[[wait on]]");
    await until("the agent works", () => node.fake.reached("codex", "on"));
    const [live] = node.dispatcher.runningAgents?.(conversationId) ?? [];
    expect(live?.steerable()).toBe(true);
    git(node.worktree(taskId) ?? "", "checkout", "-q", "--detach");
    expect(live?.steerable()).toBe(false);
    expect(await live?.steer("Keep the old name.")).toBe("refused");
    expect(node.fake.notes("codex", "heard")).toHaveLength(0);
    node.fake.release("codex", "on");
    await node.settled(taskId);
  });

  it("does not send what looks like a key", async () => {
    const taskId = await claude("[[wait on]]");
    await until("the agent works", () => node.fake.reached("claude", "on"));
    const answer = await node.ask("Tell Claude the key", {
      action: "steer", agent: "claude", instructions: `Use ${"sk-ant-" + "api03-" + "A1b2C3d4".repeat(10)} for it.`,
    });
    expect(answer).toContain("Nothing was started or changed");
    expect(node.fake.notes("claude", "heard")).toHaveLength(1);
    node.fake.release("claude", "on");
    await node.settled(taskId);
  });
});

describe("going on from an earlier run", () => {
  it("checks the person's target before resuming or handing files to another agent", async () => {
    const a = await claude("[[write a.txt|one]]");
    await node.settled(a);
    const b = await codex("[[write b.txt|two]]");
    await node.settled(b);
    const resume = { action: "continue", agent: "codex", run: b, instructions: "[[write next.txt|three]]" };
    const handoff = { ...resume, from: "files", run: a };
    const spoken = node.say("Have Claude carry on", { origin: "person", surface: "voice" });
    expect(await node.call(spoken, resume)).toContain("Nothing was started or changed");
    expect(await node.ask("Cho Codex, à không, Claude làm tiếp", resume)).toContain("Nothing was started or changed");
    expect(await node.ask("Don't ask Codex to carry on", resume)).toContain("Nothing was started or changed");
    expect(await node.ask("Have Codex carry on", { ...resume, agent: "Claude", run: a })).toContain("Nothing was started or changed");
    expect(await node.ask("Have Claude continue from Codex's files", handoff)).toContain("Nothing was started or changed");
    expect(node.fake.notes("claude", "launches")).toHaveLength(1);
    expect(node.fake.notes("codex", "launches")).toHaveLength(1);
    const next = await node.started("Have Codex continue from Claude's files", handoff);
    expect((await node.settled(next)).state).toBe("succeeded");
    expect(node.run(next)).toMatchObject({ runtimeName: "Codex", checkoutTaskId: a });
    expect(existsSync(join(node.worktree(a) ?? "", "next.txt"))).toBe(true);
    expect(existsSync(join(node.worktree(b) ?? "", "next.txt"))).toBe(false);
  });

  it("hands the persisted session back to the agent that had it, in the same copy", async () => {
    const first = await claude("[[write a.txt|one]]");
    await node.settled(first);
    const session = node.run(first)?.nativeSessionId;
    const next = await node.started("Have Claude carry on with that", { action: "continue", agent: "claude", instructions: "[[write b.txt|two]]" });
    expect((await node.settled(next)).state).toBe("succeeded");
    const launches = node.fake.notes("claude", "launches") as { args: string[]; cwd: string }[];
    expect(launches[1]?.args).toEqual(expect.arrayContaining(["--resume", session]));
    expect(launches[1]?.cwd).toBe(launches[0]?.cwd);
    expect(node.run(next)).toMatchObject({ checkoutTaskId: first, nativeSessionId: session });
    expect(git(launches[0]?.cwd ?? "", "status", "--porcelain").split("\n")).toHaveLength(2);
  });

  it("says so when the session is gone, changes nothing, and starts from the files when asked", async () => {
    const first = await codex("[[write a.txt|one]]");
    await node.settled(first);
    node.db.prepare("UPDATE coding_agent_runs SET native_session_id = 'thr_gone' WHERE task_id = ?").run(first);
    const lost = await node.started("Have Codex carry on", { action: "continue", agent: "codex", instructions: "[[write b.txt|two]]" });
    expect((await node.settled(lost)).state).toBe("failed");
    expect(node.said()).toMatch(/could not go back to that run|không quay lại được lượt đó/u);
    expect(existsSync(join(node.worktree(first) ?? "", "b.txt"))).toBe(false);
    // Never a new session passed off as the old one.
    expect(node.fake.notes("codex", "turns")).toHaveLength(1);

    const files = await node.started("Have Codex start again from the files", { action: "continue", agent: "codex", from: "files", instructions: "[[write b.txt|two]]" });
    expect((await node.settled(files)).state).toBe("succeeded");
    expect(node.fake.notes("codex", "launches").at(-1)).toMatchObject({ method: "thread/start", params: { cwd: node.worktree(first) } });
    expect(existsSync(join(node.worktree(first) ?? "", "b.txt"))).toBe(true);
  });

  it("does not give one agent's session to another", async () => {
    await node.settled(await claude("[[write a.txt|one]]"));
    expect(await node.ask("Have Codex carry on with that", { action: "continue", agent: "codex", instructions: "go on" }))
      .toContain("no run to continue");
    expect(node.fake.notes("codex", "launches")).toHaveLength(0);
  });

  it("refuses while the run is still working", async () => {
    const taskId = await claude("[[wait on]]");
    await until("the agent works", () => node.fake.reached("claude", "on"));
    expect(await node.ask("Have Claude carry on", { action: "continue", agent: "claude", instructions: "go on" })).toContain("still working");
    node.fake.release("claude", "on");
    await node.settled(taskId);
  });
});

describe("one agent reviewing another's changes", () => {
  it("distinguishes the addressee from the reviewer when both running agents have reviews", async () => {
    const one = await claude("[[write account.ts|export const user = 42;]]");
    await node.settled(one);
    const two = await codex("[[write account.ts|export const user = 14;]]");
    await node.settled(two);
    for (const [reviewer, author, run] of [["Codex", "Claude", one], ["Claude", "Codex", two]] as const) {
      const review = await node.started(`Have ${reviewer} review ${author}'s changes`, { action: "review", agent: reviewer, run });
      expect((await node.settled(review)).state).toBe("succeeded");
    }
    const resume = (agent: string) => node.started(`Have ${agent} continue`, { action: "continue", agent, instructions: "[[wait more]]" });
    const a = { action: "steer", agent: "Claude", run: await resume("Claude"), with_review: true, instructions: "Check the findings." };
    const b = { ...a, agent: "Codex", run: await resume("Codex") };
    await until("both work again", () => node.fake.reached("claude", "more") && node.fake.reached("codex", "more"));
    const first = "Tell Claude to follow Codex’s review";
    const second = "Bảo Codex sửa theo góp ý của Claude";
    const counts = () => (["claude", "codex"] as const).map((agent) => node.fake.notes(agent, "heard").length);
    const before = counts();
    expect(await node.ask(first, b)).toContain("Nothing was started or changed");
    expect(await node.ask(second, a)).toContain("Nothing was started or changed");
    expect(await node.ask("Tell Claude to follow Antigravity's review", a)).toContain("Nothing was started or changed");
    expect(await node.ask("Tell Claude and Codex to follow the review", a)).toContain("Nothing was started or changed");
    expect(await node.ask("Compare Claude's work with Codex's review", a)).toContain("Nothing was started or changed");
    expect(counts()).toEqual(before);
    expect(await node.ask(first, a)).toContain("Claude Code has it");
    expect(await node.ask(second, b)).toContain("Codex has it");
    expect(node.fake.notes("claude", "heard").at(-1)?.words).toContain("review by Codex");
    expect(node.fake.notes("codex", "heard").at(-1)?.words).toContain("review by Claude Code");
    node.fake.release("claude", "more");
    node.fake.release("codex", "more");
    await Promise.all([node.settled(a.run), node.settled(b.run)]);
  });

  it("reviews exactly the diff it was given, and the review stays with that diff when the work changes", async () => {
    const author = await claude("[[write account.ts|export const getUserId = () => 1;]]");
    await node.settled(author);
    const review = await node.started("Have Codex review what Claude did", { action: "review", agent: "codex" });
    expect((await node.settled(review)).state).toBe("succeeded");

    const [turn] = node.fake.notes("codex", "turns") as { params: { input: { text: string }[]; sandboxPolicy: unknown } }[];
    expect(turn?.params.input[0]?.text).toContain("+export const getUserId = () => 1;");
    expect(turn?.params.sandboxPolicy).toEqual({ type: "readOnly" });
    const card = node.cards().find(({ patchReview }) => patchReview !== undefined);
    expect(card).toMatchObject({ taskId: author, evidence: "not-verified", patchReview: { workId: review, model: expect.stringContaining("Codex") } });
    // The reviewer's own copy held nothing of its own, so it is gone.
    expect(node.worktree(review)).toBeUndefined();

    const [binding] = card?.gitObservations ?? [];
    const look = async () => gitObservationResponseSchema.parse((await node.request("POST", `/tasks/${author}/diff-status`, binding)).body);
    const diffA = await look();
    expect(diffA).toMatchObject({ status: "current", digest: card?.patchReview?.digest });

    // The author goes on. The review's own digest is still A's, and what is there now is B.
    await node.settled(await node.started("Have Claude carry on", { action: "continue", agent: "claude", instructions: "[[write account.ts|export const getUserId = () => 9;]]" }));
    const diffB = await look();
    expect(diffB.status).toBe("stale");
    expect("digest" in diffB && diffB.digest).not.toBe(card?.patchReview?.digest);
    const opened = await node.request("POST", `/tasks/${author}/selected-patch`, {
      version: 1, binding, headSha: card?.patchReview?.headSha, digest: card?.patchReview?.digest,
    });
    expect(selectedPatchResponseSchema.parse(opened.body).status).toBe("changed");

    // What changed since that review can be read, and it is only that.
    const since = await node.request("POST", `/tasks/${author}/selected-patch?includeReview=1&sinceReview=${review}`, {
      version: 1, binding, ...("digest" in diffB && { headSha: diffB.headSha, digest: diffB.digest }),
    });
    const compared = selectedPatchResponseSchema.parse(since.body);
    const changes = "sinceReview" in compared ? compared.sinceReview : undefined;
    expect(changes).toMatchObject({ status: "available", workId: review, digest: card?.patchReview?.digest });
    expect(changes?.status === "available" && changes.patch).toMatch(/^-export const getUserId = \(\) => 1;$[^]*^\+export const getUserId = \(\) => 9;$/mu);
  });

  it("hands the review itself to the agent that is to act on it, which has seen none of it", async () => {
    const taskId = await claude("answer 42 [[write account.ts|export function getUserId() { return 42; }]]");
    await node.settled(taskId);
    const review = await node.started("Nhờ Codex xem lại những gì Claude vừa làm", { action: "review", agent: "Codex" });
    await node.settled(review);
    expect(await node.ask("Codex nói gì vậy?", { action: "list" })).toContain("account.ts:1 returns a constant, so every caller gets the same id.");

    const again = await node.started("Bảo Claude sửa theo góp ý đó", { action: "continue", agent: "Claude", instructions: "sửa theo góp ý", with_review: true });
    await node.settled(again);
    const heard = String(node.fake.notes("claude", "heard").at(-1)?.words);
    expect(heard).toContain("sửa theo góp ý");
    expect(heard).toContain("account.ts:1 returns a constant, so every caller gets the same id.");
    expect(heard).toContain("Codex");
    expect(heard).not.toContain("earlier version");

    // The model left it out: the agent went back to work, and the model is told what it did not get.
    const silent = await node.ask("Bảo Claude sửa theo góp ý đó", { action: "continue", agent: "Claude", instructions: "sửa theo góp ý [[write account.ts|x]][[wait more]]" });
    expect(silent).toContain("with_review");
    await until("it works", () => node.fake.reached("claude", "more"));
    expect(await node.ask("Nói Claude làm theo góp ý của Codex nhé", { action: "steer", agent: "Claude", instructions: "làm theo góp ý của Codex", with_review: true })).toContain("has it");
    node.fake.release("claude", "more");
    const steered = String(node.fake.notes("claude", "heard").at(-1)?.words);
    expect(steered).toContain("account.ts:1 returns a constant");
    // Those changes have been worked on since.
    expect(steered).toContain("earlier version");
  });

  it("says that there is no review to act on, and starts nothing", async () => {
    const taskId = await claude("answer 42 [[write account.ts|x]]");
    await node.settled(taskId);
    const said = await node.ask("Claude sửa theo góp ý đó đi", { action: "continue", agent: "Claude", instructions: "sửa", with_review: true });
    expect(said).toContain("Nothing was started or changed");
    expect(node.fake.notes("claude", "launches")).toHaveLength(1);
  });

  it("drops a review from a reviewer that changed its copy, where nothing but its own limits kept it from that", async () => {
    setConfinementForTests({ available: false, gap: "not-installed" });
    await node.settled(await codex("[[write account.ts|export const getUserId = () => 1;]]"));
    const review = await node.started("Have Claude review what Codex did", { action: "review", agent: "claude", instructions: "[[scribble account.ts]]" });
    expect((await node.settled(review)).state).toBe("failed");
    expect((node.fake.notes("claude", "launches") as { args: string[] }[])[0]?.args.join(" ")).toContain("--restricted --permission-prompts none --strict-mcp-config --tools Read");
    expect(node.cards().some(({ patchReview }) => patchReview !== undefined)).toBe(false);
  });

  it("drops a review whose changes were edited while it was being written", async () => {
    const author = await claude("[[write account.ts|export const getUserId = () => 1;]]");
    await node.settled(author);
    const review = await node.started("Have Codex review what Claude did", { action: "review", agent: "codex", instructions: "[[wait reading]]" });
    await until("the reviewer reads", () => node.fake.reached("codex", "reading"));
    writeFileSync(join(node.worktree(author) ?? "", "account.ts"), "export const getUserId = () => 3;\n");
    node.fake.release("codex", "reading");
    expect((await node.settled(review)).state).toBe("failed");
    expect(node.cards().some(({ patchReview }) => patchReview !== undefined)).toBe(false);
  });
});
