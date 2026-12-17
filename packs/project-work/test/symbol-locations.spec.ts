import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { inspectSymbolLocations, managedRepositoryId, snapshotSymbolBranches } from "../src/index.ts";

const { it, settled } = trackedTests(60_000);
const spellings = ["getUserId", "getUserID"];
const projectId = "project_symbols";
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
};
let fixture: string;
let root: string;

function git(...args: string[]) {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
    { cwd: root, encoding: "utf8", env }).trim();
}

function commit() {
  git("add", ".");
  git("commit", "-m", "Record source");
  return git("rev-parse", "HEAD");
}

function inspect(overrides: Partial<Parameters<typeof inspectSymbolLocations>[0]> = {}) {
  return inspectSymbolLocations({ root, projectId, spellings, signal: new AbortController().signal, ...overrides });
}

function snapshot(signal = new AbortController().signal) {
  return snapshotSymbolBranches({ root, projectId, signal });
}

beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), "clarkcant-symbols-"));
  root = join(fixture, "project");
  mkdirSync(root);
  git("init", "--initial-branch=main");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/user.ts"), "export function getUserId() {}\n");
  commit();
});

afterEach(async () => {
  await settled();
  vi.unstubAllEnvs();
  await removeTestDirectory(fixture);
});

describe("local branch snapshot", () => {
  it("pins direct, unambiguous branch tips without checking out a branch or following later moves", async () => {
    const dev = git("rev-parse", "HEAD");
    git("branch", "feature/dev");
    writeFileSync(join(root, "src/user.ts"), "getUserID();\n");
    const main = commit();
    git("branch", "tagged");
    git("tag", "tagged");
    git("branch", "not+spoken");
    git("symbolic-ref", "refs/heads/alias", "refs/heads/main");
    git("update-ref", "refs/remotes/origin/remote", main);
    vi.stubEnv("GIT_DIR", join(fixture, "missing"));
    const index = readFileSync(join(root, ".git/index"));
    const first = await snapshot();
    expect(first).toEqual({
      repositoryId: managedRepositoryId(projectId, root), heads: new Map([["feature/dev", dev], ["main", main]]),
    });
    expect(readFileSync(join(root, ".git/index"))).toEqual(index);
    expect(git("branch", "--show-current")).toBe("main");
    git("branch", "-f", "feature/dev", main);
    expect((await snapshot())?.heads.get("feature/dev")).toBe(main);
    expect(first?.heads.get("feature/dev")).toBe(dev);
  });

  it("refuses an incomplete snapshot when the local branch limit is exceeded", async () => {
    const head = git("rev-parse", "HEAD");
    const input = Array.from({ length: 512 }, (_, n) => "create refs/heads/topic/" + n + " " + head + "\n").join("");
    execFileSync("git", ["update-ref", "--stdin"], { cwd: root, input, env });
    expect(await snapshot()).toBeUndefined();
  });

  it("drops a cancelled observation before or during metadata checks", async () => {
    expect(await snapshot(AbortSignal.abort())).toBeUndefined();
    const controller = new AbortController();
    const observation = snapshot(controller.signal);
    controller.abort();
    expect(await observation).toBeUndefined();
  });
});

describe("project symbol locations", () => {
  it("keeps literal Unicode, space and package paths while suppressing private and misleading names", async () => {
    mkdirSync(join(root, "src/@team"));
    writeFileSync(join(root, "src/@team/利用者 ID.ts"), "getUserID();\n");
    writeFileSync(join(root, "src/our private copy.ts"), "getUserID();\n");
    writeFileSync(join(root, "src/hidden\u202ename.ts"), "getUserID();\n");
    writeFileSync(join(root, "src/person@example.org.ts"), "getUserID();\n");
    commit();
    expect((await inspect())?.matches).toEqual([
      { symbol: "getUserID", path: "src/@team/利用者 ID.ts" }, { symbol: "getUserId", path: "src/user.ts" },
    ]);
  });

  it("inspects the requested commit without checking it out and exposes only whole occurrences and relative paths", async () => {
    git("switch", "-qc", "dev");
    writeFileSync(join(root, "src/api.ts"), "getUserID(getUserID()); getUserId(); // confidential source\n");
    writeFileSync(join(root, "src/other.ts"), "mygetUserID getUserID2 getUserId_ $getUserId getUserID$ ĐgetUserId getUserIdĐ GETUSERID\n");
    writeFileSync(join(root, "README.md"), "getUserID\n");
    writeFileSync(join(root, "src/bin.ts"), "\0getUserID\n");
    writeFileSync(join(root, "src/.hidden.ts"), "getUserID\n");
    writeFileSync(join(root, "src/credentials.ts"), "getUserID\n");
    writeFileSync(join(root, "src/server.private.ts"), "getUserID\n");
    writeFileSync(join(root, "src/key-abcdefghij.ts"), "getUserID\n");
    const dev = commit();
    git("switch", "-q", "main");
    const main = git("rev-parse", "HEAD");
    const index = readFileSync(join(root, ".git/index"));
    vi.stubEnv("GIT_DIR", join(root, "absent"));
    const result = await inspect({ branch: "dev", spellings: [...spellings, "getUserId"] });
    expect(result).toEqual({
      repositoryId: managedRepositoryId(projectId, root), branch: "dev", head: dev,
      matches: [
        { symbol: "getUserID", path: "src/api.ts" }, { symbol: "getUserId", path: "src/api.ts" },
        { symbol: "getUserId", path: "src/user.ts" },
      ],
    });
    expect(await inspect()).toEqual({
      repositoryId: result!.repositoryId, branch: "main", head: main, matches: [{ symbol: "getUserId", path: "src/user.ts" }],
    });
    expect(readFileSync(join(root, ".git/index"))).toEqual(index);
    expect(readFileSync(join(root, ".git/HEAD"), "utf8").trim()).toBe("ref: refs/heads/main");
    expect(existsSync(join(root, "src/api.ts"))).toBe(false);
  });

  it("ignores tracked link blobs and refuses to borrow a linked checkout's Git directory", async () => {
    git("switch", "-qc", "dev");
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: "getUserID", encoding: "utf8", env }).trim();
    git("update-index", "--add", "--cacheinfo", "120000," + blob + ",src/link.ts");
    git("commit", "-m", "Add link");
    git("switch", "-q", "main");
    expect((await inspect({ branch: "dev" }))?.matches).toEqual([{ symbol: "getUserId", path: "src/user.ts" }]);
    const linked = join(root, "linked");
    git("worktree", "add", "-q", "-b", "other", linked);
    expect(await inspect({ root: linked })).toBeUndefined();
    expect(await inspect({ root: join(root, "src") })).toBeUndefined();
  });

  it("distinguishes an empty search from a missing, ambiguous or detached branch", async () => {
    expect((await inspect({ spellings: ["readFile", "ReadFile"] }))?.matches).toEqual([]);
    for (const branch of ["dev", "HEAD", "refs/heads/main", "--all", "main^", "main@{0}", "main:src/user.ts"]) {
      expect(await inspect({ branch })).toBeUndefined();
    }
    git("tag", "main");
    expect(await inspect({ branch: "main" })).toBeUndefined();
    git("switch", "-q", "--detach");
    expect(await inspect()).toBeUndefined();
  });

  it("rejects repository metadata that redirects the checkout or borrows an external object store", async () => {
    git("config", "core.worktree", "../src");
    expect(await inspect()).toBeUndefined();
    expect(await snapshot()).toBeUndefined();
    git("config", "--unset", "core.worktree");
    writeFileSync(join(root, ".git/objects/info/alternates"), "../../other/objects\n");
    expect(await inspect()).toBeUndefined();
    expect(await snapshot()).toBeUndefined();
  });

  it("rejects a loose object directory redirected beyond the approved repository", async () => {
    const blob = git("rev-parse", "HEAD:src/user.ts");
    const bucket = join(root, ".git/objects", blob.slice(0, 2));
    const borrowed = join(fixture, "borrowed");
    renameSync(bucket, borrowed);
    symlinkSync(borrowed, bucket, process.platform === "win32" ? "junction" : "dir");
    expect(await inspect()).toBeUndefined();
  });

  it("rejects a redirected ref directory even when the branch still names a valid commit", async () => {
    git("branch", "topic/dev");
    const refs = join(root, ".git/refs/heads/topic");
    const borrowed = join(fixture, "borrowed");
    renameSync(refs, borrowed);
    symlinkSync(borrowed, refs, process.platform === "win32" ? "junction" : "dir");
    expect(await inspect({ branch: "topic/dev" })).toBeUndefined();
    expect(await snapshot()).toBeUndefined();
  });

  it("checks metadata inside packs before reading a packed commit", async () => {
    git("repack", "-ad");
    expect((await inspect())?.matches).toHaveLength(1);
    const dir = join(root, ".git/objects/pack");
    const pack = join(dir, readdirSync(dir).find((file) => file.endsWith(".pack"))!);
    const borrowed = join(fixture, "borrowed.pack");
    renameSync(pack, borrowed);
    symlinkSync(borrowed, pack, "file");
    expect(await inspect()).toBeUndefined();
  });

  it("refuses hidden index changes and re-observes a changed branch instead of retaining old paths", async () => {
    const previous = await inspect();
    git("update-index", "--assume-unchanged", "src/user.ts");
    writeFileSync(join(root, "src/user.ts"), "getUserID();\n");
    expect(await inspect()).toBeUndefined();
    git("update-index", "--no-assume-unchanged", "src/user.ts");
    expect(await inspect()).toBeUndefined();
    const next = commit();
    expect(previous?.head).toBeDefined();
    expect(next).not.toBe(previous?.head);
    expect(await inspect()).toMatchObject({ head: next, matches: [{ symbol: "getUserID", path: "src/user.ts" }] });
  });

  it("rejects a same-size spelling edit and a staged change hidden by restoring the working file", async () => {
    const file = join(root, "src/user.ts");
    const original = readFileSync(file, "utf8");
    writeFileSync(file, original.replace("getUserId", "getUserID"));
    expect(await inspect({ branch: "main" })).toBeUndefined();
    git("add", "src/user.ts");
    writeFileSync(file, original);
    expect(await inspect({ branch: "main" })).toBeUndefined();
  });

  it("never verifies a current occurrence through a redirected parent even when its bytes still match", async () => {
    const source = join(root, "src");
    const outside = join(fixture, "outside");
    renameSync(source, outside);
    symlinkSync(outside, source, process.platform === "win32" ? "junction" : "dir");
    expect(await inspect()).toBeUndefined();
  });

  it("never runs checkout, clean or text conversion commands from the repository", async () => {
    writeFileSync(join(root, ".gitattributes"), "*.ts filter=test diff=test\n");
    commit();
    writeFileSync(join(root, ".git/hooks/post-checkout"), "#!/bin/sh\necho ran > hook-marker\n", { mode: 0o755 });
    git("config", "diff.test.textconv", "echo ran > conversion-marker");
    expect((await inspect())?.matches).toHaveLength(1);
    git("config", "filter.test.smudge", "echo ran > smudge-marker");
    git("config", "filter.test.clean", "echo ran > clean-marker");
    writeFileSync(join(root, "src/user.ts"), "getUserID();\n");
    expect(await inspect()).toBeUndefined();
    for (const kind of ["hook", "conversion", "smudge", "clean"]) expect(existsSync(join(root, kind + "-marker"))).toBe(false);
  });

  it("does not turn an incomplete scan into a single spelling", async () => {
    writeFileSync(join(root, "src/large.ts"), "getUserID();\n" + " ".repeat(1024 * 1024));
    commit();
    expect(await inspect()).toBeUndefined();
    writeFileSync(join(root, "src/large.ts"), "");
    for (let i = 0; i < 16; i++) writeFileSync(join(root, "src/a" + i + ".ts"), "getUserID();\n");
    commit();
    expect(await inspect()).toBeUndefined();
  });

  it("rejects invalid spellings and cancellation before or during the read", async () => {
    for (const invalid of [["a"], ["a", "a"], ["getUserId", "deleteUser"], ["a.b", "A.b"], Array(9).fill("a")]) {
      expect(await inspect({ spellings: invalid })).toBeUndefined();
    }
    expect(await inspect({ signal: AbortSignal.abort() })).toBeUndefined();
    const controller = new AbortController();
    const read = inspect({ signal: controller.signal });
    controller.abort();
    expect(await read).toBeUndefined();
  });
});
