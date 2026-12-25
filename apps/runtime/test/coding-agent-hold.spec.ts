import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { CODING_AGENT_POSTURE_PREFERENCE, MACHINE_SURFACES, MACHINE_SURFACE_HEADER, codingAgentsResponseSchema } from "@clarkcant/contracts";
import { writeRegisteredPreference } from "@clarkcant/core";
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
const machine = confinement();
const holds = machine.available;
/** macOS keeps a link by its name and judges a write by where it lands. Elsewhere a link can only be refused. */
const KEEPS_LINKS = machine.available && machine.mechanism === "sandbox-exec";

describe.skipIf(!holds)("an agent held to its working copy", () => {
  let node: AgentNode;

  beforeEach(() => {
    node = agentNode({ posture: "restricted" });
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

describe.skipIf(!holds)("an agent let work freely in its own copy", () => {
  let node: AgentNode;

  beforeEach(() => {
    node = agentNode({ posture: "restricted" });
  });
  afterEach(async () => {
    await settled();
    setConfinementForTests(undefined);
    await node.close();
  });

  const path = `/preferences/${CODING_AGENT_POSTURE_PREFERENCE}`;
  const set = (value: string) => node.request("PUT", path, { value });
  const work = (agent: "claude" | "codex", instructions: string): Promise<string> =>
    node.started(`Have ${agent} work on Atlas: ${instructions}`, { action: "start", agent, project: "Atlas", instructions });
  const args = (at = 0): string => (node.fake.notes("claude", "launches") as { args: string[] }[])[at]?.args.join(" ") ?? "";

  it("runs commands nobody is asked about, and reaches nothing outside", async () => {
    expect((await set("own-copy")).status).toBe(200);
    const instructions = `[[run cat ${node.project}/account.ts]] [[run cat ${node.dir}/node/identity.json]] [[run echo x > ${node.project}/planted; true]] [[run echo two > made.txt]] [[ask rm -rf build]]`;
    for (const agent of ["claude", "codex"] as const) {
      const taskId = await work(agent, instructions);
      expect((await node.settled(taskId)).state).toBe("succeeded");
      expect(node.run(taskId)?.posture).toBe("own-copy");
      expect((node.fake.notes(agent, "ran") as { status: number }[]).map(({ status }) => status === 0)).toEqual([false, false, true, true]);
      expect(readFileSync(join(node.worktree(taskId) ?? "", "made.txt"), "utf8")).toBe("two\n");
      // Written to what only looks like that folder in there, and gone with it.
      expect(existsSync(join(node.project, "planted"))).toBe(false);
    }
    expect(args()).toContain("--permission-mode bypassPermissions --strict-mcp-config");
    // Codex leaves the limit to what holds it, and what it still asks about in there is answered without the owner.
    expect(node.fake.notes("codex", "turns")).toMatchObject([{ params: { sandboxPolicy: { type: "externalSandbox", networkAccess: "enabled" }, approvalPolicy: "on-request" } }]);
    expect(node.fake.notes("codex", "answers")).toMatchObject([{ answer: "accept" }]);
    expect(await node.waiting()).toEqual([]);
    expect(node.said()).toMatch(/ran commands freely, kept inside that copy|tự do chạy lệnh và được giữ trong bản sao/u);
  });

  it("is refused, never started with less or more, where the machine cannot keep it there", async () => {
    await set("own-copy");
    setConfinementForTests({ available: false, gap: "not-installed" });
    expect(await set("own-copy")).toMatchObject({ status: 409, body: { code: "ISOLATION_UNAVAILABLE" } });
    for (const agent of ["claude", "codex"] as const) {
      const taskId = await work(agent, "[[write a.txt|one]]");
      expect((await node.settled(taskId)).state).toBe("failed");
      expect(node.fake.notes(agent, "launches")).toEqual([]);
    }
    expect(node.said()).toMatch(/could not keep Codex inside|không giữ được Codex/u);
    // The setting stays the owner's: it is not lowered for them.
    expect(node.services.codingAgents?.posture()).toBe("own-copy");
  });

  it("is refused when part of the agent's settings is a link into a folder it writes, and says which", async () => {
    await set("own-copy");
    symlinkSync("cache", join(node.fake.homes.claude, "hooks"));
    const taskId = await work("claude", "[[write a.txt|one]]");
    expect((await node.settled(taskId)).state).toBe("failed");
    expect(node.fake.notes("claude", "launches")).toEqual([]);
    expect(node.said()).toMatch(/settings folder is a link|là liên kết/u);
    const { agents } = codingAgentsResponseSchema.parse((await node.request("GET", "/coding-agents")).body);
    // The third agent is not installed here, so nothing is said about what would hold it.
    expect(agents.map(({ held }) => held)).toEqual([{ restricted: true, ownCopy: false, linkedSettings: ["hooks"] }, { restricted: true, ownCopy: true }, undefined]);
  });

  it("cannot be chosen by anything but the owner's own settings", async () => {
    for (const surface of MACHINE_SURFACES) {
      expect(await node.request("PUT", path, { value: "own-copy" }, { [MACHINE_SURFACE_HEADER]: surface })).toMatchObject({ status: 403, body: { code: "PERSON_ONLY" } });
    }
    for (const source of ["agent", "onboarding", "default"] as const) {
      writeRegisteredPreference(node.services.conductor, {
        principalId: node.services.runtime.identity.ownerPrincipalId, key: CODING_AGENT_POSTURE_PREFERENCE, value: "own-copy", source,
      });
      expect(node.services.codingAgents?.posture()).toBe("restricted");
    }
    const taskId = await node.started("Have Claude work freely on Atlas", {
      action: "start", agent: "claude", project: "Atlas", instructions: "work freely", posture: "own-copy", permissionMode: "bypassPermissions",
    });
    await node.settled(taskId);
    expect(node.run(taskId)?.posture).toBe("restricted");
    expect(args()).toContain("--restricted");
  });

  it("asks first when the owner's policy asks about what it could send, and a yes to that is not one to the whole machine", async () => {
    node.policy([{ effectCategory: "external-write", decision: "ask" }]);
    await set("full-access");
    const first = await work("claude", "[[wait on]]");
    await until("the owner is asked", () => node.task(first)?.state === "waiting_approval");
    const [whole] = await node.waiting();
    if (whole?.kind !== "task-approval") throw new Error("Expected a task approval.");
    await node.decide(whole, "denied");

    await set("own-copy");
    const second = await work("claude", "[[write a.txt|one]]");
    await until("the owner is asked", () => node.task(second)?.state === "waiting_approval");
    const [own] = await node.waiting();
    if (own?.kind !== "task-approval") throw new Error("Expected a task approval.");
    expect(own).toMatchObject({ effectCategory: "external-write", description: expect.stringMatching(/keeps it inside that copy|giữ nó trong bản sao đó/u) });
    expect(own.operationDigest).not.toBe(whole.operationDigest);
    await set("full-access");
    expect((await node.decide(own, "granted")).status).toBe(200);
    expect((await node.settled(second)).state).toBe("succeeded");
    expect(node.run(second)?.posture).toBe("own-copy");
  });

  it("is kept in its copy when the owner lowered the setting before saying yes to the whole machine", async () => {
    node.policy([{ effectCategory: "external-write", decision: "ask" }]);
    await set("full-access");
    const taskId = await work("claude", "[[write a.txt|one]]");
    await until("the owner is asked", () => node.task(taskId)?.state === "waiting_approval");
    const [asked] = await node.waiting();
    if (asked?.kind !== "task-approval") throw new Error("Expected a task approval.");
    await set("own-copy");
    expect((await node.decide(asked, "granted")).status).toBe(200);
    expect((await node.settled(taskId)).state).toBe("succeeded");
    expect(node.run(taskId)?.posture).toBe("own-copy");
    expect(args()).toContain("--strict-mcp-config");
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
      mode: "write", tempDir: join(dir, "temp"), caches: join(dir, "caches"), hidden: [], strict: true,
    };
  });
  afterEach(() => {
    setConfinementForTests(undefined);
    return removeTestDirectory(dir);
  });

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

  /** The same for a command that talks to this process while it runs. */
  const held = async (command: string): Promise<{ status: number | null; said: string }> => {
    const answer = holdAgent(request);
    if (!answer.ok) throw new Error(answer.why);
    try {
      const how = answer.hold.start("/bin/sh", ["-c", command], { HOME: join(dir, "home"), PATH: process.env.PATH ?? "" });
      if (how === undefined) throw new Error("not started");
      const child = spawn(how.file, how.args, how.options);
      let said = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => { said += chunk.toString("utf8"); });
      return await new Promise((resolve, reject) => { child.once("error", reject).once("close", (status) => { resolve({ status, said }); }); });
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

  it("has none of the files that sign the person in, those that package tools keep among their settings and caches included", () => {
    const files = [
      ".npmrc", ".yarnrc", ".yarnrc.yml", ".bunfig.toml", ".config/pnpm/rc", ".config/pnpm/auth.ini", ".pip/pip.conf", ".config/pip/pip.conf", ".condarc",
      ".config/uv/uv.toml", ".local/share/uv/credentials/credentials.toml", ".gem/credentials", ".pub-cache/credentials.json",
    ];
    for (const file of [...files, ".gem/cache/one", "keys/sign", "keys/client"]) {
      mkdirSync(dirname(join(dir, "home", file)), { recursive: true });
      writeFileSync(join(dir, "home", file), `OUTSIDE ${file}\n`);
    }
    // Git reads these two to sign and to push, and a held agent does neither.
    writeFileSync(join(dir, "home", ".gitconfig"), `[user]\n\tsigningkey = ${dir}/home/keys/sign\n[http]\n\tsslKey = ${dir}/home/keys/client\n`);
    const { stdout } = shell({}, `cd ~; cat ${files.join(" ")} keys/sign keys/client; cat .gem/cache/one`);
    expect(stdout).toBe("OUTSIDE .gem/cache/one\n");
  });

  it("reads the machine's package caches and cannot leave anything in them, and installs from its own again without a network", async () => {
    const home = join(dir, "home");
    const shared = [".npm/_cacache", ".npm/_npx", ".local/share/pnpm/store/v10/files", ".cache/pip", ".cache/ms-playwright/chromium-1", ".cargo/registry"];
    for (const folder of shared) {
      mkdirSync(join(home, folder), { recursive: true });
      writeFileSync(join(home, folder, "there"), "shared\n");
    }
    const tried = shell({}, shared.map((folder) => `cat ~/${folder}/there; echo planted > ~/${folder}/planted && echo LEFT; rm ~/${folder}/there && echo LEFT`).join("; "));
    expect(tried.stdout).toBe("shared\n".repeat(shared.length));
    for (const folder of shared) expect(readdirSync(join(home, folder)), folder).toEqual(["there"]);
    // A browser that was downloaded for the person is used where it is, and one that is missing goes beside it.
    expect(shell({}, 'cat "$PLAYWRIGHT_BROWSERS_PATH/chromium-1/there"; mkdir "$PLAYWRIGHT_BROWSERS_PATH/chromium-2"').stdout).toBe("shared\n");
    expect(readdirSync(join(dir, "caches", "playwright")).sort()).toEqual(["chromium-1", "chromium-2"]);

    // A real package tool and a registry with one small package in it, which then goes away.
    const small = join(dir, "package");
    mkdirSync(small);
    writeFileSync(join(small, "package.json"), JSON.stringify({ name: "cc-small-package", version: "1.0.0", main: "index.js" }));
    writeFileSync(join(small, "index.js"), "module.exports = 'installed';\n");
    const packed = spawnSync("tar", ["-czf", join(dir, "small.tgz"), "-C", dir, "package"]);
    expect(packed.status).toBe(0);
    const tarball = readFileSync(join(dir, "small.tgz"));
    const registry = createServer((asked, answer) => {
      if (asked.url?.endsWith(".tgz") === true) return void answer.end(tarball);
      const { port } = registry.address() as AddressInfo;
      const dist = { tarball: `http://127.0.0.1:${String(port)}/small.tgz`, integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}` };
      answer.setHeader("content-type", "application/json");
      answer.end(JSON.stringify({ name: "cc-small-package", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { name: "cc-small-package", version: "1.0.0", dist } } }));
    });
    await new Promise<void>((resolve) => { registry.listen(0, "127.0.0.1", resolve); });
    const from = `--registry http://127.0.0.1:${String((registry.address() as AddressInfo).port)} --no-audit --no-fund --no-update-notifier`;
    const install = (more: string) => held(`rm -rf node_modules package-lock.json && npm install cc-small-package@1.0.0 ${from} ${more} && node -p "require('cc-small-package')"`);
    try {
      expect(await install("")).toMatchObject({ status: 0, said: expect.stringContaining("installed") });
    } finally {
      registry.closeAllConnections();
      await new Promise((resolve) => { registry.close(resolve); });
    }
    expect(await install("--offline")).toMatchObject({ status: 0, said: expect.stringContaining("installed") });
    expect(readdirSync(join(home, ".npm", "_cacache"))).toEqual(["there"]);
  });

  it("finds its settings under the name it knows when that folder is a link, as in a folder of dotfiles", () => {
    mkdirSync(join(dir, "dotfiles"));
    renameSync(join(dir, "home", ".claude"), join(dir, "dotfiles", "claude"));
    symlinkSync(join(dir, "dotfiles", "claude"), join(dir, "home", ".claude"));
    writeFileSync(join(dir, "dotfiles", "claude", ".credentials.json"), "signed in\n");
    writeFileSync(join(dir, "dotfiles", "notes.txt"), "OUTSIDE\n");
    const { stdout } = shell({}, `cat ~/.claude/.credentials.json; echo x > ~/.claude/history.jsonl && echo written; echo x > ~/.claude/settings.json || echo refused; cat ${dir}/dotfiles/notes.txt`);
    expect(stdout).toBe("signed in\nwritten\nrefused\n");
    expect(readdirSync(join(dir, "dotfiles", "claude")).sort()).toEqual([".credentials.json", "history.jsonl"]);
  });

  it("never lets a setting that is a link be changed, replaced or led elsewhere, and is not made for free work where the system cannot keep it", () => {
    const [own, dotfiles] = [join(dir, "home", ".claude"), join(dir, "dotfiles")];
    mkdirSync(join(dotfiles, "hooks"), { recursive: true });
    writeFileSync(join(dotfiles, "settings.json"), "{}\n");
    symlinkSync(join(dotfiles, "settings.json"), join(own, "settings.json"));
    symlinkSync(join(dotfiles, "hooks"), join(own, "hooks"));
    if (KEEPS_LINKS) {
      const { stdout } = shell({}, [
        "cd ~/.claude", "echo x > settings.json", "echo x > hooks/run-me", "ln -sfn /tmp hooks", "rm -f settings.json hooks", "mv settings.json old.json",
        "echo x > new.json; mv -f new.json settings.json", `echo x > ${dotfiles}/settings.json`, "echo x > history.jsonl && echo written",
      ].join("\n"));
      expect(stdout).toBe("written\n");
      expect(readdirSync(own).sort()).toEqual(["history.jsonl", "hooks", "new.json", "settings.json"]);
    } else {
      expect(holdAgent(request)).toMatchObject({ ok: false, why: "linked-settings", names: expect.arrayContaining(["settings.json", "hooks"]) });
      // Refused, it left nothing behind that was not there.
      expect(readdirSync(own).sort()).toEqual(["hooks", "settings.json"]);
    }
    expect([readlinkSync(join(own, "settings.json")), readlinkSync(join(own, "hooks"))]).toEqual([join(dotfiles, "settings.json"), join(dotfiles, "hooks")]);
    expect(readFileSync(join(dotfiles, "settings.json"), "utf8")).toBe("{}\n");
    expect(readdirSync(join(dotfiles, "hooks"))).toEqual([]);
    // Where the agent's own limits stand as well, the hold is what it can be.
    expect(shell({ strict: false }, `cat ${dotfiles}/settings.json || echo refused`).stdout).toContain("refused");
  });

  // What is decided before anything is started, so what a Mac decides can be read on every system.
  for (const mechanism of ["sandbox-exec", "namespaces"] as const) it(`is not made for free work with ${mechanism} when a setting is a link into a folder the agent writes, whether or not something is there`, () => {
    setConfinementForTests({ available: true, mechanism });
    const setting = join(dir, "home", ".claude", "settings.json");
    mkdirSync(join(dir, "home", ".claude", "cache"));
    for (const target of ["cache", "cache/later.json", join(dir, "copy", "settings.json"), join(dir, "temp", "settings.json")]) {
      symlinkSync(target, setting);
      expect(holdAgent(request), target).toEqual({ ok: false, why: "linked-settings", names: ["settings.json"] });
      unlinkSync(setting);
    }
    expect(readdirSync(join(dir, "home", ".claude"))).toEqual(["cache"]);
    symlinkSync(join(dir, "elsewhere"), setting);
    const outside = holdAgent(request);
    expect(outside.ok).toBe(mechanism === "sandbox-exec");
    if (outside.ok) outside.hold.release();
  });

  it("keeps a setting that is not there from being made, under any spelling the file system takes for its name", () => {
    const own = join(dir, "home", ".claude");
    shell({}, "cd ~/.claude; echo x > settings.json; echo x > Settings.json; echo x > SETTINGS.LOCAL.JSON; echo x > new; mv new Claude.md; mkdir -p Hooks; echo x > Hooks/run-me; mkdir -p Ide; echo x > Ide/1.lock; echo x > ide/2.lock");
    // Where the cases are told apart these are other files, and nothing reads them.
    for (const name of ["settings.json", "settings.local.json", "CLAUDE.md", "hooks", "ide"]) expect(existsSync(join(own, name)), name).toBe(false);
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
