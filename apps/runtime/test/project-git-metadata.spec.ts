import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import type { Instant } from "@clarkcant/contracts";
import { findProjectByPath, migrate, openDatabase } from "@clarkcant/storage";

import { indexDirectoryPath, type ProjectFinderDeps, refreshProjectIndex } from "../src/project-finder.ts";

const origin = "git@github.com:example/Atlas.git";
const config = `[remote "origin"]\n\turl = ${origin}\n`;

let dir: string;
let root: string;
let outside: string;
let deps: ProjectFinderDeps;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-git-metadata-"));
  root = join(dir, "approved");
  outside = join(dir, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(outside, "config"), '[remote "origin"]\n\turl = https://example.org/outside.git\n');
  const db = openDatabase({ path: ":memory:" });
  migrate(db);
  let counter = 0;
  deps = {
    db,
    nodeId: "node_local",
    now: () => "2026-09-17T05:00:00.000Z" as Instant,
    newId: (prefix) => `${prefix}_${++counter}`,
    roots: () => [root],
    ignore: () => [],
    home: () => root,
  };
});

afterEach(() => {
  deps.db.close();
  rmSync(dir, { recursive: true, force: true });
});

function configPath(name: string) {
  const git = join(root, name, ".git");
  mkdirSync(git, { recursive: true });
  return join(git, "config");
}

it.each(["automatic", "explicit"])("keeps only direct, bounded origins during %s indexing", async (mode) => {
  writeFileSync(configPath("direct"), config);
  writeFileSync(configPath("limit"), config.padEnd(64 * 1024, " "));
  mkdirSync(join(root, "junction"));
  symlinkSync(outside, join(root, "junction", ".git"), "junction");
  symlinkSync(join(outside, "config"), configPath("symlink"), "file");
  linkSync(join(outside, "config"), configPath("hardlink"));
  writeFileSync(configPath("large"), config.padEnd(64 * 1024 + 1, " "));
  mkdirSync(configPath("directory"));
  configPath("missing");
  mkdirSync(join(root, "worktree"));
  writeFileSync(join(root, "worktree", ".git"), `gitdir: ${outside}\n`);

  if (mode === "automatic") await refreshProjectIndex(deps);
  const valid = ["direct", "limit"];
  for (const name of [...valid, "junction", "symlink", "hardlink", "large", "directory", "missing", "worktree"]) {
    const path = join(root, name);
    if (mode === "explicit") expect(indexDirectoryPath(deps, path).ok).toBe(true);
    const project = findProjectByPath(deps.db, deps.nodeId, path);
    expect(project?.markers, name).toContain(".git");
    expect.soft(project?.gitRemote, name).toBe(valid.includes(name) ? origin : undefined);
  }
});

it("drops a stale origin when only the config is redirected between incremental scans", async () => {
  const file = configPath("direct");
  const path = join(root, "direct");
  writeFileSync(file, config);
  await refreshProjectIndex(deps);
  const before = findProjectByPath(deps.db, deps.nodeId, path);
  expect(before?.gitRemote).toBe(origin);

  unlinkSync(file);
  symlinkSync(join(outside, "config"), file, "file");
  await refreshProjectIndex(deps);
  expect(findProjectByPath(deps.db, deps.nodeId, path)).toMatchObject({
    projectId: before?.projectId, mtime: before?.mtime, gitRemote: undefined,
  });
});
