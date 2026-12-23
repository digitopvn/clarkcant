import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Instant } from "@clarkcant/contracts";

import { type Database, openDatabase } from "../src/db.ts";
import { migrate } from "../src/migrate.ts";
import {
  type NewSavedToolVersion,
  appendSavedToolVersion,
  getSavedTool,
  getSavedToolVersion,
  insertSavedTool,
  listSavedToolNames,
  listSavedToolVersions,
  listSavedTools,
  setSavedToolDeleted,
} from "../src/repositories/index.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

const at = (minute: number) => `2026-12-01T09:0${String(minute)}:00.000Z` as Instant;
const entry = (name: string, extra: Partial<NewSavedToolVersion> = {}): NewSavedToolVersion => ({ origin: "saved", name, schemaVersion: 1, document: { name }, ...extra });

let dir: string;
let path: string;
let db: Database;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-saved-tools-"));
  path = join(dir, "node.sqlite");
  db = openDatabase({ path });
  migrate(db);
  insertSavedTool(db, { toolId: "tool_a", ownerPrincipalId: "owner", first: entry("one"), at: at(1) });
});
afterEach(async () => {
  db.close();
  await removeTestDirectory(dir);
});

describe("saved tools", () => {
  it("answers only their owner", () => {
    expect(listSavedTools(db, "owner").map((tool) => tool.toolId)).toEqual(["tool_a"]);
    expect(listSavedTools(db, "someone")).toEqual([]);
    expect(getSavedTool(db, "tool_a", "someone")).toBeUndefined();
    expect(appendSavedToolVersion(db, { toolId: "tool_a", ownerPrincipalId: "someone", expectedVersion: 1, entry: entry("two"), at: at(2) })).toBeUndefined();
    expect(setSavedToolDeleted(db, { toolId: "tool_a", ownerPrincipalId: "someone", deleted: true, at: at(2) })).toBe(false);
  });

  it("adds a version only on top of the one the writer read, and keeps the ones before after a restart", () => {
    const add = (expectedVersion: number, name: string) =>
      appendSavedToolVersion(db, { toolId: "tool_a", ownerPrincipalId: "owner", expectedVersion, entry: entry(name, { origin: "restored", fromVersion: 1 }), at: at(2) });
    expect(add(1, "two")).toBe(2);
    expect(add(1, "late")).toBeUndefined();
    db.close();
    db = openDatabase({ path });
    expect(getSavedTool(db, "tool_a", "owner")).toMatchObject({ currentVersion: 2, updatedAt: at(2) });
    expect(listSavedToolVersions(db, "tool_a")).toEqual([
      { toolId: "tool_a", version: 2, origin: "restored", fromVersion: 1, name: "two", schemaVersion: 1, createdAt: at(2) },
      { toolId: "tool_a", version: 1, origin: "saved", name: "one", schemaVersion: 1, createdAt: at(1) },
    ]);
    expect(getSavedToolVersion(db, "tool_a", 1)?.document).toEqual({ name: "one" });
  });

  it("names every tool its owner has by its newest name, and no one else's or a deleted one", () => {
    appendSavedToolVersion(db, { toolId: "tool_a", ownerPrincipalId: "owner", expectedVersion: 1, entry: entry("renamed"), at: at(2) });
    insertSavedTool(db, { toolId: "tool_b", ownerPrincipalId: "owner", first: entry("other"), at: at(3) });
    insertSavedTool(db, { toolId: "tool_c", ownerPrincipalId: "someone", first: entry("theirs"), at: at(3) });
    setSavedToolDeleted(db, { toolId: "tool_b", ownerPrincipalId: "owner", deleted: true, at: at(4) });
    expect(listSavedToolNames(db, "owner")).toEqual([{ toolId: "tool_a", name: "renamed" }]);
  });

  it("never changes a version once it is written", () => {
    expect(() => db.prepare("UPDATE saved_tool_versions SET document = '{}' WHERE tool_id = 'tool_a'").run()).toThrow("a saved version is never changed");
  });

  it("takes a deleted tool out of every read and brings it back whole", () => {
    const remove = (deleted: boolean) => setSavedToolDeleted(db, { toolId: "tool_a", ownerPrincipalId: "owner", deleted, at: at(3) });
    expect(remove(true)).toBe(true);
    expect(remove(true)).toBe(false);
    expect([listSavedTools(db, "owner"), getSavedTool(db, "tool_a", "owner")]).toEqual([[], undefined]);
    expect(remove(false)).toBe(true);
    expect(getSavedTool(db, "tool_a", "owner")?.currentVersion).toBe(1);
  });

  it("erases a deleted tool and all its versions a month later, and not a day sooner or for anyone else", () => {
    const later = (days: number) => new Date(Date.parse(at(3)) + days * 24 * 60 * 60_000).toISOString() as Instant;
    const add = (toolId: string, ownerPrincipalId: string, when: Instant) => insertSavedTool(db, { toolId, ownerPrincipalId, first: entry(toolId), at: when });
    add("tool_b", "someone", at(2));
    setSavedToolDeleted(db, { toolId: "tool_a", ownerPrincipalId: "owner", deleted: true, at: at(3) });
    setSavedToolDeleted(db, { toolId: "tool_b", ownerPrincipalId: "someone", deleted: true, at: at(3) });
    add("tool_c", "owner", later(29));
    expect(getSavedToolVersion(db, "tool_a", 1)).toBeDefined();
    add("tool_d", "owner", later(31));
    expect([getSavedToolVersion(db, "tool_a", 1), getSavedTool(db, "tool_a", "owner", { deleted: true })]).toEqual([undefined, undefined]);
    expect(getSavedToolVersion(db, "tool_b", 1)).toBeDefined();
    expect(listSavedTools(db, "owner").map((tool) => tool.toolId)).toEqual(["tool_d", "tool_c"]);
  });
});
