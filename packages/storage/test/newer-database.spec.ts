import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DatabaseIsNewerError, MIGRATIONS, currentSchemaVersion, migrate, openDatabase } from "../src/index.ts";

/**
 * A database written by a newer Clark, opened by an older one.
 *
 * There is no way back down, and what the newer one stored may not mean the same here. So it is refused as it is found:
 * a downgrade someone tried must leave the data exactly as the newer Clark needs it.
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
  db.exec(`CREATE TABLE from_the_future (id TEXT); PRAGMA user_version = ${String(version)}; PRAGMA wal_checkpoint(TRUNCATE)`);
  db.close();
}

describe("opening a database a newer version wrote", () => {
  it("is refused with both versions named, and leaves the file as it was", () => {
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
