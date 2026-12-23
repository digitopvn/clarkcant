import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  DatabaseIsNewerError,
  MIGRATIONS,
  type Migration,
  checkRestoreCompatibility,
  createBackup,
  currentSchemaVersion,
  migrate,
  oldestBuildFor,
  openDatabase,
  recordedOldestBuild,
} from "../src/index.ts";

/**
 * A database written by a newer Clark, opened by an older one.
 *
 * The database says which build is the oldest that may open it. A newer step that only added what this build never reads
 * leaves that alone, and going back works. Past any other step what the newer one stored may not mean the same here, so it
 * is refused as it is found: a downgrade someone tried must leave the data exactly as the newer Clark needs it.
 */

const LATEST = MIGRATIONS.at(-1)!.version;

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-newer-db-"));
  path = join(dir, "node.sqlite");
});

afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function writtenBy(version: number): void {
  const db = openDatabase({ path });
  migrate(db);
  // As a build before the record would have left it.
  db.exec(`CREATE TABLE from_the_future (id TEXT); PRAGMA user_version = ${String(version)}; PRAGMA application_id = 0; PRAGMA wal_checkpoint(TRUNCATE)`);
  db.close();
}

/** This build's steps and one more, as the version after it would have them. */
const and = (steps: readonly Migration[], reversible: boolean): Migration[] => {
  const version = steps.at(-1)!.version + 1;
  return [...steps, { version, name: `later-${String(version)}`, reversible, up: (db) => db.exec(`CREATE TABLE later_${String(version)} (id TEXT)`) }];
};

describe("opening a database a newer version wrote", () => {
  it("is opened when every step since only added something, and written to without losing what the newer version needs", () => {
    const newer = and(and(MIGRATIONS, true), true);
    const db = openDatabase({ path });
    migrate(db, newer);
    db.exec("INSERT INTO later_" + String(LATEST + 1) + " VALUES ('kept')");
    // This build goes on working on it, and claims neither the version nor the record for itself.
    expect(migrate(db)).toEqual({ from: LATEST + 2, to: LATEST + 2, applied: [] });
    expect(recordedOldestBuild(db)).toBe(oldestBuildFor(LATEST));
    const manifest = createBackup({ db, destination: join(dir, "backup"), now: () => "2026-12-23T00:00:00.000Z" });
    expect(checkRestoreCompatibility(manifest, LATEST)).toEqual({ ok: true, action: "none" });
    expect(checkRestoreCompatibility(manifest, oldestBuildFor(LATEST) - 1)).toMatchObject({ ok: false });
    // The newer one finds its own rows, with nothing to do again.
    expect(migrate(db, newer).applied).toEqual([]);
    expect(db.prepare("SELECT id FROM later_" + String(LATEST + 1)).all()).toHaveLength(1);
    db.close();
  });

  it("is refused once a step changed what this build reads, whatever only added something after it", () => {
    const db = openDatabase({ path });
    migrate(db, and(and(MIGRATIONS, false), true));
    expect(recordedOldestBuild(db)).toBe(LATEST + 1);
    expect(() => migrate(db)).toThrow(DatabaseIsNewerError);
    expect(currentSchemaVersion(db)).toBe(LATEST + 2);
    db.close();
  });

  it("writes the oldest build down in a database that needed no step and did not say", () => {
    const db = openDatabase({ path });
    migrate(db);
    db.exec("PRAGMA application_id = 0");
    expect(recordedOldestBuild(db)).toBeUndefined();
    expect(migrate(db).applied).toEqual([]);
    expect(recordedOldestBuild(db)).toBe(oldestBuildFor(LATEST));
    db.close();
  });

  it("is refused when it does not say, with both versions named, and leaves the file as it was", () => {
    writtenBy(LATEST + 3);
    const before = readFileSync(path);
    const db = openDatabase({ path });
    let refused: unknown;
    try { migrate(db); } catch (cause) { refused = cause; }
    expect(refused).toBeInstanceOf(DatabaseIsNewerError);
    expect(refused).toMatchObject({ found: LATEST + 3, supported: LATEST });
    expect((refused as Error).message).toContain(String(LATEST + 3));
    expect(currentSchemaVersion(db)).toBe(LATEST + 3);
    db.close();
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it("opens one at the version this build knows, and brings an older one up to it", () => {
    writtenBy(LATEST);
    const db = openDatabase({ path });
    expect(migrate(db)).toEqual({ from: LATEST, to: LATEST, applied: [] });
    db.close();
    const fresh = openDatabase({ path: ":memory:" });
    expect(migrate(fresh, MIGRATIONS.slice(0, 5)).to).toBe(5);
    expect(migrate(fresh).to).toBe(LATEST);
    fresh.close();
  });
});
