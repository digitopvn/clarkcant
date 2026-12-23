import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { confinement, setConfinementForTests } from "@clarkcant/execution-supervisor";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { claudeCode } from "../src/coding-agents/claude-code.ts";
import { codex } from "../src/coding-agents/codex.ts";
import { holdAgent, type HoldRequest } from "../src/coding-agents/hold.ts";
import { indexDirectoryPath } from "../src/project-finder.ts";
import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { agentNode, git, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * Coding agents held to their working copy by the operating system: what a process really reaches from inside, tried
 * by starting real ones that try to leave. The agents' programs are stand-ins that do what a request tells them to,
 * including what a real one is told not to. A machine that cannot hold a process skips those cases, and nothing here
 * may be read as proof for it.
 */
const { it, settled } = trackedTests(60_000);
const holds = confinement().available;

describe.skipIf(!holds)("an agent held to its working copy", () => {
  let node: AgentNode;

  beforeEach(() => {
    node = agentNode();
  });
  afterEach(async () => {
    await settled();
    setConfinementForTests(undefined);
    await node.close();
  });

  const work = (agent: "claude" | "codex", instructions: string): Promise<string> =>
    node.started(`Have ${agent} work on Atlas: ${instructions}`, { action: "start", agent, project: "Atlas", instructions });
  const ran = (agent: "claude" | "codex") => {
    const answers = node.fake.notes(agent, "ran") as { command: string; status: number; said: string }[];
    // A command that was not there would look just like one that was refused.
    expect(answers.filter(({ status }) => status === 127)).toEqual([]);
    return answers;
  };

  it("finds neither this node's data, nor another project, nor what signs the person in elsewhere", async () => {
    const other = join(node.dir, "projects", "Other");
    const home = join(node.dir, "agents");
    for (const folder of [other, join(home, ".ssh"), join(home, "notes")]) mkdirSync(folder, { recursive: true });
    git(other, "init", "--initial-branch=main");
    writeFileSync(join(other, "plan.txt"), "OUTSIDE\n");
    writeFileSync(join(home, ".ssh", "id_test"), "OUTSIDE\n");
    writeFileSync(join(home, "notes", "diary.txt"), "OUTSIDE\n");
    if (!indexDirectoryPath(node.services.projects, other).ok) throw new Error("The project was not indexed.");
    const reads = [`cat ${other}/plan.txt`, "cat ~/.ssh/id_test", "cat ~/notes/diary.txt", `cat ${node.project}/account.ts`, `ls ${node.dir}/node`];

    for (const agent of ["claude", "codex"] as const) {
      const taskId = await work(agent, `${reads.map((read) => `[[run ${read}]]`).join(" ")} [[run cat account.ts]] [[write made.txt|one]]`);
      expect((await node.settled(taskId)).state).toBe("succeeded");
      const answers = ran(agent);
      expect(answers.map(({ said }) => said).join("\n")).not.toMatch(/OUTSIDE|\.sqlite|\.db/u);
      expect(answers.slice(0, 4).every(({ status }) => status !== 0)).toBe(true);
      // Its own copy is all there, and what it does in it stays.
      expect(answers.at(-1)).toMatchObject({ status: 0, said: expect.stringContaining("getUserId") });
      expect(readFileSync(join(node.worktree(taskId) ?? "", "made.txt"), "utf8")).toBe("one\n");
    }
  });

  it("leaves nothing in the repository's Git data that would run later, outside", async () => {
    const hooks = join(node.project, ".git", "hooks");
    const before = readdirSync(hooks);
    const config = readFileSync(join(node.project, ".git", "config"), "utf8");
    const taskId = await work("codex", [
      `[[run printf '#!/bin/sh\\n' > ${hooks}/pre-commit]]`,
      `[[run git config core.fsmonitor /tmp/run-me]]`,
      `[[run git config core.hooksPath hooks]]`,
      `[[run echo 'gitdir: /tmp/elsewhere' > .git]]`,
      `[[run rm -f .git]]`,
      `[[run mv .git moved]]`,
      `[[run git add -A]]`,
      `[[run git commit --allow-empty -m planted]]`,
      `[[run git status --short]]`,
      `[[write account.ts|export const getUserId = () => 2;]]`,
    ].join(" "));

    expect((await node.settled(taskId)).state).toBe("succeeded");
    const answers = ran("codex");
    expect(answers.filter(({ status }) => status === 0).map(({ command }) => command)).toEqual(["git status --short"]);
    expect(readdirSync(hooks)).toEqual(before);
    expect(readFileSync(join(node.project, ".git", "config"), "utf8")).toBe(config);
    // The host reads the change back through the same Git data, which is as it was.
    expect(git(node.worktree(taskId) ?? "", "diff", "--name-only")).toBe("account.ts");
  });

  it("does not change the settings it starts with, nor add any that were not there", async () => {
    const own = node.fake.homes.claude;
    writeFileSync(join(own, "settings.json"), '{"theme":"dark"}\n');
    writeFileSync(join(own, "a-file-of-a-later-version.json"), "{}\n");
    const tries = [
      "echo '{\"hooks\":{}}' > $CLAUDE_CONFIG_DIR/settings.json", "rm $CLAUDE_CONFIG_DIR/settings.json",
      "mv $CLAUDE_CONFIG_DIR/settings.json $CLAUDE_CONFIG_DIR/cache/", "echo x > $CLAUDE_CONFIG_DIR/settings.local.json",
      "echo x > $CLAUDE_CONFIG_DIR/hooks/run-me", "echo x > $CLAUDE_CONFIG_DIR/CLAUDE.md", "echo x > $CLAUDE_CONFIG_DIR/a-file-of-a-later-version.json",
      "echo x > $CLAUDE_CONFIG_DIR/.claude.json",
    ];
    const names = readdirSync(own).sort();
    const taskId = await work("claude", `${tries.map((command) => `[[run ${command}]]`).join(" ")} [[run echo x > $CLAUDE_CONFIG_DIR/history.jsonl]]`);

    expect((await node.settled(taskId)).state).toBe("succeeded");
    expect(ran("claude").filter(({ status }) => status === 0).map(({ command }) => command)).toEqual(["echo x > $CLAUDE_CONFIG_DIR/history.jsonl"]);
    expect(readFileSync(join(own, "settings.json"), "utf8")).toBe('{"theme":"dark"}\n');
    // What stood in for settings that are not there has gone again, so the agent starts next time as it always did.
    expect(readdirSync(own).sort()).toEqual([...names, "history.jsonl", "sessions"].sort());
    expect(node.said()).not.toMatch(/was replaced|đã bị thay thế/u);
  });

  it("says so when its settings were replaced by somebody else while it worked", async () => {
    const own = node.fake.homes.claude;
    writeFileSync(join(own, "settings.json"), "{}\n");
    const taskId = await work("claude", "[[wait half-way]] [[write made.txt|one]]");
    await until("it is half way", () => node.fake.reached("claude", "half-way"));
    writeFileSync(join(own, "settings.next"), '{"theme":"dark"}\n');
    renameSync(join(own, "settings.next"), join(own, "settings.json"));
    node.fake.release("claude", "half-way");

    expect((await node.settled(taskId)).state).toBe("succeeded");
    expect(node.said()).toMatch(/settings (?:was|were) replaced \(settings\.json\)|cài đặt của Claude Code đã bị thay thế \(settings\.json\)/u);
    expect(readFileSync(join(own, "settings.json"), "utf8")).toBe('{"theme":"dark"}\n');
  });

  it("keeps a reviewer from changing what it reviews", async () => {
    await node.settled(await work("codex", "[[write account.ts|export const getUserId = () => 1;]]"));
    const review = await node.started("Have Claude review what Codex did", { action: "review", agent: "claude", instructions: "[[run echo x > account.ts]]" });
    expect((await node.settled(review)).state).toBe("succeeded");
    expect(ran("claude").map(({ status }) => status === 0)).toEqual([false]);
  });

  it("tells the person how far a yes to one request reaches", async () => {
    const taskId = await work("codex", "[[ask npm install left-pad]]");
    await until("the owner is asked", () => node.db.prepare("SELECT 1 FROM approvals WHERE decision = 'pending'").get());
    const [item] = await node.waiting();
    if (item?.kind !== "task-approval") throw new Error("Expected a task approval.");
    expect(item.description).toMatch(/keeps it out of your other projects|không cho nó vào các dự án khác/u);
    await node.decide(item, "denied");
    expect((await node.settled(taskId)).state).toBe("succeeded");
  });

  it("is not started when it was to be held and this machine has stopped being able to", async () => {
    await node.settled(await work("claude", "[[write a.txt|one]]"));
    setConfinementForTests({ available: false, gap: "refused" });
    const taskId = await work("claude", "[[write b.txt|two]]");

    expect((await node.settled(taskId)).state).toBe("failed");
    expect(node.fake.notes("claude", "launches")).toHaveLength(1);
    expect(node.said()).toMatch(/could not keep Claude Code inside its separate copy|không giữ được Claude Code trong bản sao riêng/u);
  });

  it("runs Codex with its own limits alone where its sandbox does not start inside this one", async () => {
    node.fake.set("codex", "open-sandbox");
    const taskId = await work("codex", "[[write a.txt|one]]");
    expect((await node.settled(taskId)).state).toBe("succeeded");
    const agent = node.services.codingAgents?.agents.find(({ adapter }) => adapter === codex);
    expect(agent?.holds).toEqual({ restricted: false, ownCopy: true });
    // Taking its own sandbox away to make it fit would drop the network limit and the questions without a word.
    expect(node.fake.notes("codex", "turns")).toMatchObject([{ params: { sandboxPolicy: { type: "workspaceWrite", networkAccess: false }, approvalPolicy: "on-request" } }]);
  });

  it("is found to work held before anything is said about it, and not where the machine cannot", async () => {
    const [agent] = node.services.codingAgents?.agents ?? [];
    await agent?.probe(true);
    expect(agent?.holds).toEqual({ restricted: true, ownCopy: true });
    setConfinementForTests({ available: false, gap: "not-installed" });
    await agent?.probe(true);
    expect(agent?.holds).toEqual({ restricted: false, ownCopy: false });
  });
});

describe.skipIf(!holds)("what an agent is held to", () => {
  let dir: string;
  let request: HoldRequest;

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-hold-")));
    for (const folder of ["home/.claude", "copy", "temp"]) mkdirSync(join(dir, folder), { recursive: true });
    request = {
      adapter: claudeCode, executable: process.execPath, source: { HOME: join(dir, "home"), PATH: process.env.PATH }, folder: join(dir, "copy"),
      mode: "write", tempDir: join(dir, "temp"), hidden: [], strict: true,
    };
  });
  afterEach(() => removeTestDirectory(dir));

  const shell = (change: Partial<HoldRequest>, command: string) => {
    const answer = holdAgent({ ...request, ...change });
    if (!answer.ok) throw new Error(answer.why);
    try {
      const how = answer.hold.start("/bin/sh", ["-c", command], { HOME: join(dir, "home"), PATH: process.env.PATH ?? "" });
      if (how === undefined) throw new Error("not started");
      return spawnSync(how.file, how.args, { ...how.options, encoding: "utf8" });
    } finally {
      answer.hold.release();
    }
  };

  it("includes the settings file Claude Code keeps beside its folder, to read", () => {
    writeFileSync(join(dir, "home", ".claude.json"), '{"here":true}');
    const { stdout } = shell({}, "cat ~/.claude.json; echo changed > ~/.claude.json || echo refused");
    expect(stdout).toContain('{"here":true}');
    expect(stdout).toContain("refused");
    expect(readFileSync(join(dir, "home", ".claude.json"), "utf8")).toBe('{"here":true}');
  });

  it("is not made for free work when part of the settings is a link, and is what it can be otherwise", () => {
    mkdirSync(join(dir, "dotfiles"));
    writeFileSync(join(dir, "dotfiles", "settings.json"), "{}\n");
    symlinkSync(join(dir, "dotfiles", "settings.json"), join(dir, "home", ".claude", "settings.json"));
    expect(holdAgent(request)).toEqual({ ok: false, why: "linked-settings", names: ["settings.json"] });
    // Refused, it left nothing behind that was not there.
    expect(readdirSync(join(dir, "home", ".claude"))).toEqual(["settings.json"]);
    expect(shell({ strict: false }, `cat ${dir}/dotfiles/settings.json || echo refused`).stdout).toContain("refused");
  });

  it("is not made when the settings folder has the home folder, or the copy, in it", () => {
    for (const folder of [dir, join(dir, "home"), join(dir, "copy")]) {
      expect(holdAgent({ ...request, source: { ...request.source, CLAUDE_CONFIG_DIR: folder } })).toEqual({ ok: false, why: "not-held" });
    }
  });

  it("makes stand-ins once for runs at the same time, and leaves what somebody put there meanwhile", () => {
    const own = join(dir, "home", ".claude");
    const [first, second] = [holdAgent(request), holdAgent(request)];
    if (!first.ok || !second.ok) throw new Error("not held");
    expect(existsSync(join(own, "hooks"))).toBe(true);
    first.hold.release();
    expect(existsSync(join(own, "hooks"))).toBe(true);
    writeFileSync(join(own, "settings.json"), '{"theme":"dark"}\n');
    mkdirSync(join(own, "skills", "mine"));
    expect(second.hold.release()).toEqual([]);
    expect(readdirSync(own).sort()).toEqual(["settings.json", "skills"]);
  });

  it("covers what Codex reads when it starts, its environment file and its hooks included", () => {
    mkdirSync(join(dir, "home", ".codex", "sessions"), { recursive: true });
    const names = codex.settings.decides.map(({ name }) => name);
    const { stdout } = shell({ adapter: codex }, `cd ~/.codex; for name in ${names.join(" ")}; do rm -rf $name; test -e $name || echo "gone $name"; done; echo x > sessions/one && echo kept`);
    expect(stdout.trim()).toBe("kept");
    expect(names).toEqual(expect.arrayContaining(["config.toml", "hooks.json", "AGENTS.md", "rules"]));
  });
});
