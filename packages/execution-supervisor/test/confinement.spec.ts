import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { confineLaunch, confinement, createExecutionScope, type ExecutionScope, ISOLATION_VARIABLE, scopeCovers, setConfinementForTests } from "../src/index.ts";
import { launchersOn, launchWith } from "../src/confinement/confine.ts";
import { gitMetadataFor } from "../src/confinement/git-metadata.ts";
import { pathsInGitSettings } from "../src/confinement/git-settings.ts";
import { hostPaths, type HostPaths } from "../src/confinement/host-paths.ts";
import { linuxMountPlan, planShows } from "../src/confinement/mount-plan.ts";
import { bubblewrapLaunch, namespaceScript } from "../src/confinement/namespace-launch.ts";
import { seatbeltProfile } from "../src/confinement/seatbelt-profile.ts";

/**
 * What a confined process is given, before any process is started.
 *
 * These read the decisions as data — which folders, which mounts, which profile — so they say the same on every machine,
 * including one that cannot isolate anything. Whether the system then holds a process to them is `confinement-held.spec.ts`.
 */

let dir: string;
const at = (...parts: string[]): string => join(dir, ...parts);
const folder = (...parts: string[]): string => {
  mkdirSync(at(...parts), { recursive: true });
  return at(...parts);
};
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const program = (path: string): string => {
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
  return path;
};

function repository(name: string): string {
  const path = folder(name);
  git(path, "init", "--initial-branch=main");
  for (const [key, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.invalid"],
    ["commit.gpgsign", "false"],
  ] as const) {
    git(path, "config", key, value);
  }
  git(path, "commit", "--allow-empty", "-m", "initial");
  return path;
}

const NOTHING: HostPaths = { readable: [], caches: [], hidden: [], pnpmStore: undefined };
/** The Linux and macOS parts read paths the way those systems write them. */
const onWindows = process.platform === "win32";

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "clarkcant-confinement-")));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("an execution scope", () => {
  it("resolves links first, so a link inside a project cannot name an outside folder as an allowed one", () => {
    const project = folder("project");
    const outside = folder("outside");
    symlinkSync(outside, join(project, "link"), "junction");
    const scope = createExecutionScope({ writable: [project], tempDir: folder("temp") });
    expect(scopeCovers(scope, join(project, "src"))).toBe(true);
    expect(scopeCovers(scope, outside)).toBe(false);
    expect(scopeCovers(scope, `${project}-sibling`)).toBe(false);
  });

  it("refuses to be built around a folder that is not there, a relative one, or a whole drive", () => {
    const tempDir = folder("temp");
    expect(() => createExecutionScope({ writable: [at("missing")], tempDir })).toThrow(/exist/u);
    expect(() => createExecutionScope({ writable: ["project"], tempDir })).toThrow(/exist/u);
    expect(() => createExecutionScope({ writable: [realpathSync.native("/")], tempDir })).toThrow(/whole file system/u);
  });

  it("keeps a hidden folder hidden inside an allowed one, and a folder chosen inside the hidden one open", () => {
    const project = folder("project");
    const data = folder("project", "data");
    const work = folder("project", "data", "work");
    const tempDir = folder("temp");
    expect(scopeCovers(createExecutionScope({ writable: [project], hidden: [data], tempDir }), work)).toBe(false);
    expect(scopeCovers(createExecutionScope({ writable: [project, work], hidden: [data], tempDir }), work)).toBe(true);
    // Hidden before it exists: a data folder made a moment later was never open.
    const later = createExecutionScope({ writable: [project], hidden: [at("project", "later")], tempDir });
    expect(scopeCovers(later, folder("project", "later"))).toBe(false);
  });

  it("keeps only what is directly inside a writable folder as it is, because a folder in between could be moved", () => {
    const settings = folder("settings");
    const tempDir = folder("temp");
    folder("settings", "nested");
    expect(createExecutionScope({ writable: [settings], tempDir, fixed: [join(settings, "hooks")] }).fixed).toEqual([join(settings, "hooks")]);
    expect(() => createExecutionScope({ writable: [settings], tempDir, fixed: [join(settings, "nested", "hooks")] })).toThrow(/directly inside/u);
    expect(() => createExecutionScope({ writable: [settings], tempDir, fixed: [join(folder("elsewhere"), "hooks")] })).toThrow(/directly inside/u);
  });
});

describe("the Git data a checkout keeps outside itself", () => {
  it("allows a linked worktree its repository's Git folder, and hides what the other worktrees are called", () => {
    const main = repository("main");
    git(main, "worktree", "add", at("linked"), "-b", "side");
    git(main, "worktree", "add", at("other-canary"), "-b", "other");
    const found = gitMetadataFor(at("linked"));
    const common = realpathSync.native(join(main, ".git"));
    expect(found.writable).toEqual([common, join(common, "worktrees", "linked")]);
    expect(found.hidden).toEqual([join(common, "worktrees")]);
    // The main checkout is told its worktrees still exist by their pointer files, and by nothing else of them.
    const pointers = [at("linked", ".git"), at("other-canary", ".git")].map((path) => realpathSync.native(path));
    expect(gitMetadataFor(main).pointers.sort()).toEqual(pointers.sort());
  });

  it("does not believe a pointer a command could have rewritten", () => {
    const main = repository("main");
    const victim = repository("victim");
    git(main, "worktree", "add", at("linked"), "-b", "side");
    git(victim, "worktree", "add", at("victims"), "-b", "theirs");
    const nothing = { writable: [], hidden: [], pointers: [] };
    // Git for Windows hides the pointer, and a hidden file cannot be opened for writing there, only replaced.
    const point = (target: string): void => {
      rmSync(at("linked", ".git"), { force: true });
      writeFileSync(at("linked", ".git"), `gitdir: ${target}\n`);
    };
    // At another repository, at another worktree's own record, and at a folder that is not Git's at all.
    for (const target of [join(victim, ".git"), join(victim, ".git", "worktrees", "victims"), folder("anything")]) {
      point(target);
      expect(gitMetadataFor(at("linked")), target).toEqual(nothing);
    }
    // One made up inside the project, agreeing with itself, is already inside and adds nothing.
    const forged = folder("linked", "forged", "worktrees", "x");
    writeFileSync(join(forged, "gitdir"), `${at("linked", ".git")}\n`);
    writeFileSync(join(forged, "commondir"), `${join(victim, ".git")}\n`);
    point(forged);
    expect(gitMetadataFor(at("linked"))).toEqual(nothing);
  });

  it("allows a submodule its own Git folder in the repository that holds it, once that names it back", () => {
    const inner = folder("outer", "vendor", "lib");
    const kept = folder("outer", ".git", "modules", "lib");
    writeFileSync(join(kept, "config"), "[core]\n\tworktree = ../../../vendor/lib\n");
    writeFileSync(join(inner, ".git"), "gitdir: ../../.git/modules/lib\n");
    expect(gitMetadataFor(inner).writable).toEqual([realpathSync.native(kept)]);
    writeFileSync(join(kept, "config"), "[core]\n\tworktree = ../../../vendor/another\n");
    expect(gitMetadataFor(inner).writable).toEqual([]);
  });
});

describe.skipIf(onWindows)("what a machine adds to every scope", () => {
  it("reads the programs and files the person's own Git settings name, and none a project's settings name", () => {
    const record = (scope: string, origin: string, key: string, value: string): string => `${scope}\0${origin}\0${key}\n${value}\0`;
    const listing = [
      record("system", "file:/etc/gitconfig", "core.pager", "less"),
      record("global", "file:/home/person/.gitconfig", "gpg.ssh.program", "/opt/signer/bin/sign"),
      record("global", "file:/home/person/work.inc", "core.hookspath", "~/hooks"),
      record("global", "file:/home/person/.gitconfig", "credential.helper", "!'/opt/two words/helper' get"),
      record("global", "file:/home/person/.gitconfig", "safe.directory", "/home/person/another-project"),
      record("local", "file:.git/config", "gpg.program", "/home/person/another-project/tool"),
      record("worktree", "file:.git/config.worktree", "core.excludesfile", "/home/person/another-project/list"),
    ].join("");
    expect(pathsInGitSettings(listing, "/home/person").sort()).toEqual([
      "/etc/gitconfig",
      "/home/person/.gitconfig",
      "/home/person/hooks",
      "/home/person/work.inc",
      "/opt/signer/bin/sign",
      "/opt/two words/helper",
    ]);
  });

  it("takes tools from PATH, and nothing from a project's folder on it or through a link planted there", () => {
    const home = folder("home");
    const tools = folder("tools", "bin");
    symlinkSync(program(join(folder("installed", "bin"), "real-tool")), join(tools, "tool"));
    const project = folder("project");
    const planted = folder("project", "bin");
    symlinkSync(program(join(folder("neighbour", "bin"), "run")), join(planted, "run"));
    const found = hostPaths({ home, variables: { PATH: [tools, planted].join(":") }, projects: [project], work: [project] }).readable;
    expect(found).toContain(at("tools"));
    expect(found).toContain(at("installed"));
    expect(found.filter((path) => path.startsWith(project) || path.startsWith(at("neighbour")))).toEqual([]);
  });

  it("shows of the home folder only what tools are known to keep there", () => {
    const home = folder("home");
    folder("home", ".ssh");
    folder("home", ".aws");
    folder("home", "another-project");
    writeFileSync(join(home, ".gitconfig"), "");
    const found = hostPaths({ home, variables: { PATH: "" } });
    expect(found.readable).toEqual(expect.arrayContaining([join(home, ".ssh"), join(home, ".gitconfig")]));
    const wrong = [...found.readable, ...found.caches].filter((path) => path === home || path.includes("another-project") || path.includes(".aws"));
    expect(wrong).toEqual([]);
  });
});

describe.skipIf(onWindows)("the file system planned for a Linux process", () => {
  it("shows the project and what was allowed at their own paths, and does not mention what was not", () => {
    const project = folder("root-a", "project");
    folder("root-b", "canary");
    const system = folder("system");
    const scope = createExecutionScope({
      writable: [project],
      readable: [folder("shared")],
      hidden: [at("root-b", "canary")],
      tempDir: folder("temp"),
    });
    const plan = linuxMountPlan({ scope, host: { ...NOTHING, readable: [system] }, git: [], home: undefined, mounts: [] });
    const shown = plan.mounts.filter((mount) => mount.path.startsWith(dir)).map(({ path, writable }) => [path, writable === true]);
    expect(shown).toEqual([
      [project, true],
      [at("shared"), false],
      [system, false],
    ]);
    expect(JSON.stringify(plan)).not.toContain("canary");
    expect(planShows(plan, at("root-b", "canary"))).toBe(false);
    expect(planShows(plan, join(project, "src"))).toBe(true);
  });

  it("covers a hidden folder inside an allowed one with an empty one", () => {
    const tools = folder("tools");
    const hidden = folder("tools", "somebodys-project");
    const scope = createExecutionScope({ writable: [folder("project")], hidden: [hidden], tempDir: folder("temp") });
    const plan = linuxMountPlan({ scope, host: { ...NOTHING, readable: [tools] }, git: [], home: undefined, mounts: [] });
    expect(plan.mounts.find((mount) => mount.path === hidden)).toMatchObject({ kind: "empty" });
  });

  it("does not follow a tool link that is kept in the project itself, where a command could have put it", () => {
    const project = folder("project");
    const elsewhere = folder("elsewhere");
    symlinkSync(elsewhere, join(project, "settings"));
    const scope = createExecutionScope({ writable: [project], tempDir: folder("temp") });
    const plan = linuxMountPlan({ scope, host: { ...NOTHING, readable: [join(project, "settings")] }, git: [], home: undefined, mounts: [] });
    expect(plan.mounts.some((mount) => mount.path === elsewhere)).toBe(false);
  });

  it("puts what stays as it is over the writable folder it is in, and refuses a link, which could be replaced", () => {
    const settings = folder("settings");
    const hooks = folder("settings", "hooks");
    const tempDir = folder("temp");
    const planOf = (fixed: string[]) =>
      linuxMountPlan({ scope: createExecutionScope({ writable: [settings], tempDir, fixed }), host: NOTHING, git: [], home: undefined, mounts: [] });
    expect(planOf([hooks, at("settings", "missing")]).mounts.filter((mount) => mount.path.startsWith(settings))).toMatchObject([
      { path: settings, writable: true },
      { path: hooks, kind: "bind", source: hooks },
    ]);
    expect(planOf([hooks]).mounts.find((mount) => mount.path === hooks)?.writable).toBeUndefined();
    symlinkSync(folder("dotfiles"), join(settings, "skills"));
    expect(() => planOf([join(settings, "skills")])).toThrow(/link/u);
  });

  it("keeps the temp folder between commands only when nothing has to be mounted below it", () => {
    const tempDir = folder("temp");
    const temp = (writable: string, readable: string[] = []) =>
      linuxMountPlan({
        scope: { writable: [writable], readable: [], hidden: [], tempDir },
        host: { ...NOTHING, readable },
        git: [],
        home: undefined,
        mounts: [],
      }).mounts.find((mount) => mount.path === "/tmp");
    expect(temp("/usr")).toMatchObject({ kind: "bind", source: tempDir, writable: true });
    // The place for one below it would be made by path in a folder commands write to, through any link one of them left.
    const below = mkdtempSync("/tmp/clarkcant-below-");
    try {
      if (realpathSync.native(below) !== below) return;
      expect(temp(below)).toMatchObject({ kind: "empty" });
      expect(temp("/usr", [below])).toMatchObject({ kind: "empty" });
    } finally {
      rmSync(below, { recursive: true, force: true });
    }
  });

  it("starts either launcher with the same plan, a read-only root, and no way to regain a privilege", () => {
    const project = folder("project with ' quote");
    const scope = createExecutionScope({ writable: [project], tempDir: folder("temp") });
    const plan = linuxMountPlan({ scope, host: NOTHING, git: [], home: undefined, mounts: [] });
    const script = namespaceScript(
      {
        unshare: "/usr/bin/unshare",
        setpriv: "/usr/bin/setpriv",
        mount: "/usr/bin/mount",
        umount: "/usr/bin/umount",
        pivotRoot: "/usr/sbin/pivot_root",
        mkdir: "/usr/bin/mkdir",
        ln: "/usr/bin/ln",
        rm: "/usr/bin/rm",
        sh: "/usr/bin/sh",
      },
      plan,
    );
    expect(script.startsWith("set -e\n")).toBe(true);
    expect(script).toContain("remount,bind,ro");
    expect(script.split("\n").at(-1)).toContain("--no-new-privs");
    // A quote in a folder's name stays part of the name: the script still reads as one.
    expect(execFileSync("sh", ["-n"], { input: script, encoding: "utf8" })).toBe("");
    const wrapped = bubblewrapLaunch("/usr/bin/bwrap", "/bin/sh", { plan, cwd: project, file: "/bin/true", args: [] });
    expect(wrapped.args).toEqual(expect.arrayContaining(["--unshare-pid", "--as-pid-1", "--cap-drop", "ALL", "--bind", project, "--remount-ro"]));
  });
});

describe.skipIf(onWindows)("the profile written for macOS", () => {
  it("denies by default, allows the project, and denies what is hidden after what is allowed", () => {
    const project = folder("project");
    const data = folder("project", "data");
    const work = folder("project", "data", "work");
    const system = folder("system");
    const scope = createExecutionScope({ writable: [project, work], hidden: [data], tempDir: folder("temp") });
    const lines = seatbeltProfile({ scope, host: { ...NOTHING, readable: [system] }, git: [] }).split("\n");
    const holds = (entry: string, start: string, path: string): boolean => entry.startsWith(start) && entry.includes(`"${path}"`);
    const allowed = lines.findIndex((entry) => holds(entry, "(allow file-read* file-write*", project));
    const denied = lines.findIndex((entry) => holds(entry, "(deny file-read* file-write*", data));
    const reopened = lines.findLastIndex((entry) => holds(entry, "(allow file-read* file-write*", work));
    expect(lines[1]).toBe("(deny default)");
    // The last rule that matches is the one that counts.
    expect(allowed).toBeGreaterThan(0);
    expect(denied).toBeGreaterThan(allowed);
    expect(reopened).toBeGreaterThan(denied);
    // Read, and not written.
    expect(lines.some((entry) => holds(entry, "(allow file-read* (subpath", system))).toBe(true);
    expect(lines.some((entry) => holds(entry, "(allow file-read* file-write*", system))).toBe(false);
    // The loader of every program reads the root folder itself, which is not a rule about anything in it.
    expect(lines).toContain('(allow file-read* (literal "/"))');
    expect(lines.some((entry) => entry.includes('(subpath "/")'))).toBe(false);
    // A folder on the way answers what it is, not what it holds.
    expect(lines.find((entry) => entry.startsWith("(allow file-read-metadata"))).toContain(`(literal "${dir}")`);
    // So does a link the system's own paths go through.
    expect(lines.find((entry) => entry.startsWith("(allow file-read-metadata"))).toContain('(literal "/var")');
  });

  it("denies writing what stays as it is after everything allowed, moving the folder it is in included", () => {
    const settings = folder("settings");
    const hooks = join(settings, "hooks");
    const scope = createExecutionScope({ writable: [settings], tempDir: folder("temp"), fixed: [hooks] });
    const lines = seatbeltProfile({ scope, host: NOTHING, git: [] }).trim().split("\n");
    // Named although it is not there, which keeps it from being made under that spelling.
    expect(lines.slice(-2)).toEqual([`(deny file-write* (subpath "${hooks}"))`, `(deny file-write-unlink (literal "${settings}"))`]);
  });

  it("keeps a link by its name, and refuses one that leads through a place the process writes, because writes there are judged by where they land", () => {
    const settings = folder("settings");
    const project = folder("project");
    const cache = folder("npm-cache");
    for (const path of [at("settings", "cache"), at("elsewhere"), at("settings", "skills")]) mkdirSync(path);
    symlinkSync(at("elsewhere"), join(project, "step"));
    const name = join(settings, "hooks");
    const profileOf = (target: string, others: string[] = []): string[] => {
      rmSync(name, { force: true });
      symlinkSync(target, name);
      const scope = createExecutionScope({ writable: [project, settings], tempDir: folder("temp"), fixed: [name, ...others] });
      return seatbeltProfile({ scope, host: { ...NOTHING, caches: [cache] }, git: [] }).split("\n");
    };
    expect(profileOf(at("elsewhere")).some((line) => line.startsWith("(deny file-write*") && line.includes(`"${name}"`))).toBe(true);
    // To something that is kept as well, as when one file of instructions stands in for another.
    expect(() => profileOf("skills", [join(settings, "skills")])).not.toThrow();
    for (const target of ["cache", "cache/not-there-yet", "skills", project, join(project, "step"), join(cache, "hooks"), at("temp")]) {
      expect(() => profileOf(target), target).toThrow(/cannot be kept/u);
    }
  });

  it("opens a worktree's Git data for reading only when the scope says so, though the node's data around it is hidden", () => {
    const main = repository("main");
    git(main, "worktree", "add", at("linked"), "-b", "side");
    const linked = at("linked");
    const common = join(main, ".git");
    const profileOf = (scope: ExecutionScope): string[] => {
      const answer = launchWith({ mechanism: "sandbox-exec", program: "/usr/bin/sandbox-exec" }, { scope, file: "/bin/sh", args: [], cwd: linked, env: { PATH: "/usr/bin", HOME: at("home") } });
      if (!answer.ok) throw new Error(answer.gap);
      return (answer.launch.args[1] ?? "").split("\n");
    };
    folder("home");
    const writes = (lines: string[]): boolean => lines.some((entry) => entry.startsWith("(allow file-read* file-write*") && entry.includes(`"${common}"`));
    const base = { writable: [linked], tempDir: folder("temp") };
    expect(writes(profileOf(createExecutionScope(base)))).toBe(true);
    const held = profileOf(createExecutionScope({ ...base, git: "read-only" }));
    expect(writes(held)).toBe(false);
    expect(held.some((entry) => entry.startsWith("(allow file-read*") && entry.includes(`"${common}"`))).toBe(true);
    // Its own folder there sits inside the one that names the other worktrees, and is opened again for reading.
    const own = join(common, "worktrees", "linked");
    const hidden = held.findIndex((entry) => entry.startsWith("(deny file-read* file-write*") && entry.includes(`"${join(common, "worktrees")}"`));
    expect(held.findLastIndex((entry) => entry.startsWith("(allow file-read* (subpath") && entry.includes(`"${own}"`))).toBeGreaterThan(hidden);
    expect(held.some((entry) => entry.startsWith("(deny file-write*") && entry.includes(`"${join(linked, ".git")}"`))).toBe(true);
  });

  it("leaves a process that may only read Git no socket of a program outside, and an ordinary command those it had", () => {
    const project = folder("project");
    const profileOf = (more: { git?: "read-only" }): string[] =>
      seatbeltProfile({ scope: createExecutionScope({ writable: [project], tempDir: folder("temp"), ...more }), host: NOTHING, git: [] }).split("\n");
    const held = profileOf({ git: "read-only" });
    const denied = held.findIndex((line) => line.startsWith("(deny network-outbound (remote unix-socket"));
    expect(denied).toBeGreaterThan(held.indexOf("(allow network* system-socket)"));
    expect(held.findIndex((line) => line.startsWith("(allow network-outbound") && line.includes(`(subpath "${project}")`))).toBeGreaterThan(denied);
    expect(profileOf({}).some((line) => line.includes("unix-socket"))).toBe(false);
  });

  it("writes a quote or a backslash in a path as part of the path, and refuses a line break", () => {
    const profileOf = (path: string): string =>
      seatbeltProfile({ scope: createExecutionScope({ writable: [path], tempDir: folder("temp") }), host: NOTHING, git: [] });
    expect(profileOf(folder('a "quoted" \\ name'))).toContain('a \\"quoted\\" \\\\ name');
    expect(() => profileOf(folder("line\nbreak"))).toThrow(/line break/u);
  });

  it("starts the program through sandbox-exec, in its folder, with the private temp folder", () => {
    const project = folder("project");
    const scope = createExecutionScope({ writable: [project], tempDir: folder("temp") });
    const answer = launchWith(
      { mechanism: "sandbox-exec", program: "/usr/bin/sandbox-exec" },
      {
        scope,
        file: "/bin/sh",
        args: ["-c", "pwd"],
        cwd: project,
        env: { PATH: "/usr/bin", HOME: folder("home"), SOMEWHERE: folder("outside") },
      },
    );
    if (!answer.ok) throw new Error(answer.gap);
    const { file, args, cwd, env: variables } = answer.launch;
    expect({ file, cwd }).toEqual({ file: "/usr/bin/sandbox-exec", cwd: project });
    expect(args.slice(2)).toEqual(["/bin/sh", "-c", "pwd"]);
    expect(variables).toMatchObject({ TMPDIR: at("temp"), PWD: project });
    // npm stops when it cannot make its cache, and this home folder has none to share.
    expect(variables).toHaveProperty("npm_config_cache", join(at("temp"), "npm"));
    // A variable names an outside folder as plainly as a listing would.
    expect(variables).not.toHaveProperty("SOMEWHERE");
  });
});

describe("a machine that cannot isolate", () => {
  const before = process.env[ISOLATION_VARIABLE];
  afterEach(() => {
    if (before === undefined) delete process.env[ISOLATION_VARIABLE];
    else process.env[ISOLATION_VARIABLE] = before;
    setConfinementForTests(undefined);
  });

  it("has no launcher on a platform without a mechanism", () => {
    expect(launchersOn("win32")).toEqual([]);
    expect(launchersOn("freebsd")).toEqual([]);
  });

  it("answers why when it is switched off, and starts nothing", () => {
    process.env[ISOLATION_VARIABLE] = "off";
    setConfinementForTests(undefined);
    expect(confinement()).toEqual({ available: false, gap: "turned-off" });
    const project = folder("project");
    const scope = createExecutionScope({ writable: [project], tempDir: folder("temp") });
    expect(confineLaunch({ scope, file: "/bin/sh", args: [], cwd: project, env: {} })).toEqual({ ok: false, gap: "turned-off" });
  });

  it("refuses to start a process in a folder its scope does not hold", () => {
    const scope = createExecutionScope({ writable: [folder("project")], tempDir: folder("temp") });
    const start = (cwd: string) =>
      launchWith({ mechanism: "sandbox-exec", program: "/usr/bin/sandbox-exec" }, { scope, file: "/bin/sh", args: [], cwd, env: { HOME: dir } });
    expect(start(folder("outside"))).toEqual({ ok: false, gap: "outside-scope" });
    expect(start(at("missing"))).toEqual({ ok: false, gap: "outside-scope" });
    expect(existsSync(at("missing"))).toBe(false);
  });
});
