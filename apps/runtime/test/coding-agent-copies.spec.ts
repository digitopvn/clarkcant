import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";

import { MACHINE_SURFACES, MACHINE_SURFACE_HEADER, codingAgentCopiesResponseSchema, type CodingAgentCopy } from "@clarkcant/contracts";
import { allRows } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { cachesOfCopy, sweepCopyCaches } from "../src/coding-agents/copy-caches.ts";
import { listKeptCopies, removeKeptCopy } from "../src/coding-agents/kept-copies.ts";
import { openFolder } from "../src/open-folder.ts";
import { handleCodingAgentRoutes } from "../src/routes/coding-agents.ts";
import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { agentNode, conversationId, git, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

/** The copies agents worked in: seen, opened and removed by the person, and never thrown away behind their back. */
const { it, settled } = trackedTests(60_000);

describe.skipIf(process.platform === "win32")("the copies coding agents leave", () => {
  let node: AgentNode;

  beforeEach(() => {
    node = agentNode({ installed: ["codex"] });
  });
  afterEach(async () => {
    await settled();
    await node.close();
  });

  const work = (instructions: string): Promise<string> =>
    node.started(`Have Codex work on Atlas: ${instructions}`, { action: "start", agent: "codex", project: "Atlas", instructions });
  const done = async (instructions: string): Promise<string> => {
    const taskId = await work(instructions);
    expect((await node.settled(taskId)).state).toBe("succeeded");
    return taskId;
  };
  const copies = async (): Promise<CodingAgentCopy[]> => {
    const answer = await node.request("GET", "/coding-agents/copies");
    expect(answer.status).toBe(200);
    return codingAgentCopiesResponseSchema.parse(answer.body).copies;
  };
  const only = async (): Promise<CodingAgentCopy> => {
    const [copy, ...more] = await copies();
    expect(more).toEqual([]);
    if (copy === undefined) throw new Error("No copy was listed.");
    return copy;
  };
  const remove = (copy: Pick<CodingAgentCopy, "copyId" | "digest">, discard: boolean, headers: Record<string, string> = {}) =>
    node.request("POST", `/coding-agents/copies/${copy.copyId}/remove`, { digest: copy.digest, discard }, headers);

  it("are listed with what each was for, how large it is, and what is only there until the project has it", async () => {
    const taskId = await done("[[write made.txt|one]] Tidy up");
    const copy = await only();
    expect(copy).toMatchObject({
      copyId: taskId, project: "Atlas", agent: "Codex", path: node.worktree(taskId), branch: `clarkcant/task-${taskId}`,
      inUse: false, bytesExact: true, onlyHere: { files: 1, commits: 0, ignored: false }, goal: expect.stringContaining("Tidy up"),
    });
    expect(copy.bytes).toBeGreaterThan(0);
    expect(Math.abs(Date.now() - Date.parse(copy.changedAt ?? ""))).toBeLessThan(120_000);

    writeFileSync(join(node.project, "made.txt"), "one\n");
    git(node.project, "add", "made.txt");
    git(node.project, "commit", "-m", "take it in");
    expect((await only()).onlyHere).toEqual({ files: 0, commits: 0, ignored: false });
  });

  it("go only when the person chose to lose what is nowhere else, as they were shown it", async () => {
    const taskId = await done("[[write made.txt|one]]");
    const copy = await only();
    expect(await remove(copy, false)).toMatchObject({ status: 409, body: { code: "COPY_HOLDS_WORK" } });

    // Something was added after the person looked. What they agreed to was the copy they saw.
    writeFileSync(join(copy.path, "later.txt"), "later\n");
    expect(await remove(copy, true)).toMatchObject({ status: 409, body: { code: "COPY_CHANGED" } });
    expect(readFileSync(join(copy.path, "later.txt"), "utf8")).toBe("later\n");

    expect(await remove(await only(), true)).toMatchObject({ status: 200, body: { removed: true } });
    expect(existsSync(dirname(copy.path))).toBe(false);
    expect(await copies()).toEqual([]);
    expect(git(node.project, "status", "--porcelain")).toBe("");
    expect(git(node.project, "branch", "--list", `clarkcant/task-${taskId}`)).toContain(taskId);
    expect(allRows<{ summary: string }>(node.db, "SELECT summary FROM audit_log WHERE ref = ?", taskId).map(({ summary }) => summary).join("\n"))
      .toMatch(/was removed \(2 files and 0 commits only there\)/u);
    expect(await remove(copy, true)).toMatchObject({ status: 404, body: { code: "COPY_NOT_FOUND" } });

    // Going on from it says so, and starts nothing.
    const next = await node.started("Have Codex carry on", { action: "continue", agent: "codex", instructions: "go on" });
    expect((await node.settled(next)).state).toBe("failed");
    expect(node.fake.notes("codex", "launches")).toHaveLength(1);
  });

  it("go at once when they hold nothing the project does not have", async () => {
    await done("look around");
    expect(await remove(await only(), false)).toMatchObject({ status: 200, body: { removed: true } });
    expect(await copies()).toEqual([]);
  });

  it("are asked about when all they hold is a file Git ignores that no tool makes again", async () => {
    writeFileSync(join(node.project, ".git", "info", "exclude"), "settings.local.json\nbuild/\n");
    await done("[[write settings.local.json|here]] [[write build/out.js|x]]");
    const copy = await only();
    expect(copy.onlyHere).toEqual({ files: 0, commits: 0, ignored: true, ignoredWork: { count: 1, names: ["settings.local.json"] } });
    expect(await remove(copy, false)).toMatchObject({ status: 409, body: { code: "COPY_HOLDS_WORK" } });
    expect(existsSync(join(copy.path, "settings.local.json"))).toBe(true);
    expect((await remove(copy, true)).status).toBe(200);
  });

  it("take their package caches with them, and those of a copy that went some other way are swept", async () => {
    await done("nothing to change");
    const worktrees = join(node.dir, "node", "worktrees");
    const copy = await only();
    const caches = cachesOfCopy(worktrees, copy.copyId);
    mkdirSync(join(caches, "npm"), { recursive: true });
    writeFileSync(join(caches, "npm", "package.tgz"), "x".repeat(5_000));
    // They are part of what removing the copy frees, and no reason to ask.
    const counted = await only();
    expect(counted.bytes).toBeGreaterThanOrEqual(copy.bytes + 5_000);
    const lost = cachesOfCopy(worktrees, "task_agent_gone");
    mkdirSync(lost);
    await sweepCopyCaches(worktrees);
    expect([existsSync(lost), existsSync(caches)]).toEqual([false, true]);
    expect((await remove(counted, false)).status).toBe(200);
    expect(existsSync(caches)).toBe(false);
  });

  it("are the same copies on a node that was given its data folder relative to where it was started", async () => {
    await done("[[write made.txt|one]]");
    const copy = await only();
    const { services } = node;
    const moved = { ...services, runtime: { ...services.runtime, dataDir: relative(process.cwd(), services.runtime.dataDir) } };
    expect((await listKeptCopies(moved)).copies).toEqual([copy]);
    expect(await removeKeptCopy(moved, copy.copyId, { digest: copy.digest, discard: true })).toMatchObject({ ok: true });
    expect(await copies()).toEqual([]);
  });

  it("stay while an agent works in one, and while work that goes on in it waits for an answer", async () => {
    const taskId = await work("[[write made.txt|one]] [[wait on]]");
    await until("the agent works", () => node.fake.reached("codex", "on"));
    const busy = await only();
    expect(busy.inUse).toBe(true);
    expect(await remove(busy, true)).toMatchObject({ status: 409, body: { code: "COPY_IN_USE" } });
    node.fake.release("codex", "on");
    expect((await node.settled(taskId)).state).toBe("succeeded");
    expect((await only()).inUse).toBe(false);

    node.policy([{ effectCategory: "local-write", decision: "ask" }]);
    const next = await node.started("Have Codex carry on", { action: "continue", agent: "codex", instructions: "go on" });
    await until("it waits for the person", () => node.task(next)?.state === "waiting_approval");
    const waited = await only();
    expect(waited.inUse).toBe(true);
    expect(await remove(waited, true)).toMatchObject({ status: 409, body: { code: "COPY_IN_USE" } });
    expect(existsSync(join(waited.path, "made.txt"))).toBe(true);
  });

  it("are opened and removed by nobody but the person, while anyone let in may read which there are", async () => {
    await done("[[write made.txt|one]]");
    const copy = await only();
    for (const surface of MACHINE_SURFACES) {
      const headers = { [MACHINE_SURFACE_HEADER]: surface };
      expect(await remove(copy, true, headers)).toMatchObject({ status: 403, body: { code: "PERSON_ONLY" } });
      expect(await node.request("POST", `/coding-agents/copies/${copy.copyId}/open`, {}, headers)).toMatchObject({ status: 403 });
      expect((await node.request("GET", "/coding-agents/copies", undefined, headers)).status).toBe(200);
    }
    expect(existsSync(join(copy.path, "made.txt"))).toBe(true);
  });

  it("are only what this node made: another folder, a link or a made-up name is neither shown nor touched", async () => {
    const taskId = await done("[[write made.txt|one]]");
    const copy = await only();
    const worktrees = dirname(dirname(copy.path));
    mkdirSync(join(worktrees, "task_other", "mine"), { recursive: true });
    const link = `task_agent_${"a".repeat(64)}`;
    symlinkSync(node.project, join(worktrees, link));
    expect((await copies()).map(({ copyId }) => copyId)).toEqual([taskId]);
    for (const copyId of ["task_other", link, "..", "%2e%2e", `task_agent_${"b".repeat(64)}`]) {
      const answer = await remove({ copyId: copyId as CodingAgentCopy["copyId"], digest: copy.digest }, true);
      expect(answer.status).toBe(404);
    }
    expect(existsSync(join(node.project, "account.ts"))).toBe(true);
    expect(await node.request("POST", `/coding-agents/copies/${taskId}/remove`, { digest: copy.digest })).toMatchObject({ status: 400 });
  });

  it("can still go when their project has gone, and only by choice, because nobody can say what they hold", async () => {
    await done("[[write made.txt|one]]");
    renameSync(node.project, join(node.dir, "projects", "Elsewhere"));
    const copy = await only();
    expect(copy).toMatchObject({ project: "Atlas" });
    expect(copy.onlyHere).toBeUndefined();
    expect(await remove(copy, false)).toMatchObject({ status: 409, body: { code: "COPY_HOLDS_WORK" } });
    expect(existsSync(copy.path)).toBe(true);
    expect(await remove(copy, true)).toMatchObject({ status: 200 });
    expect(existsSync(dirname(copy.path))).toBe(false);
  });

  it("are spoken of when their conversation is deleted, and stay, without what the conversation said about them", async () => {
    await done("[[write made.txt|one]] Tidy up the accounts");
    const said = /One copy of a project that a coding agent worked in stays|1 bản sao dự án mà agent lập trình đã làm việc vẫn ở lại/u;

    // Asked first, the question says it. Not asked, the answer does.
    node.policy([{ effectCategory: "destructive", decision: "ask" }]);
    const asked = await node.request("POST", `/conversations/${conversationId}/delete`, {});
    expect(asked).toMatchObject({ status: 202, body: { deleted: false, decision: { kind: "needs-confirmation", readBack: expect.stringMatching(said) } } });
    const typed = await node.request("POST", "/app-intents", { text: "delete this conversation", source: "chat", conversationId });
    expect(JSON.stringify(typed.body)).toMatch(said);
    node.policy([]);
    const deleted = await node.request("POST", `/conversations/${conversationId}/delete`, {});
    expect(deleted).toMatchObject({ status: 200, body: { deleted: true, readBack: expect.stringMatching(said) } });

    const copy = await only();
    expect(copy).toMatchObject({ project: "Atlas", inUse: false, onlyHere: { files: 1 } });
    expect(copy.goal).toBeUndefined();
    expect(copy.agent).toBeUndefined();
    expect(await remove(copy, true)).toMatchObject({ status: 200 });
  });

  it("say nothing on deletion once they are gone", async () => {
    await done("look around");
    expect(await remove(await only(), false)).toMatchObject({ status: 200 });
    const deleted = await node.request("POST", `/conversations/${conversationId}/delete`, {});
    expect(deleted.status).toBe(200);
    expect((deleted.body as { readBack: string }).readBack).not.toMatch(/coding agent|agent lập trình/u);
  });

  it("are shown in the machine's own file manager, or the person is told that it has none", async () => {
    const taskId = await done("[[write made.txt|one]]");
    const shown: string[] = [];
    const open = (opens: boolean, copyId = taskId) => handleCodingAgentRoutes({
      services: node.services, segments: ["coding-agents", "copies", copyId, "open"],
      request: { method: "POST", path: `/coding-agents/copies/${copyId}/open`, query: {}, headers: {}, body: "" },
      open: (path) => { shown.push(path); return Promise.resolve(opens); },
    });
    expect(await open(true)).toMatchObject({ status: 200, body: { opened: true } });
    expect(shown).toEqual([node.worktree(taskId)]);
    expect(await open(false)).toMatchObject({ status: 409, body: { code: "OPEN_UNAVAILABLE" } });
    expect(await open(true, "task_none")).toMatchObject({ status: 404 });
    expect(shown).toHaveLength(2);
  });
});

describe.skipIf(process.platform === "win32")("showing a folder", () => {
  it("hands the folder over whole, as one argument, and says when nothing opened it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-open-"));
    try {
      const folder = join(dir, "a folder; $(touch ran)");
      const program = join(dir, "opener");
      writeFileSync(program, `#!/bin/sh\nprintf '%s|%s' "$#" "$1" > '${join(dir, "got")}'\n`);
      chmodSync(program, 0o755);
      expect(await openFolder(folder, program)).toBe(true);
      expect(readFileSync(join(dir, "got"), "utf8")).toBe(`1|${folder}`);
      expect(existsSync(join(dir, "ran"))).toBe(false);
      writeFileSync(program, "#!/bin/sh\nexit 4\n");
      expect(await openFolder(folder, program)).toBe(false);
      expect(await openFolder(folder, join(dir, "missing"))).toBe(false);
      expect(basename(folder)).toContain("touch");
    } finally {
      await removeTestDirectory(dir);
    }
  });
});
