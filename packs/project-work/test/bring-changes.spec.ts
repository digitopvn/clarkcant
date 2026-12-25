import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { ensureManagedWorktree, planBringing, planTakingOut, writeBrought, type BroughtFile, type PlannedFile } from "../src/index.ts";

/** Changes made in a task's copy, put into the folder the person works in and taken out again, with real Git and files. */
const { it, settled } = trackedTests(60_000);
let dir: string;
let project: string;
let copy: string;
let base: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" }).trim();
const lines = (...changed: [number, string][]): string =>
  Array.from({ length: 30 }, (_, index) => new Map(changed).get(index) ?? `line ${String(index)}`).join("\n") + "\n";
const write = (root: string, path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const read = (path: string): string | undefined => existsSync(join(project, path)) ? readFileSync(join(project, path), "utf8") : undefined;
const signal = () => AbortSignal.timeout(30_000);
const plan = async (earlier: readonly BroughtFile[] = []) => await planBringing({ repoPath: project, copy, baseSha: base, earlier, signal: signal() }) ?? [];
const states = (files: readonly PlannedFile[]) => Object.fromEntries(files.map(({ path, change, state }) => [path, `${change} ${state}`]));
const brought = (files: readonly PlannedFile[]) => files.flatMap((file) => file.brought ?? []);

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-bring-")));
  project = join(dir, "Atlas");
  mkdirSync(project);
  git(project, "init", "--initial-branch=main");
  write(project, "long.txt", lines());
  write(project, "old/gone.txt", "to be deleted\n");
  write(project, "run.sh", "echo hi\n");
  git(project, "add", ".");
  git(project, "commit", "-m", "initial");
  base = git(project, "rev-parse", "HEAD");
  const made = await ensureManagedWorktree({ repoPath: project, worktreesDir: join(dir, "worktrees"), taskId: "task_one" });
  if (!made.ok) throw new Error(made.message);
  copy = made.worktree.path;
});
afterEach(async () => {
  await settled();
  vi.unstubAllEnvs();
  await removeTestDirectory(dir);
});

describe("changes put into the project", () => {
  it("are every kind of change, committed in the copy or not, and nothing is staged or committed in the project", async () => {
    write(copy, "long.txt", lines([3, "agent"]));
    git(copy, "commit", "-qam", "by the agent");
    write(copy, "tài liệu/đọc tôi.md", "chào\n");
    writeFileSync(join(copy, "pic.png"), Buffer.from([0, 1, 2, 255]));
    rmSync(join(copy, "old/gone.txt"));
    chmodSync(join(copy, "run.sh"), 0o755);
    const files = await plan();
    expect(states(files)).toEqual({
      "long.txt": "modified ready", "old/gone.txt": "deleted ready", "pic.png": "added ready", "tài liệu/đọc tôi.md": "added ready",
      ...(process.platform === "win32" ? {} : { "run.sh": "modified ready" }),
    });
    expect(await writeBrought(project, files)).toBe("written");
    expect(read("long.txt")).toBe(lines([3, "agent"]));
    expect(read("tài liệu/đọc tôi.md")).toBe("chào\n");
    expect([...readFileSync(join(project, "pic.png"))]).toEqual([0, 1, 2, 255]);
    expect(existsSync(join(project, "old"))).toBe(false);
    if (process.platform !== "win32") expect(statSync(join(project, "run.sh")).mode & 0o111).toBe(0o111);
    expect(git(project, "rev-parse", "HEAD")).toBe(base);
    expect(git(project, "diff", "--cached", "--name-only")).toBe("");
    expect(readdirSync(project).filter((name) => name.startsWith(".clark"))).toEqual([]);
    // Asked again, there is nothing left to do.
    expect(new Set((await plan(brought(files))).map(({ state }) => state))).toEqual(new Set(["same"]));

    const out = await planTakingOut(project, brought(files), signal());
    expect(await writeBrought(project, out)).toBe("written");
    expect(git(project, "status", "--porcelain")).toBe("");
  });

  it("go beside what the person changed in the same file, and only their own part is taken out", async () => {
    write(copy, "long.txt", lines([3, "agent"]));
    write(project, "long.txt", lines([20, "person"]));
    const files = await plan();
    expect(states(files)).toEqual({ "long.txt": "modified merged" });
    expect(await writeBrought(project, files)).toBe("written");
    expect(read("long.txt")).toBe(lines([3, "agent"], [20, "person"]));
    // More work by the person, then a second version by the agent, then neither of the agent's.
    write(project, "long.txt", lines([3, "agent"], [20, "person"], [28, "later"]));
    write(copy, "long.txt", lines([3, "agent, better"]));
    const second = await plan(brought(files));
    expect(await writeBrought(project, second)).toBe("written");
    expect(read("long.txt")).toBe(lines([3, "agent, better"], [20, "person"], [28, "later"]));
    expect(await writeBrought(project, await planTakingOut(project, brought(second), signal()))).toBe("written");
    expect(read("long.txt")).toBe(lines([20, "person"], [28, "later"]));
  });

  it("are taken out again when the task itself took them back", async () => {
    write(copy, "extra.txt", "x\n");
    write(copy, "long.txt", lines([3, "agent"]));
    const files = await plan();
    await writeBrought(project, files);
    rmSync(join(copy, "extra.txt"));
    const second = await plan(brought(files));
    expect(await writeBrought(project, second)).toBe("written");
    expect(read("extra.txt")).toBeUndefined();
    expect(read("long.txt")).toBe(lines([3, "agent"]));
  });

  it("name the files where a choice is left, and leave them as the person has them", async () => {
    write(copy, "long.txt", lines([3, "agent"]));
    write(copy, "old/gone.txt", "kept after all\n");
    write(copy, "new.txt", "agent\n");
    write(project, "long.txt", lines([3, "person"]));
    rmSync(join(project, "old/gone.txt"));
    write(project, "new.txt", "person\n");
    expect(states(await plan())).toEqual({ "long.txt": "modified conflict", "old/gone.txt": "modified conflict", "new.txt": "added conflict" });
  });

  it("are none in a copy just made on a machine whose Git turns line ends into CRLF", async () => {
    // As Git for Windows is set up. The node reads a copy without the host's settings, so it has to be made without this one.
    const settings = join(dir, "gitconfig");
    writeFileSync(settings, "[core]\n\tautocrlf = true\n");
    const before = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = settings;
    try {
      const made = await ensureManagedWorktree({ repoPath: project, worktreesDir: join(dir, "worktrees"), taskId: "task_two" });
      if (!made.ok) throw new Error(made.message);
      // Git trusts what it noted about a file until the file is touched, and reads its content again after.
      const later = new Date(Date.now() + 5_000);
      for (const file of ["long.txt", "old/gone.txt", "run.sh"]) utimesSync(join(made.worktree.path, file), later, later);
      expect(await planBringing({ repoPath: project, copy: made.worktree.path, baseSha: base, earlier: [], signal: signal() })).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = before;
    }
  });

  it("fit a file whose lines end otherwise here than Git keeps them, and keep its line ends", async () => {
    const crlf = (text: string): string => text.replaceAll("\n", "\r\n");
    // As `core.autocrlf` leaves the person's folder. The copy is made without the host's settings.
    write(project, "long.txt", crlf(lines([20, "person"])));
    write(copy, "long.txt", lines([3, "agent"]));
    write(project, "old/gone.txt", "to be deleted\r\n");
    rmSync(join(copy, "old/gone.txt"));
    // As a copy with `eol=crlf` holds it.
    write(project, "run.sh", "echo hi\r\n");
    write(copy, "run.sh", "echo hello\r\n");
    const files = await plan();
    expect(states(files)).toEqual({ "long.txt": "modified merged", "old/gone.txt": "deleted ready", "run.sh": "modified ready" });
    expect(await writeBrought(project, files)).toBe("written");
    expect(read("long.txt")).toBe(crlf(lines([3, "agent"], [20, "person"])));
    expect(read("run.sh")).toBe("echo hello\r\n");
    expect(new Set((await plan(brought(files))).map(({ state }) => state))).toEqual(new Set(["same"]));
    expect(await writeBrought(project, await planTakingOut(project, brought(files), signal()))).toBe("written");
    expect(read("long.txt")).toBe(crlf(lines([20, "person"])));
    expect(read("old/gone.txt")).toBe("to be deleted\r\n");
  });

  it("leave line ends alone that the task itself changed", async () => {
    write(copy, "long.txt", lines().replaceAll("\n", "\r\n"));
    const files = await plan();
    expect(states(files)).toEqual({ "long.txt": "modified ready" });
    await writeBrought(project, files);
    expect(read("long.txt")).toBe(lines().replaceAll("\n", "\r\n"));
  });

  it("are only what the task changed, where the host's Git checks files out with other line ends", async () => {
    // As Git for Windows is installed: `core.autocrlf` is on for every Git that reads the host's settings.
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "core.autocrlf");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "true");
    const made = await ensureManagedWorktree({ repoPath: project, worktreesDir: join(dir, "worktrees"), taskId: "task_two" });
    if (!made.ok) throw new Error(made.message);
    copy = made.worktree.path;
    expect(readFileSync(join(copy, "run.sh"), "utf8")).toBe("echo hi\n");
    write(copy, "long.txt", lines([3, "agent"]));
    // A tool that writes a file again as it was leaves Git to compare its content.
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(copy, "run.sh"), later, later);
    utimesSync(join(copy, "old/gone.txt"), later, later);
    expect(states(await plan())).toEqual({ "long.txt": "modified ready" });
  });

  it("are listed although one file is far too large to be read", async () => {
    writeFileSync(join(project, "film.bin"), Buffer.alloc(17 * 1024 * 1024, 1));
    git(project, "add", "film.bin");
    git(project, "commit", "-qm", "a film");
    git(copy, "merge", "--ff-only", "-q", "main");
    base = git(project, "rev-parse", "HEAD");
    rmSync(join(copy, "film.bin"));
    write(copy, "new.txt", "agent\n");
    const files = await plan();
    expect(states(files)).toEqual({ "film.bin": "modified unsupported", "new.txt": "added ready" });
    expect(files[0]?.why).toBe("too-large");
  });

  it("mark a file that only got a new name, and nothing that also changed or is one of several alike", async () => {
    mkdirSync(join(copy, "new"));
    renameSync(join(copy, "old/gone.txt"), join(copy, "new/name.txt"));
    write(copy, "run.sh", "echo ho\n");
    renameSync(join(copy, "run.sh"), join(copy, "start.sh"));
    const marks = Object.fromEntries((await plan()).map(({ path, renamedFrom, renamedTo }) => [path, renamedFrom ?? renamedTo]));
    expect(marks).toEqual({ "new/name.txt": "old/gone.txt", "old/gone.txt": "new/name.txt", "run.sh": undefined, "start.sh": undefined });
    write(copy, "twin.txt", "to be deleted\n");
    expect((await plan()).every(({ renamedFrom, renamedTo }) => renamedFrom === undefined && renamedTo === undefined)).toBe(true);
  });

  it("stop at a file that changed after it was looked at, with nothing written", async () => {
    write(copy, "long.txt", lines([3, "agent"]));
    write(copy, "zz.txt", "agent\n");
    const files = await plan();
    write(project, "zz.txt", "person, just now\n");
    expect(await writeBrought(project, files)).toBe("changed");
    expect(read("long.txt")).toBe(lines());
    expect(read("zz.txt")).toBe("person, just now\n");
  });
});

describe.skipIf(process.platform === "win32")("changes that would leave the project's own files", () => {
  it("never follow a link, and never reach Git's own folder", async () => {
    const outside = join(dir, "outside");
    mkdirSync(outside);
    write(copy, "old/gone.txt", "agent\n");
    symlinkSync("/etc/hosts", join(copy, "hosts"));
    renameSync(join(project, "old"), join(dir, "moved"));
    symlinkSync(outside, join(project, "old"));
    const files = await plan();
    expect(states(files)).toEqual({ hosts: "modified unsupported", "old/gone.txt": "modified unsupported" });
    expect(files.map(({ why }) => why)).toEqual(["link", "link"]);
    const planted = { path: ".git/hooks/post-commit", before: null, after: { bytes: Buffer.from("x"), executable: true }, given: null };
    expect(states(await planTakingOut(project, [planted], signal()))).toEqual({ ".git/hooks/post-commit": "deleted unsupported" });
    expect(readdirSync(outside)).toEqual([]);
  });

  it("never enter another repository in the project, or Git's own folder under another name", async () => {
    mkdirSync(join(project, "vendor"));
    git(join(project, "vendor"), "init", "--quiet", "--initial-branch=main");
    write(copy, "vendor/x.txt", "agent\n");
    write(copy, "git~1/hooks/post-commit", "agent\n");
    write(copy, ".g\u200cit/config", "agent\n");
    const files = await plan();
    expect(Object.values(states(files))).toEqual(["modified unsupported", "modified unsupported", "added unsupported"]);
    expect(Object.fromEntries(files.map(({ path, why }) => [path, why]))).toEqual({ ".g\u200cit/config": "name", "git~1/hooks/post-commit": "name", "vendor/x.txt": "repository" });
  });
});

// Root writes wherever it wants to, so nothing fails for it.
describe.skipIf(process.platform === "win32" || process.geteuid?.() === 0)("changes that cannot all be written", () => {
  it("put back what was written when a later file cannot be", async () => {
    write(copy, "long.txt", lines([3, "agent"]));
    write(copy, "old/gone.txt", "agent\n");
    const files = await plan();
    chmodSync(join(project, "old"), 0o555);
    expect(await writeBrought(project, files)).toBe("failed");
    chmodSync(join(project, "old"), 0o755);
    expect(git(project, "status", "--porcelain")).toBe("");
  });
});
