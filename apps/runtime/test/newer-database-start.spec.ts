import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIGRATIONS, migrate, openDatabase } from "@clarkcant/storage";
import { afterEach, beforeEach, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

const MAIN = join(import.meta.dirname, "..", "src", "main.ts");

let dir: string;

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "clarkcant-newer-start-")); });
afterEach(() => removeTestDirectory(dir));

it("stops a node whose data a newer Clark wrote, in words a person can act on, and changes nothing", () => {
  const path = join(dir, "node.sqlite");
  const db = openDatabase({ path });
  migrate(db);
  const newer = MIGRATIONS.at(-1)!.version + 1;
  // A step past this version that it cannot follow: the oldest build that may open the data is the newer one.
  db.exec(`PRAGMA user_version = ${String(newer)}; PRAGMA application_id = ${String(newer + 1)}; PRAGMA wal_checkpoint(TRUNCATE)`);
  db.close();
  const before = readFileSync(path);

  const started = spawnSync(process.execPath, [MAIN, "--no-env-file", "--data-dir", dir, "--port", "0"], {
    cwd: dir, encoding: "utf8", timeout: 60_000,
  });

  expect(started.status).toBe(2);
  // In both languages, because the person's choice of one is in the database this node will not read.
  expect(started.stderr).toContain("newer version of Clark");
  expect(started.stderr).toContain("phiên bản Clark mới hơn");
  expect(started.stderr).toContain(dir);
  expect(started.stderr).not.toMatch(/\n\s+at /u);
  expect(readFileSync(path).equals(before)).toBe(true);
  // Not even an identity is made for data this node cannot use.
  expect(existsSync(join(dir, "identity.json"))).toBe(false);
}, 90_000);
