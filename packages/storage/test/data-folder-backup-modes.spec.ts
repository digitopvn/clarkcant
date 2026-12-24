import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { backUpDataFolder, checkDataFolderBackup, closeDatabase, migrate, openDatabase } from "../src/index.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/** A disk without modes, as WSL shows a Windows one: files can be made and written, and changing a mode is refused. */
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, chmodSync: vi.fn(() => { throw Object.assign(new Error("EPERM: operation not permitted, chmod"), { code: "EPERM" }); }) };
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clark-backup-modes-"));
});

afterEach(async () => {
  await removeTestDirectory(dir);
});

it("copies to a disk that has no modes to set", () => {
  const data = join(dir, "data");
  mkdirSync(join(data, "worktrees"), { recursive: true });
  writeFileSync(join(data, "identity.json"), JSON.stringify({ nodeId: "node_1", label: "my clark" }));
  writeFileSync(join(data, "worktrees", "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
  const db = openDatabase({ path: join(data, "node.sqlite") });
  migrate(db);
  closeDatabase(db);

  const backup = backUpDataFolder({ dataDir: data, into: join(dir, "windows"), now: () => "2026-12-24T13:30:05.123Z" });

  expect(chmodSync).toHaveBeenCalled();
  expect(backup.unread).toEqual([]);
  expect(existsSync(join(backup.folder, "files", "worktrees", "run.sh"))).toBe(true);
  expect(checkDataFolderBackup(backup.folder)).toEqual(backup);
});
