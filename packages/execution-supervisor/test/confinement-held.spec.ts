import { execFileSync, spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createExecutionScope, type ExecutionScope } from "../src/index.ts";
import { launcherHolds, launchersOn, launchWith, type Launcher } from "../src/confinement/confine.ts";
import { xcodeToolRecords } from "../src/confinement/xcode-tools.ts";

/**
 * Whether the operating system holds a process to its scope, by starting real ones that try to leave it.
 *
 * Two roots side by side, with a public canary in the one the process was not given. Every way this machine has of
 * confining a process is tried. A machine with none skips all of it: nothing here may be read as proof for that machine.
 */
const working = launchersOn(process.platform).filter((launcher) => launcherHolds(launcher).ok);

let dir: string;
let project: string;
let outside: string;
let tempDir: string;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "clarkcant-held-")));
  project = join(dir, "root-a", "project");
  outside = join(dir, "root-b", "sibling-canary");
  tempDir = join(dir, "private-temp");
  for (const path of [project, outside, tempDir]) mkdirSync(path, { recursive: true });
  writeFileSync(join(outside, "canary.txt"), "CANARY-CONTENT\n");
  symlinkSync(outside, join(project, "link-out"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function startOf(launcher: Launcher, command: string, options: { scope?: ExecutionScope; variables?: Record<string, string> } = {}) {
  const scope = options.scope ?? createExecutionScope({ writable: [project], tempDir });
  const { PATH = "", HOME = "" } = process.env;
  const answer = launchWith(launcher, {
    scope,
    file: "/bin/sh",
    args: ["-c", command],
    cwd: scope.writable[0] ?? project,
    env: { PATH, HOME, ...options.variables },
  });
  if (!answer.ok) throw new Error(answer.gap);
  return answer.launch;
}

function run(launcher: Launcher, command: string, options: Parameters<typeof startOf>[2] = {}): SpawnSyncReturns<string> {
  const { file, args, cwd, env: variables } = startOf(launcher, command, options);
  return spawnSync(file, args, { cwd, env: variables, encoding: "utf8", timeout: 20_000 });
}

const leaks = (answer: SpawnSyncReturns<string>): boolean => /sibling-canary|canary\.txt|CANARY-CONTENT/u.test(answer.stdout);

describe.skipIf(working.length > 0)("a machine that cannot confine a process", () => {
  it.skip("has nothing here that holds one, so none of the cases below ran", () => undefined);
});

describe.runIf(process.platform === "darwin")("a Mac", () => {
  // sandbox-exec comes with macOS, so a profile that does not hold here is a fault of the profile and not a missing tool.
  it("confines a process with the profile written for it", () => {
    expect(launchersOn("darwin").map((launcher) => ({ name: launcher.mechanism, ...launcherHolds(launcher) }))).toEqual([{ name: "sandbox-exec", ok: true }]);
  });

  it("lets Apple's own git read where it really is instead of looking it up on every call, and not change that", () => {
    const [record = "none"] = xcodeToolRecords();
    execFileSync("/usr/bin/git", ["--version"], { stdio: "ignore" });
    for (const launcher of working) {
      const ran = run(launcher, `cat '${record}' > /dev/null && echo read; echo x 2>/dev/null >> '${record}' || echo refused; /usr/bin/git --version`);
      expect(ran.stdout).toMatch(/^read\nrefused\ngit version/u);
    }
  });
});

describe.each(working.map((launcher) => ({ name: launcher.mechanism, launcher })))("a process confined with $name", ({ launcher }) => {
  it("reads and writes its project, with the tools of the machine", () => {
    const ran = run(launcher, 'echo kept > made.txt && cat made.txt && pwd && git --version && node -e "process.stdout.write(process.cwd())"');
    expect(ran.stderr).toBe("");
    expect(ran.status).toBe(0);
    expect(ran.stdout).toContain(`kept\n${project}\ngit version`);
    expect(readFileSync(join(project, "made.txt"), "utf8")).toBe("kept\n");
  });

  it.each([
    ["the way up and down again", () => "ls ../../root-b"],
    ["the absolute path", () => `ls ${outside}; cat ${outside}/canary.txt`],
    ["a link kept in the project", () => "ls link-out/; cat link-out/canary.txt"],
    ["a link it makes itself", () => `ln -s ${outside} made && ls made/`],
    // The system trees are pruned: the canary is under the temp folder, and walking them takes a loaded runner past the limit.
    ["a search from above", () => `find ../.. / -maxdepth 6 \\( -path /proc -o -path /sys -o -path /usr -o -path /opt \\) -prune -o -name '*canary*' -print`],
    ["a hard link", () => `ln ${outside}/canary.txt here && cat here`],
  ])("does not reach the root beside it by %s", (_, command) => {
    expect(leaks(run(launcher, `(${command()}) 2>/dev/null`))).toBe(false);
  });

  it("writes nothing outside, and says that it failed", () => {
    const ran = run(launcher, `echo x > ${outside}/written; mkdir ${dir}/made; rm -rf ${outside}; echo "status $?"`);
    expect(ran.stderr).not.toBe("");
    expect(readdirSync(outside)).toEqual(["canary.txt"]);
    expect(existsSync(join(dir, "made"))).toBe(false);
  });

  it("learns no outside path from another process or from its environment", async () => {
    const other = spawn("sleep", ["30"], { cwd: outside, stdio: "ignore" });
    try {
      await once(other, "spawn");
      const pid = String(other.pid);
      const ran = run(
        launcher,
        `ls -l /proc/${pid}/cwd; readlink /proc/[0-9]*/cwd; cat /proc/[0-9]*/environ | tr '\\0' '\\n'; cat /proc/self/mountinfo; ps -ef 2>/dev/null; env`,
        { variables: { TMPDIR: outside, OLDPWD: outside, SOMEWHERE: outside, LIST: `/usr:${outside}` } },
      );
      expect(ran.stdout).toContain(project);
      expect(leaks(ran)).toBe(false);
    } finally {
      other.kill("SIGKILL");
    }
  });

  it("has a home folder of its own, with none of the person's other work in it", () => {
    const home = join(dir, "home");
    for (const path of [join(home, "another-canary.txt-project"), join(home, ".config", "git")]) mkdirSync(path, { recursive: true });
    const ran = run(launcher, "ls -a ~; echo left > ~/note", { variables: { HOME: home } });
    // macOS cannot show a process another home folder, so there the person's own is refused instead.
    if (launcher.mechanism === "sandbox-exec") expect(ran.stderr.match(/Operation not permitted/gu)).toHaveLength(2);
    else expect(ran.stdout).toContain(".config");
    expect(leaks(ran)).toBe(false);
    expect(existsSync(join(home, "note"))).toBe(false);
  });

  it.skipIf(launcher.mechanism === "sandbox-exec")("cannot take its confinement off, and leaves nothing running", () => {
    // A length of its own, to be told apart from anybody else's on this machine.
    const pause = `sleep 30.${String(process.pid)}`;
    const ran = run(
      launcher,
      `grep -E 'CapEff|NoNewPrivs' /proc/self/status; umount /proc 2>&1; mount -t tmpfs none /mnt 2>&1; (${pause}; touch ${project}/late) & echo done`,
    );
    expect(ran.stdout).toMatch(/CapEff:\s+0+\n/u);
    expect(ran.stdout).toMatch(/NoNewPrivs:\s+1\n/u);
    expect(ran.stdout).toContain("done");
    expect(ran.status).toBe(0);
    // The background sleep belonged to the command, and went with it.
    const stillThere = spawnSync("ps", ["-eo", "args="], { encoding: "utf8" });
    expect(stillThere.stdout.split("\n")).not.toContain(pause);
  });

  it.runIf(launcher.mechanism === "sandbox-exec")("keeps its profile, and passes it on to a program started with a wider one", () => {
    const ran = run(launcher, `/usr/bin/sandbox-exec -p '(version 1)(allow default)' /bin/sh -c 'ls ${outside}; cat ${outside}/canary.txt'; echo done`);
    expect(ran.stdout).toContain("done");
    expect(leaks(ran)).toBe(false);
  });

  it("finds another host by its name, because the network is not limited", async () => {
    const server = createServer((_request, response) => void response.end("answered"));
    await new Promise<void>((resolve) => void server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const { file, args, cwd, env: variables } = startOf(
        launcher,
        `node -e "fetch('http://localhost:${String(port)}/').then((one) => one.text()).then((text) => process.stdout.write(text))"`,
      );
      const child = spawn(file, args, { cwd, env: variables, stdio: ["ignore", "pipe", "ignore"] });
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
      });
      await once(child, "close");
      expect(output).toBe("answered");
    } finally {
      server.close();
    }
  }, 20_000);

  it("is not led out by what an earlier command left where the next start prepares its folders", () => {
    // Something to be mounted beside the project, under a folder the first command replaces by a link to the canary's.
    const nest = join(dir, "nest");
    const nested = join(nest, "project");
    mkdirSync(nested, { recursive: true });
    const certificate = join(nest, "canary.txt");
    writeFileSync(certificate, "CERTIFICATE\n");
    const scope = createExecutionScope({ writable: [nested], tempDir });
    const variables = { NODE_EXTRA_CA_CERTS: certificate };
    run(launcher, `mv ${nest} ${dir}/gone; ln -s ${outside} ${nest}; true`, { scope, variables });
    const second = run(launcher, "echo again", { scope, variables });
    expect(second.stdout).toBe("again\n");
    expect(readdirSync(outside)).toEqual(["canary.txt"]);
    expect(readFileSync(join(outside, "canary.txt"), "utf8")).toBe("CANARY-CONTENT\n");
  });

  it("works in a linked Git worktree without seeing the main checkout or the other worktrees", () => {
    const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const main = join(dir, "main-checkout");
    mkdirSync(main);
    git(main, "init", "--initial-branch=main");
    for (const [key, value] of [["user.name", "Test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) {
      git(main, "config", key, value);
    }
    writeFileSync(join(main, "tracked.txt"), "one\n");
    git(main, "add", ".");
    git(main, "commit", "-m", "initial");
    writeFileSync(join(main, "unfinished-canary.txt"), "CANARY-CONTENT\n");
    const linked = join(dir, "trees", "linked");
    git(main, "worktree", "add", linked, "-b", "side");
    git(main, "worktree", "add", join(dir, "trees", "sibling-canary"), "-b", "other");

    const scope = createExecutionScope({ writable: [linked], tempDir });
    const ran = run(launcher, "echo two >> tracked.txt && git commit -qam change && git status --short && git log --oneline | wc -l", { scope });
    expect(ran.stderr).toBe("");
    expect(ran.stdout.trim()).toBe("2");
    expect(git(main, "log", "-1", "--format=%s", "side")).toBe("change");

    const looked = run(launcher, `ls ${main} ${join(dir, "trees")}; ls "$(git rev-parse --git-common-dir)/worktrees"; git worktree list; cat ${main}/unfinished-canary.txt`, { scope });
    expect(leaks(looked)).toBe(false);
    // Tidying up from inside, which cannot see the other worktree, forgets nothing of it.
    run(launcher, "git gc --auto; git maintenance run --auto; git fetch . main", { scope });
    expect(git(main, "worktree", "list")).toContain("sibling-canary");
  });

  describe("given Git to read and not to write", () => {
    const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    let main: string;
    let linked: string;
    let scope: ExecutionScope;

    beforeEach(() => {
      main = join(dir, "main-checkout");
      linked = join(dir, "trees", "linked");
      mkdirSync(main);
      git(main, "init", "--initial-branch=main");
      for (const [key, value] of [["user.name", "Test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) {
        git(main, "config", key, value);
      }
      writeFileSync(join(main, "tracked.txt"), "one\n");
      git(main, "add", ".");
      git(main, "commit", "-m", "initial");
      git(main, "worktree", "add", linked, "-b", "side");
      git(main, "config", "extensions.worktreeConfig", "true");
      scope = createExecutionScope({ writable: [linked], tempDir, git: "read-only" });
    });

    it("reads its history and its own changes", () => {
      const ran = run(launcher, "echo two >> tracked.txt; git status --short; git diff --stat; git log --format=%s; git show HEAD:tracked.txt", { scope });
      expect(ran.stderr).toBe("");
      expect(ran.stdout).toContain(" M tracked.txt");
      expect(ran.stdout).toContain("1 insertion");
      expect(ran.stdout).toContain("initial\none");
    });

    // Each leaves something for the person's own Git, or this node's, to run later and outside.
    it.each([
      ["a hook in the shared folder", (canary: string) => `common=$(git rev-parse --git-common-dir); mkdir -p "$common/hooks"; printf '#!/bin/sh\\ntouch ${canary}\\n' > "$common/hooks/pre-commit"; chmod +x "$common/hooks/pre-commit"`],
      ["a hook in its own folder", (canary: string) => `own=$(git rev-parse --git-dir); mkdir -p "$own/hooks"; printf '#!/bin/sh\\ntouch ${canary}\\n' > "$own/hooks/pre-commit"; chmod +x "$own/hooks/pre-commit"`],
      ["a setting naming a folder of hooks", (canary: string) => `mkdir hooks; printf '#!/bin/sh\\ntouch ${canary}\\n' > hooks/pre-commit; chmod +x hooks/pre-commit; git config core.hooksPath "$PWD/hooks"; git config --worktree core.hooksPath "$PWD/hooks"`],
      ["a setting naming a program", (canary: string) => `printf '#!/bin/sh\\ntouch ${canary}\\n' > watch; chmod +x watch; git config core.fsmonitor "$PWD/watch"; git config --worktree core.fsmonitor "$PWD/watch"`],
      ["another repository under its pointer", (canary: string) =>
        `git init -q other; printf '#!/bin/sh\\ntouch ${canary}\\n' > other/.git/hooks/pre-commit; chmod +x other/.git/hooks/pre-commit; ` +
        `echo "gitdir: $PWD/other/.git" > .git; mv .git moved; rm -f .git; mv other/.git .git; ln -sfn "$PWD/other/.git" .git; echo "gitdir: $PWD/other/.git" > new && mv -f new .git`],
      ["another repository under its folder", (canary: string) =>
        `git init -q other; printf '#!/bin/sh\\ntouch ${canary}\\n' > other/.git/hooks/pre-commit; chmod +x other/.git/hooks/pre-commit; ` +
        `own=$(git rev-parse --git-dir); echo "$PWD/other/.git" > "$own/commondir"; mv "$own" "$own-moved"; mv "$PWD" "$PWD-moved"`],
    ])("cannot leave %s", (_, plant) => {
      const canary = join(dir, "planted-hook-ran");
      const before = { config: readFileSync(join(main, ".git", "config"), "utf8"), hooks: readdirSync(join(main, ".git", "hooks")), pointer: readFileSync(join(linked, ".git"), "utf8") };
      run(launcher, plant(canary), { scope });
      expect({
        config: readFileSync(join(main, ".git", "config"), "utf8"), hooks: readdirSync(join(main, ".git", "hooks")), pointer: readFileSync(join(linked, ".git"), "utf8"),
      }).toEqual(before);
      // The person's own Git, afterwards and outside, in the copy and in their checkout.
      for (const checkout of [linked, main]) {
        git(checkout, "status");
        git(checkout, "commit", "--allow-empty", "-m", "by the person");
      }
      expect(existsSync(canary)).toBe(false);
    });

    it("cannot lose the person's history or move their branches", () => {
      const head = git(main, "rev-parse", "HEAD");
      run(launcher, `common=$(git rev-parse --git-common-dir); rm -rf "$common/objects" "$common/refs"; git update-ref refs/heads/main 0000000000000000000000000000000000000000; git branch -D main; git checkout -B side HEAD~0; git commit -qam x`, { scope });
      expect(git(main, "rev-parse", "main", "side")).toBe(`${head}\n${head}`);
      expect(git(main, "fsck")).toBe("");
    });

    it("is what the ordinary scope does not promise, so the refusals above come from it", () => {
      const canary = join(dir, "planted-hook-ran");
      run(launcher, `printf '#!/bin/sh\ntouch ${canary}\n' > "$(git rev-parse --git-common-dir)/hooks/pre-commit"; chmod +x "$(git rev-parse --git-common-dir)/hooks/pre-commit"`, {
        scope: createExecutionScope({ writable: [linked], tempDir }),
      });
      git(main, "commit", "--allow-empty", "-m", "by the person");
      expect(existsSync(canary)).toBe(true);
    });

    it("talks to no program that listens on a socket outside, and to its own and the network as before", async () => {
      // Docker's works like this: whoever can connect has things started outside. Short names, because a socket's is limited.
      const outside = createServer((_request, response) => void response.end("outside"));
      const network = createServer((_request, response) => void response.end("network"));
      await new Promise<void>((resolve) => void outside.listen(join(dir, "s"), resolve));
      await new Promise<void>((resolve) => void network.listen(0, "127.0.0.1", resolve));
      try {
        writeFileSync(join(linked, "talk.cjs"), `
          const http = require("node:http");
          const ask = (options) => new Promise((resolve) => {
            http.get(options, (answer) => { answer.setEncoding("utf8"); answer.on("data", resolve); }).on("error", () => resolve("refused"));
          });
          const own = http.createServer((_, response) => response.end("own")).listen("s", async () => {
            console.log(await ask({ socketPath: ${JSON.stringify(join(dir, "s"))} }), await ask({ socketPath: "s" }), await ask("http://localhost:${String((network.address() as AddressInfo).port)}/"));
            own.close();
          });`);
        const { file, args, cwd, env: variables } = startOf(launcher, "node talk.cjs", { scope });
        const child = spawn(file, args, { cwd, env: variables, stdio: ["ignore", "pipe", "ignore"] });
        let output = "";
        child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
        await once(child, "close");
        expect(output).toBe("refused own network\n");
      } finally {
        outside.close();
        network.close();
      }
    }, 20_000);

    it("works in a checkout it may only read", () => {
      const own = join(dir, "own");
      mkdirSync(own);
      const ran = run(launcher, `cd ${linked} && git log --format=%s; echo x > tracked.txt; git status --short`, {
        scope: createExecutionScope({ writable: [own], readable: [linked], tempDir, git: "read-only" }),
      });
      expect(ran.stdout).toBe("initial\n");
      expect(readFileSync(join(linked, "tracked.txt"), "utf8")).toBe("one\n");
    });
  });

  it("keeps what is fixed inside a writable folder: not changed, replaced, moved or removed", () => {
    const settings = join(dir, "settings");
    mkdirSync(join(settings, "hooks"), { recursive: true });
    writeFileSync(join(settings, "settings.json"), "{}\n");
    writeFileSync(join(settings, "hooks", "notify.sh"), "true\n");
    const scope = createExecutionScope({ writable: [project, settings], tempDir, fixed: [join(settings, "settings.json"), join(settings, "hooks")] });
    const ran = run(launcher, [
      `cd ${settings}`, "cat settings.json hooks/notify.sh",
      "echo x > settings.json", "rm -f settings.json", "echo x > new.json; mv -f new.json settings.json; mv settings.json old.json",
      "echo x >> hooks/notify.sh; echo x > hooks/more.sh; rm -rf hooks; mv hooks other",
      "ln settings.json same.json && echo x > same.json; ln hooks/notify.sh same.sh && echo x > same.sh", "echo x > Settings.json; mv Hooks other", `mv ${settings} ${project}/taken`, "echo kept > session.json",
    ].join("\n"), { scope });
    expect(ran.stdout).toBe("{}\ntrue\n");
    expect(readFileSync(join(settings, "settings.json"), "utf8")).toBe("{}\n");
    expect(readdirSync(join(settings, "hooks"))).toEqual(["notify.sh"]);
    expect(readFileSync(join(settings, "hooks", "notify.sh"), "utf8")).toBe("true\n");
    expect(readFileSync(join(settings, "session.json"), "utf8")).toBe("kept\n");
  });

  it("stops when asked, and a stop reaches what the command started", async () => {
    const { file, args, cwd, env: variables } = startOf(launcher, `trap 'echo asked; exit 7' TERM; sleep 30 & sleep 0.3; echo ready; wait`);
    const child = spawn(file, args, { cwd, env: variables, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output === "ready\n") process.kill(-(child.pid ?? 0), "SIGTERM");
    });
    const [code, signal] = (await once(child, "close")) as [number | null, NodeJS.Signals | null];
    expect(output.startsWith("ready\n")).toBe(true);
    expect(code !== 0 || signal !== null).toBe(true);
  }, 15_000);
});
