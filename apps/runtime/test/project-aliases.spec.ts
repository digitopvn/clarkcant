import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { instantSchema } from "@clarkcant/contracts";
import { managedRepositoryId } from "@clarkcant/project-work";
import { getProject, migrate, openDatabase, searchProjects, upsertProject, type ProjectRecord } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { projectAliases } from "../src/project-aliases.ts";
import { indexDirectoryPath, markProjectUsed, refreshProjectIndex, resolveCommandFolder, type ProjectFinderDeps } from "../src/project-finder.ts";

const at = instantSchema.parse("2026-12-16T02:00:00.000Z");
let root: string;
let deps: ProjectFinderDeps;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "clarkcant-aliases-"));
  const db = openDatabase({ path: join(root, "index.sqlite") });
  migrate(db);
  let next = 0;
  deps = {
    db, nodeId: "node_local", now: () => at, newId: (prefix) => `${prefix}_${++next}`,
    roots: () => [root], ignore: () => [], home: () => root,
  };
});

afterEach(() => {
  deps.db.close();
  rmSync(root, { recursive: true, force: true });
});

function selection(project: ProjectRecord) {
  return { ...project, repositoryId: managedRepositoryId(project.projectId, project.path) };
}

function register(name: string) {
  const path = join(root, name);
  mkdirSync(join(path, ".git"), { recursive: true });
  const result = indexDirectoryPath(deps, path);
  if (!result.ok) throw new Error(result.message);
  return selection(getProject(deps.db, result.projectId)!);
}

describe("local project aliases", () => {
  it("accepts only the full current alias when choosing a command directory", async () => {
    const project = register("WestLab");
    const alias = "Đám Mây";
    expect(projectAliases(deps, project, { kind: "add", alias }).ok).toBe(true);
    expect(await resolveCommandFolder(deps, "Mây")).toMatchObject({ status: "ask" });
    expect(await resolveCommandFolder(deps, alias)).toMatchObject({ status: "resolved", cwd: project.path });
    renameSync(project.path, join(root, "previous"));
    mkdirSync(join(project.path, ".git"), { recursive: true });
    expect(await resolveCommandFolder(deps, alias)).toMatchObject({ status: "ask" });
  });

  it("keeps additions during a full scan and removals during incremental reindexing", async () => {
    const project = register("WestLab");
    markProjectUsed(deps, project.projectId);
    const full = refreshProjectIndex(deps, { full: true });
    const alias = "Đám Mây";
    expect(projectAliases(deps, project, { kind: "add", alias: "  Đám   Mây ".normalize("NFD") }))
      .toEqual({ ok: true, aliases: [alias] });
    await full;

    deps.db.close();
    deps.db = openDatabase({ path: join(root, "index.sqlite") });
    expect(getProject(deps.db, project.projectId)?.aliasRepositoryId).toBe(project.repositoryId);
    expect(projectAliases(deps, project, { kind: "list" })).toEqual({ ok: true, aliases: [alias] });
    expect(searchProjects(deps.db, deps.nodeId, alias)).toMatchObject([{ how: "alias", project: { projectId: project.projectId } }]);
    expect(searchProjects(deps.db, deps.nodeId, "Mây")).toMatchObject([{ how: "search" }]);

    writeFileSync(join(project.path, "package.json"), "{}");
    utimesSync(project.path, new Date(at), new Date(at));
    const incremental = refreshProjectIndex(deps);
    expect(projectAliases(deps, project, { kind: "remove", alias })).toEqual({ ok: true, aliases: [] });
    await incremental;
    expect(getProject(deps.db, project.projectId)).toMatchObject({
      aliases: [], lastUsedAt: at, markers: expect.arrayContaining(["package.json"]),
    });
    expect(getProject(deps.db, project.projectId)).not.toHaveProperty("aliasRepositoryId");
    expect(searchProjects(deps.db, deps.nodeId, alias)).toEqual([]);
  });

  it.each(["checkout", ".git directory"])("suspends all aliases after replacing the %s until each old name is removed", (replaced) => {
    const original = register("WestLab");
    const stored = () => getProject(deps.db, original.projectId)!;
    const names = ["Đám Mây", "Cloud"];
    for (const alias of names) expect(projectAliases(deps, original, { kind: "add", alias }).ok).toBe(true);
    expect(stored()).toMatchObject({ aliases: names, aliasRepositoryId: original.repositoryId });

    const git = join(original.path, ".git");
    renameSync(replaced === "checkout" ? original.path : git, join(root, "previous"));
    mkdirSync(git, { recursive: true });
    const current = selection(stored());
    expect(current.repositoryId).not.toBe(original.repositoryId);
    const add = { kind: "add", alias: "New Name" } as const;
    expect(projectAliases(deps, current, { kind: "list" })).toEqual({ ok: true, suspended: true, aliases: names });
    expect(projectAliases(deps, current, add)).toEqual({ ok: false, reason: "replaced" });
    expect(projectAliases(deps, current, { kind: "remove", alias: "cloud" })).toEqual({ ok: false, reason: "missing" });
    expect(stored()).toMatchObject({ aliases: names, aliasRepositoryId: original.repositoryId });

    expect(projectAliases(deps, current, { kind: "remove", alias: "Cloud" }))
      .toEqual({ ok: true, suspended: true, aliases: ["Đám Mây"] });
    expect(stored()).toMatchObject({ aliases: ["Đám Mây"], aliasRepositoryId: original.repositoryId });
    expect(projectAliases(deps, current, add)).toEqual({ ok: false, reason: "replaced" });
    expect(projectAliases(deps, current, { kind: "remove", alias: "Đám Mây" }))
      .toEqual({ ok: true, suspended: true, aliases: [] });
    expect(stored()).not.toHaveProperty("aliasRepositoryId");
    expect(projectAliases(deps, current, { kind: "list" })).toEqual({ ok: true, aliases: [] });
    expect(projectAliases(deps, current, add)).toEqual({ ok: true, aliases: [add.alias] });
    expect(stored()).toMatchObject({ aliases: [add.alias], aliasRepositoryId: current.repositoryId });
  });

  it("reserves every local project name and alias across case, spacing and Unicode forms", () => {
    const west = register("WestLab");
    const east = register("EastLab");
    const alias = "Đám Mây";
    expect(projectAliases(deps, west, { kind: "add", alias })).toEqual({ ok: true, aliases: [alias] });
    expect(projectAliases(deps, west, { kind: "add", alias: alias.toLowerCase() })).toEqual({ ok: false, reason: "conflict" });
    for (const name of ["westlab", "EASTLAB", "ĐÁM   MÂY".normalize("NFD")]) {
      expect(projectAliases(deps, east, { kind: "add", alias: name })).toEqual({ ok: false, reason: "conflict" });
    }
    expect(projectAliases(deps, east, { kind: "remove", alias })).toEqual({ ok: false, reason: "missing" });
    expect(projectAliases(deps, west, { kind: "list" })).toEqual({ ok: true, aliases: [alias] });
    expect(projectAliases(deps, east, { kind: "list" })).toEqual({ ok: true, aliases: [] });
  });

  it("rejects stale selections and never borrows a name or edits an index from another node", () => {
    const project = register("WestLab");
    const action = { kind: "add", alias: "Phòng Lab" } as const;
    for (const mismatch of [{ projectId: "gone" }, { name: "Previous" }, { path: root }, { repositoryId: "" }]) {
      expect(projectAliases(deps, { ...project, ...mismatch }, action)).toEqual({ ok: false, reason: "stale" });
    }
    const remote = { ...getProject(deps.db, project.projectId)!, projectId: "remote", nodeId: "node_remote", aliases: [action.alias] };
    upsertProject(deps.db, remote);
    expect(projectAliases(deps, selection(remote), { kind: "list" })).toEqual({ ok: false, reason: "stale" });
    expect(projectAliases(deps, selection(remote), { kind: "remove", alias: action.alias })).toEqual({ ok: false, reason: "stale" });
    expect(projectAliases(deps, project, action)).toEqual({ ok: true, aliases: [action.alias] });
    expect(getProject(deps.db, remote.projectId)).toEqual(remote);
  });

  it("refuses unsafe or ambiguous terms and still lets the owner remove older aliases verbatim", () => {
    const project = register("WestLab");
    const secret = ["sk", "a".repeat(14)].join("-");
    for (const alias of [
      "", "ab", "123", "#789", "a b c d e", "á".repeat(81), secret,
      "one\ntwo", "a/b", "a\\b", "a\u202eb", "A hoặc B", "not West",
    ]) {
      expect(projectAliases(deps, project, { kind: "add", alias })).toEqual({ ok: false, reason: "invalid" });
    }
    expect(projectAliases(deps, project, { kind: "list" })).toEqual({ ok: true, aliases: [] });
    const old = " Lab / West ";
    const aliases = [old, "One", "Two", "Three", "Four", "Five", "Six", "Seven"];
    upsertProject(deps.db, { ...project, aliases });
    expect(projectAliases(deps, project, { kind: "list" })).toEqual({ ok: true, aliases });
    expect(projectAliases(deps, project, { kind: "add", alias: "New" })).toEqual({ ok: false, reason: "limit" });
    expect(projectAliases(deps, project, { kind: "remove", alias: old })).toEqual({ ok: true, aliases: aliases.slice(1) });
    expect(getProject(deps.db, project.projectId)).not.toHaveProperty("aliasRepositoryId");
  });
});
