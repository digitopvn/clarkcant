import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  codingAgentChangesResponseSchema, gitObservationResponseSchema, movedCodingAgentChangesSchema,
  type CodingAgentChangesResponse, type GitObservationBinding, type MovedCodingAgentChanges,
} from "@clarkcant/contracts";
import { acquireLease } from "@clarkcant/core";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { agentRunBinding } from "../src/git-observation.ts";
import { agentNode, git, type AgentNode } from "./fixtures/coding-agents/node.ts";

/** What an agent did reaches the person's own folder when they say so, beside their own work, and can be taken out again. */
const { it, settled } = trackedTests(60_000);

describe("putting an agent's work into the project", () => {
  let node: AgentNode;

  beforeEach(() => { node = agentNode(); });
  afterEach(async () => {
    await settled();
    await node.close();
  });

  const inProject = (name: string): string => readFileSync(join(node.project, name), "utf8");
  const worked = async (steps: string, agent = "claude"): Promise<string> => {
    const taskId = await node.started(`Have ${agent} work on Atlas: ${steps}`, { action: "start", agent, project: "Atlas", instructions: steps });
    expect((await node.settled(taskId)).state).toBe("succeeded");
    return taskId;
  };
  const bindingOf = (taskId: string): GitObservationBinding => {
    const binding = agentRunBinding(node.services, taskId);
    if (binding === undefined) throw new Error("That run has nothing to show.");
    return binding;
  };
  const shown = async (taskId: string): Promise<Extract<CodingAgentChangesResponse, { status: "available" }>> => {
    const answer = codingAgentChangesResponseSchema.parse((await node.request("POST", `/tasks/${taskId}/changes`, { version: 2, binding: bindingOf(taskId) })).body);
    if (answer.status !== "available") throw new Error(`The changes are ${answer.status}.`);
    return answer;
  };
  const reviewed = async (taskId: string) => {
    const { headSha, digest, destination } = await shown(taskId);
    return { version: 2, binding: bindingOf(taskId), headSha, digest, destination };
  };
  const press = async (taskId: string, files?: string[]): Promise<MovedCodingAgentChanges> => {
    const answer = await node.request("POST", `/tasks/${taskId}/changes/bring`, { ...await reviewed(taskId), files });
    expect(answer.status).toBe(200);
    return movedCodingAgentChangesSchema.parse(answer.body);
  };
  const takeOut = async (taskId: string): Promise<MovedCodingAgentChanges> =>
    movedCodingAgentChangesSchema.parse((await node.request("POST", `/tasks/${taskId}/changes/take-out`, { version: 1, binding: bindingOf(taskId) })).body);

  const TWO_FILES = "[[write account.ts|export function getUserId() { return 2; }]] [[write notes.md|Ghi chú]]";

  it("puts exactly what was shown into the folder, uncommitted, says so, and takes it out again", async () => {
    const taskId = await worked(TWO_FILES);
    expect(inProject("account.ts")).toContain("return 1;");
    expect(await shown(taskId)).toMatchObject({ project: "Atlas", branch: "main", brought: 0, files: [
      { path: "account.ts", change: "modified", state: "ready" }, { path: "notes.md", change: "added", state: "ready" },
    ] });

    expect(await press(taskId)).toMatchObject({ status: "done", project: "Atlas", left: [] });
    expect(inProject("account.ts")).toContain("return 2;");
    expect(inProject("notes.md")).toContain("Ghi chú");
    expect(git(node.project, "log", "--oneline").split("\n")).toHaveLength(1);
    expect(git(node.project, "diff", "--cached", "--name-only")).toBe("");
    expect(node.said()).toMatch(/Atlas.*account\.ts, notes\.md/su);
    expect(await shown(taskId)).toMatchObject({ brought: 2, files: [{ state: "same" }, { state: "same" }] });
    expect(await press(taskId)).toEqual({ status: "nothing" });

    expect(await takeOut(taskId)).toMatchObject({ status: "done", left: [] });
    expect(git(node.project, "status", "--porcelain")).toBe("");
    expect(existsSync(join(node.project, "notes.md"))).toBe(false);
    expect(await takeOut(taskId)).toEqual({ status: "nothing" });
    expect(readdirSync(join(node.services.runtime.dataDir, "brought-changes"))).toEqual([]);
  });

  it("puts in only the files that were chosen", async () => {
    const taskId = await worked(TWO_FILES);
    expect(await press(taskId, ["notes.md"])).toMatchObject({ status: "done", files: [{ path: "notes.md" }] });
    expect(git(node.project, "status", "--porcelain")).toBe("?? notes.md");
    // The rest can follow, and both go out together.
    expect(await press(taskId)).toMatchObject({ status: "done", files: [{ path: "account.ts" }] });
    await takeOut(taskId);
    expect(git(node.project, "status", "--porcelain")).toBe("");
  });

  it("keeps what the person did meanwhile, and names the file when both changed the same place", async () => {
    const taskId = await worked(TWO_FILES);
    writeFileSync(join(node.project, "account.ts"), "export function getUserId() { return 7; }\n");
    writeFileSync(join(node.project, "mine.txt"), "của tôi\n");
    expect(await press(taskId)).toMatchObject({ status: "conflict", files: [{ path: "account.ts", state: "conflict" }] });
    expect(existsSync(join(node.project, "notes.md"))).toBe(false);
    expect(inProject("account.ts")).toContain("return 7;");

    expect(await press(taskId, ["notes.md"])).toMatchObject({ status: "done" });
    writeFileSync(join(node.project, "notes.md"), "Tôi viết lại hết\n");
    expect(await takeOut(taskId)).toMatchObject({ status: "conflict", files: [{ path: "notes.md" }] });
    expect(inProject("notes.md")).toBe("Tôi viết lại hết\n");
    expect(inProject("mine.txt")).toBe("của tôi\n");
  });

  it("refuses a revision that is no longer the one that was shown", async () => {
    const taskId = await worked(TWO_FILES);
    const request = await reviewed(taskId);
    writeFileSync(join(node.worktree(taskId) ?? "", "account.ts"), "written since\n");
    const answer = await node.request("POST", `/tasks/${taskId}/changes/bring`, request);
    expect(answer.body).toEqual({ status: "changed" });
    expect(await node.ask("Dùng thay đổi của Claude đi", { action: "apply" })).toMatch(/changed after it finished/u);
    expect(git(node.project, "status", "--porcelain")).toBe("");
  });

  it("leaves both copies alone on another branch, a detached HEAD or a new commit after preview", async () => {
    const taskId = await worked(TWO_FILES);
    const request = await reviewed(taskId);
    const { binding, destination } = request;
    expect(destination).toEqual({ repositoryId: binding.repositoryId, ref: "refs/heads/main", headSha: binding.baseSha });
    const copy = node.worktree(taskId) ?? "";
    const before = git(copy, "diff");
    const unchanged = async () => {
      expect((await node.request("POST", `/tasks/${taskId}/changes/bring`, request)).body).toEqual({ status: "changed" });
      expect(git(node.project, "status", "--porcelain")).toBe("");
      expect(git(copy, "diff")).toBe(before);
      expect(readFileSync(join(copy, "notes.md"), "utf8")).toContain("Ghi chú");
    };
    git(node.project, "switch", "-q", "-c", "alt-preview");
    await unchanged();
    git(node.project, "switch", "-q", "--detach");
    await unchanged();
    expect((await shown(taskId)).destination).toEqual({ ...destination, ref: null });
    git(node.project, "switch", "-q", "main");
    git(node.project, "commit", "--allow-empty", "-m", "moved on");
    await unchanged();
    expect(await press(taskId)).toMatchObject({ status: "done", branch: "main" });
  });

  it("cannot use a fresh conversation call to put a reviewed change on a different branch", async () => {
    await worked(TWO_FILES);
    expect(await node.ask("What did Claude change?", { action: "changes" })).toContain("modified account.ts");
    git(node.project, "switch", "-q", "-c", "dev");
    expect(await node.ask("Apply Claude's changes", { action: "apply" })).toContain("Compare the destination");
    expect(git(node.project, "status", "--porcelain")).toBe("");
    git(node.project, "switch", "-q", "main");
    expect(await node.ask("Apply Claude's changes on branch dev", { action: "apply" })).toContain("branch request does not match");
    expect(git(node.project, "status", "--porcelain")).toBe("");
    expect(await node.ask("Apply Claude's changes on branch main", { action: "apply" })).toContain("Put into");
  });

  it("lets the person compare and put work based on dev into main on the card", async () => {
    git(node.project, "branch", "dev");
    const taskId = await node.started("Have Claude work on Atlas on branch dev", {
      action: "start", agent: "claude", project: "Atlas", branch: "dev", instructions: TWO_FILES,
    });
    expect((await node.settled(taskId)).state).toBe("succeeded");
    expect(await node.ask("Apply Claude's changes", { action: "apply" })).toContain("Compare the destination");
    expect(git(node.project, "status", "--porcelain")).toBe("");
    expect((await shown(taskId)).destination.ref).toBe("refs/heads/main");
    expect(await press(taskId)).toMatchObject({ status: "done", branch: "main" });
    expect(inProject("account.ts")).toContain("return 2;");
  });

  it("checks the person's target when undoing a card apply to a different branch from the agent's", async () => {
    git(node.project, "branch", "dev");
    const run = await node.started("Have Claude work on Atlas on branch dev", {
      action: "start", agent: "claude", project: "Atlas", branch: "dev", instructions: TWO_FILES,
    });
    expect((await node.settled(run)).state).toBe("succeeded");
    git(node.project, "commit", "--allow-empty", "-m", "review on a newer main");
    expect(await press(run)).toMatchObject({ status: "done", branch: "main" });
    const undo = { action: "undo", agent: "Claude", run };
    for (const request of ["Undo Claude's changes on dev", "Hoàn tác thay đổi của Claude trên nhánh dev", "Undo Claude's changes from dev"]) {
      const said = node.say(request, { surface: "voice", origin: "person" });
      expect(await node.call(said, undo)).toContain("Nothing was started or changed");
      expect(inProject("account.ts")).toContain("return 2;");
    }
    expect(await node.ask("Undo Claude's changes on main", undo)).toContain("Taken out");
    expect(git(node.project, "status", "--porcelain")).toBe("");
  });

  it("checks the person's target when they explicitly keep changes off a branch", async () => {
    const run = await worked(TWO_FILES);
    git(node.project, "branch", "dev");
    const apply = { action: "apply", agent: "Claude", run };
    for (const request of ["Apply Claude changes but keep them off main", "Apply Claude's changes to main but keep them off the main branch"]) {
      expect(await node.ask(request, apply)).toContain("Nothing was started or changed");
      expect(git(node.project, "status", "--porcelain")).toBe("");
    }
    expect(await node.ask("Apply Claude's changes to main, keep them off dev", apply)).toContain("Put into");
    expect(inProject("account.ts")).toContain("return 2;");
  });

  it("checks spoken destinations and refuses an incomplete branch reading before applying", async () => {
    const run = await worked(TWO_FILES);
    git(node.project, "branch", "dev");
    const apply = { action: "apply", agent: "Claude", run };
    for (const request of ["Apply Claude’s changes to dev", "Apply Claude's changes into dev", "Áp dụng thay đổi của Claude vào dev", "Apply Claude's changes to staging"]) {
      const said = node.say(request, { surface: "voice", origin: "person" });
      expect(await node.call(said, apply)).toContain("branch request does not match");
      expect(git(node.project, "status", "--porcelain")).toBe("");
    }
    // The project now has two different refs called main, so the branch observation omits it.
    git(node.project, "tag", "main");
    expect(await node.ask("Apply Claude's changes", apply)).toContain("Compare the destination");
    expect(git(node.project, "status", "--porcelain")).toBe("");
    git(node.project, "tag", "-d", "main");
    expect(await node.ask("Áp dụng thay đổi của Claude vào dev, à không, main", apply)).toContain("Put into");
  });

  it("never treats a refused or ambiguous agent as the owner of an apply or undo", async () => {
    const run = await worked(TWO_FILES);
    const apply = { action: "apply", agent: "Claude", run };
    const undo = { ...apply, action: "undo" };
    for (const request of ["Don't use Claude's changes", "Đừng áp dụng các thay đổi của Claude", "Apply Claude's or Codex's changes", "Do not apply those changes"]) {
      expect(await node.ask(request, apply)).toContain("Nothing was started or changed");
      expect(git(node.project, "status", "--porcelain")).toBe("");
    }
    expect(await node.ask("Apply Claude's changes to main", apply)).toContain("Put into");
    for (const request of ["Don't undo Claude's changes", "Đừng hoàn tác các thay đổi của Claude", "Undo Claude's or Codex's changes", "Do not undo that"]) {
      expect(await node.ask(request, undo)).toContain("Nothing was started or changed");
      expect(inProject("account.ts")).toContain("return 2;");
    }
    expect(await node.ask("Undo Claude's changes", undo)).toContain("Taken out");
    expect(git(node.project, "status", "--porcelain")).toBe("");
  });

  it("waits for an agent that works in the copy", async () => {
    const taskId = await worked(TWO_FILES);
    const { conductor, runtime: { db } } = node.services;
    const held = acquireLease({ db, nodeId: conductor.nodeId, now: conductor.now, newId: conductor.newId }, {
      resourceNodeId: conductor.nodeId, resourceId: `worktree:${taskId}`, resourceKind: "worktree",
      holderRunId: conductor.newId("run") as never, holderTaskId: taskId as never, ttlMs: 60_000,
    });
    expect(held.ok).toBe(true);
    const asked = { version: 1, binding: bindingOf(taskId) };
    expect((await node.request("POST", `/tasks/${taskId}/changes`, asked)).body).toEqual({ status: "busy" });
    expect(await node.ask("Dùng thay đổi của Claude đi", { action: "apply" }))
      .toMatch(/working in that copy[^]*\[status=error code=AGENT_CHANGES_BUSY retryable=true nextAction=/u);
    expect(git(node.project, "status", "--porcelain")).toBe("");
  });

  it("takes out what was put in after the node came back, also when the copy is gone", async () => {
    const taskId = await worked(TWO_FILES);
    await press(taskId);
    const copy = node.worktree(taskId) ?? "";
    node.restart();
    node.wire();
    rmSync(copy, { recursive: true, force: true });
    expect((await node.request("POST", `/tasks/${taskId}/changes`, { version: 1, binding: bindingOf(taskId) })).body).toEqual({ status: "unavailable" });
    expect(await node.ask("Lấy thay đổi đó ra", { action: "undo" })).toMatch(/Taken out of the person's folder of Atlas/u);
    expect(git(node.project, "status", "--porcelain")).toBe("");
  });

  it("takes out what is in the project while its agent goes on in the same copy, and after that later run failed", async () => {
    await worked(TWO_FILES);
    expect(await node.ask("Dùng thay đổi của Claude đi", { action: "apply" })).toMatch(/Put into/u);
    const more = await node.started("Claude làm tiếp đi", { action: "continue", agent: "claude", instructions: "thêm [[wait one]] [[error]]" });
    expect(await node.ask("Lấy thay đổi đó ra", { action: "undo" })).toMatch(/Taken out/u);
    expect(git(node.project, "status", "--porcelain")).toBe("");
    node.fake.release("claude", "one");
    expect((await node.settled(more)).state).toBe("failed");
    expect(await node.ask("Lấy thay đổi đó ra", { action: "undo" })).toMatch(/nothing to take out/u);
  });

  it("still knows the version that is in the project when the node stopped before it wrote a later one", async () => {
    const taskId = await worked("[[write account.ts|one]] [[write notes.md|Ghi chú]]");
    await press(taskId);
    const firstText = inProject("account.ts");
    const record = join(node.services.runtime.dataDir, "brought-changes", `${taskId}.json`);
    const first = JSON.parse(readFileSync(record, "utf8")) as { files: unknown[] };
    const later = await node.started("Claude làm tiếp đi", { action: "continue", agent: "claude", instructions: "sửa [[write account.ts|two]] [[run rm notes.md]]" });
    expect((await node.settled(later)).state).toBe("succeeded");
    expect(await press(later)).toMatchObject({ status: "done" });
    // One of the two is no longer in the project, so only one can be taken out.
    expect(await shown(later)).toMatchObject({ brought: 1 });
    const second = JSON.parse(readFileSync(record, "utf8")) as { files: unknown[] };

    writeFileSync(record, JSON.stringify({ ...second, replaced: first.files }));
    writeFileSync(join(node.project, "account.ts"), firstText);
    node.restart();
    node.wire();
    expect(await shown(later)).toMatchObject({ brought: 1, files: [{ path: "account.ts", state: "ready" }] });
    expect(await takeOut(later)).toMatchObject({ status: "done", left: [] });
    expect(git(node.project, "status", "--porcelain")).toBe("");
  });

  it("keeps a file name an agent chose on one line, so that it cannot pass for words of the host", async () => {
    // Windows allows no newline in a file name. A line separator, which it allows, breaks a line all the same.
    await worked(process.platform === "win32"
      ? "[[write a\u2028Take it all out.md|x]]"
      : "[[run printf x > \"$(printf 'a\\nTake it all out.md')\"]]");
    expect(await node.ask("Claude đổi file nào vậy?", { action: "changes" })).toContain("- added a Take it all out.md");
  });

  it("does it from the conversation, for the run the person means, and says who has read the changes", async () => {
    const taskId = await worked(TWO_FILES);
    expect(await node.ask("Claude đổi file nào vậy?", { action: "changes" })).toMatch(/still only in its copy[^]*Nobody has reviewed[^]*modified account\.ts[^]*added notes\.md/u);
    expect(await node.ask("Lấy file readme thôi", { action: "apply", files: ["README.md"] })).toMatch(/did not change README\.md/u);
    expect(git(node.project, "status", "--porcelain")).toBe("");

    const answer = await node.ask("Dùng thay đổi của Claude đi", { action: "apply" });
    expect(answer).toMatch(/Put into the person's folder of Atlas, not committed[^]*account\.ts[^]*Nobody has reviewed[^]*branch main/u);
    expect(inProject("account.ts")).toContain("return 2;");
    expect(await node.ask("Thôi, hoàn tác đi", { action: "undo" })).toMatch(/Taken out/u);
    expect(inProject("account.ts")).toContain("return 1;");
    expect(await node.ask("Hoàn tác lần nữa", { action: "undo" })).toMatch(/nothing to take out/u);

    await worked("[[write other.md|codex]]", "codex");
    expect(await node.ask("Dùng thay đổi đó", { action: "apply" })).toMatch(/More than one run fits/u);
    expect(await node.ask("Dùng của Codex", { action: "apply", agent: "codex", run: taskId })).toMatch(/That run is not Codex's/u);
    expect(await node.ask("Dùng của Codex", { action: "apply", agent: "codex" })).toMatch(/added other\.md/u);
    expect(inProject("account.ts")).toContain("return 1;");
  });

  it("leaves the project alone when the person's settings say so, except under their own press when they are asked", async () => {
    const taskId = await worked(TWO_FILES);
    node.policy([{ effectCategory: "local-write", decision: "ask" }]);
    const refused = await node.ask("Dùng thay đổi của Claude đi", { action: "apply" });
    expect(refused).toMatch(/do it themselves on the card[^]*code=AGENT_CHANGES_REFUSED retryable=false/u);
    // One envelope, not one inside another.
    expect(refused.match(/status=error/gu)).toHaveLength(1);
    expect(git(node.project, "status", "--porcelain")).toBe("");
    expect(await press(taskId, ["notes.md"])).toMatchObject({ status: "done" });
    node.policy([{ effectCategory: "local-write", decision: "deny" }]);
    expect(await press(taskId)).toEqual({ status: "refused" });
    expect(git(node.project, "status", "--porcelain")).toBe("?? notes.md");
  });

  it("is offered to a page that asks for it, and never to a program", async () => {
    const taskId = await worked(TWO_FILES);
    const binding = bindingOf(taskId);
    const look = async (query: string) => gitObservationResponseSchema.parse((await node.request("POST", `/tasks/${taskId}/diff-status${query}`, binding)).body);
    expect(await look("")).not.toHaveProperty("canBringIn");
    expect(await look("?includeChanges=1")).toMatchObject({ canBringIn: true });
    const request = await reviewed(taskId);
    for (const [path, body] of [["", {}], ["/bring", request], ["/take-out", {}]] as const) {
      const answer = await node.request("POST", `/tasks/${taskId}/changes${path}`, { version: 1, binding, ...body }, { "x-clarkcant-surface": "mcp" });
      expect(answer.status, path).toBe(403);
    }
    const bring = (body: unknown) => node.request("POST", `/tasks/${taskId}/changes/bring`, body);
    const previous = await node.request("POST", `/tasks/${taskId}/changes`, { version: 1, binding });
    expect(previous.body).toMatchObject({ status: "available", branch: "main", headSha: request.headSha, digest: request.digest });
    expect(previous.body).not.toHaveProperty("destination");
    expect((await bring({ version: 1, binding, headSha: request.headSha, digest: request.digest })).body).toEqual({ status: "changed" });
    expect((await bring({ ...request, destination: undefined })).status).toBe(400);
    expect((await bring({ ...request, destination: { ...request.destination, repositoryId: "0".repeat(64) } })).body).toEqual({ status: "changed" });
    expect((await bring({ ...request, files: [] })).status).toBe(400);
    expect((await bring({ ...request, files: ["../outside"] })).body).toEqual({ status: "changed" });
    expect(git(node.project, "status", "--porcelain")).toBe("");
  });

  it("works in a project that holds another repository, and tells the agent that its folder is empty", async () => {
    writeFileSync(join(node.project, ".gitmodules"), '[submodule "library"]\n\tpath = vendor/library\n\turl = ../library\n');
    mkdirSync(join(node.project, "vendor/library"), { recursive: true });
    git(node.project, "add", ".gitmodules");
    git(node.project, "update-index", "--add", "--cacheinfo", `160000,${git(node.project, "rev-parse", "HEAD")},vendor/library`);
    git(node.project, "commit", "-m", "use the library");
    const taskId = await worked(TWO_FILES, "codex");
    expect(JSON.stringify(node.fake.notes("codex", "turns"))).toContain("Git submodules are empty here");
    expect(await press(taskId)).toMatchObject({ status: "done", files: [{ path: "account.ts" }, { path: "notes.md" }] });
    expect(inProject("account.ts")).toContain("return 2;");
  });

  it("says why a file cannot be written and that another only got a new name", async () => {
    const taskId = await worked("[[run ln -s account.ts shortcut && mv account.ts renamed.ts]]");
    expect((await shown(taskId)).files).toEqual([
      { path: "account.ts", change: "deleted", state: "ready", renamedTo: "renamed.ts" },
      { path: "renamed.ts", change: "added", state: "ready", renamedFrom: "account.ts" },
      { path: "shortcut", change: "modified", state: "unsupported", why: "link" },
    ]);
  });

  it("moves both sides of a new name when only one of them is named", async () => {
    const taskId = await worked("[[run mv account.ts renamed.ts]]");
    const answer = await node.request("POST", `/tasks/${taskId}/changes/bring`, { ...await reviewed(taskId), files: ["renamed.ts"] });
    expect(answer.body).toMatchObject({ status: "done", files: [{ path: "account.ts" }, { path: "renamed.ts" }] });
    expect([existsSync(join(node.project, "account.ts")), existsSync(join(node.project, "renamed.ts"))]).toEqual([false, true]);
  });

  it("names the other repository an agent left in its copy, in place of changes that cannot be read", async () => {
    const steps = "[[run git init -q vendor && echo a > vendor/a.txt]]";
    const taskId = await node.started(`Have claude work on Atlas: ${steps}`, { action: "start", agent: "claude", project: "Atlas", instructions: steps });
    expect((await node.settled(taskId)).state).toBe("failed");
    expect(node.said()).toContain("“vendor”");
    expect(agentRunBinding(node.services, taskId)).toBeUndefined();
  });

  it("says why the patch of a run cannot be opened", async () => {
    const taskId = await worked("[[run yes line | head -c 40000 > long.txt]]");
    const binding = bindingOf(taskId);
    const { headSha, digest } = await shown(taskId);
    const open = () => node.request("POST", `/tasks/${taskId}/selected-patch`, { version: 1, binding, headSha, digest });
    expect((await open()).body).toEqual({ status: "unavailable", why: "too-large" });
  });

  it("writes nothing while something else is where one of the files has to go", async () => {
    const taskId = await worked("[[write a.md|one]] [[write sub/b.md|two]]");
    const request = await reviewed(taskId);
    writeFileSync(join(node.project, "sub"), "a file\n");
    const answer = await node.request("POST", `/tasks/${taskId}/changes/bring`, request);
    expect(answer.body).toMatchObject({ status: "conflict", files: [{ path: "sub/b.md", state: "unsupported", why: "in-the-way" }] });
    expect(existsSync(join(node.project, "a.md"))).toBe(false);
    rmSync(join(node.project, "sub"));
    mkdirSync(join(node.project, "sub"));
    expect(await press(taskId)).toMatchObject({ status: "done" });
    expect(inProject("sub/b.md")).toContain("two");
    // A folder that only held what is taken out goes with it.
    await takeOut(taskId);
    expect(existsSync(join(node.project, "sub"))).toBe(false);
  });
});
