import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Database, openDatabase, oneRow, allRows } from "./db.ts";
import { MIGRATIONS, currentSchemaVersion } from "./migrate.ts";

/**
 * Consistent backup and restore.
 *
 * The blueprint forbids the tempting shortcut of copying `*.sqlite`, `-wal` and
 * `-shm` with a shell script and calling the result a backup: a live WAL database
 * copied while a writer is active can restore to a torn state that opens without
 * complaint and is silently wrong.
 *
 * The correct primitive is SQLite's own `VACUUM INTO`, which takes a read
 * transaction and writes a complete, consistent database file.
 *
 * Whether this build may open a copy is not asked here. The copy says so itself, wherever it came from, and `migrate`
 * reads that when the node opens its data: it brings an older one forward and refuses one a newer build changed.
 */

export interface BackupManifest {
  createdAt: string;
  schemaVersion: number;
  /** Digest of the backup file, so a restore can be verified before it is used. */
  digest: string;
  bytes: number;
  /** Table row counts, so a restore can be checked rather than assumed. */
  tableCounts: Record<string, number>;
  /** Migration names contained in the backup, for version-drift detection (T69). */
  migrations: string[];
  /** Key material is not in the database and must be backed up separately. */
  vaultKeyBackedUpSeparately: true;
}

/** Read in pieces: a database can be larger than what fits in one buffer. */
export function digestOfFile(path: string): string {
  const file = openSync(path, "r");
  try {
    return digestOfOpened(file);
  } finally {
    closeSync(file);
  }
}

/** The digest of what is left to read of an open file. */
export function digestOfOpened(file: number): string {
  const hash = createHash("sha256");
  const piece = Buffer.allocUnsafe(1 << 20);
  for (let read = readSync(file, piece); read > 0; read = readSync(file, piece)) hash.update(piece.subarray(0, read));
  return `sha256:${hash.digest("hex")}`;
}

/**
 * Virtual tables are left out: what they hold is in ordinary tables beside them, and reading one needs the extension that
 * made it, which only the node loads.
 */
function sortedTables(db: Database): string[] {
  const rows = allRows<{ name: string }>(
    db,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL %' ORDER BY name",
  );
  return rows.map((row) => row.name);
}

export function tableCounts(db: Database): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of sortedTables(db)) {
    // Identifiers cannot be bound as parameters; the value comes from
    // sqlite_master, not from user input, and is quoted defensively anyway.
    const row = oneRow<{ n: number }>(db, `SELECT COUNT(*) AS n FROM "${table.replaceAll('"', '""')}"`);
    counts[table] = Number(row?.n ?? 0);
  }
  return counts;
}

export interface CreateBackupOptions {
  /** Live database to snapshot. */
  db: Database;
  /** Directory the backup file and manifest are written into. */
  destination: string;
  /** Injected so the manifest is deterministic in tests. */
  now: () => string;
}

export function createBackup(options: CreateBackupOptions): BackupManifest {
  const { db, destination } = options;
  mkdirSync(destination, { recursive: true });

  const databasePath = join(destination, "backup.sqlite");
  rmSync(databasePath, { force: true });

  // VACUUM INTO takes a consistent read snapshot of the live database.
  // The path is a bound value here, so a directory name with quotes is safe.
  db.prepare("VACUUM INTO ?").run(databasePath);

  // Counted in the copy, never in `db`: another process may have written to that since the snapshot was taken, and a sound
  // copy would be refused later for the rows it cannot have.
  const copy = openDatabase({ path: databasePath, enableWal: false });
  let schemaVersion: number;
  let counts: Record<string, number>;
  try {
    schemaVersion = currentSchemaVersion(copy);
    counts = tableCounts(copy);
  } finally {
    copy.close();
  }

  const manifest: BackupManifest = {
    createdAt: options.now(),
    schemaVersion,
    digest: digestOfFile(databasePath),
    bytes: statSync(databasePath).size,
    tableCounts: counts,
    migrations: MIGRATIONS.filter((migration) => migration.version <= schemaVersion).map(
      (migration) => `${migration.version}:${migration.name}`,
    ),
    vaultKeyBackedUpSeparately: true,
  };

  writeFileSync(join(destination, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/**
 * A backup cannot be verified by opening it and checking that it does not throw:
 * SQLite will happily open a truncated or logically inconsistent file. Integrity
 * has to be asked for explicitly.
 */
export interface BackupVerification {
  ok: boolean;
  problems: string[];
  schemaVersion: number;
  tableCounts: Record<string, number>;
}

export function verifyBackup(destination: string): BackupVerification {
  const problems: string[] = [];
  const databasePath = join(destination, "backup.sqlite");
  const manifestPath = join(destination, "manifest.json");

  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as BackupManifest;
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return {
      ok: false,
      problems: [`backup manifest at ${manifestPath} could not be read or parsed: ${detail}`],
      schemaVersion: 0,
      tableCounts: {},
    };
  }

  /*
   * Hashed inside a try for the same reason the open below is: a backup interrupted between the database write
   * and the manifest write leaves a manifest pointing at nothing, and the operator deciding whether to restore
   * needs that answer rather than a thrown ENOENT.
   */
  let actualDigest: string;
  try {
    actualDigest = digestOfFile(databasePath);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return {
      ok: false,
      problems: [`the backup database at ${databasePath} could not be read: ${detail}`],
      schemaVersion: 0,
      tableCounts: {},
    };
  }
  if (actualDigest !== manifest.digest) {
    problems.push(
      `backup digest mismatch: manifest=${manifest.digest.slice(0, 16)}… actual=${actualDigest.slice(0, 16)}…`,
    );
  }

  /*
   * Opened inside a try, because a copy that cannot even be opened as a database is the most important case for
   * this function to report rather than throw on: the caller is deciding whether to restore from it, and an
   * exception here aborts that decision instead of telling the operator the backup is unusable. One byte corrupted
   * in the middle of a page is enough to reach this — which is what a backup truncated by a full disk looks like.
   *
   * Without WAL, because turning it on writes to the file: the first check would change the copy it vouches for, and every
   * later one would call it damaged.
   */
  let db: ReturnType<typeof openDatabase>;
  try {
    db = openDatabase({ path: databasePath, enableWal: false });
  } catch (cause) {
    problems.push(
      `the backup could not be opened as a SQLite database: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    return { ok: false, problems, schemaVersion: 0, tableCounts: {} };
  }
  try {
    let schemaVersion = 0;
    let counts: Record<string, number> = {};
    try {
      const integrity = oneRow<{ integrity_check: string }>(db, "PRAGMA integrity_check");
      if (integrity?.integrity_check !== "ok") {
        problems.push(`integrity_check reported: ${String(integrity?.integrity_check)}`);
      }
      const foreignKeys = allRows<Record<string, unknown>>(db, "PRAGMA foreign_key_check");
      if (foreignKeys.length > 0) {
        problems.push(`foreign_key_check reported ${foreignKeys.length} violation(s)`);
      }
      schemaVersion = currentSchemaVersion(db);
      counts = tableCounts(db);
    } catch (cause) {
      // A backup that cannot even be read is the most important case for this
      // function to report rather than throw on: the caller is deciding whether to
      // restore from it, and an exception here would abort the restore check
      // instead of telling the operator the backup is unusable.
      problems.push(
        `the backup could not be read as a SQLite database: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      return { ok: false, problems, schemaVersion: 0, tableCounts: {} };
    }

    for (const [table, expected] of Object.entries(manifest.tableCounts)) {
      if (counts[table] !== expected) {
        problems.push(`table ${table} restored ${String(counts[table])} rows but the manifest recorded ${expected}`);
      }
    }
    return { ok: problems.length === 0, problems, schemaVersion, tableCounts: counts };
  } finally {
    db.close();
  }
}
