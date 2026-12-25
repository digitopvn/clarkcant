import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  BEFORE_UPDATE, backUpDataFolder, backupsFolder, dataFolderInUse, DataFolderError, listDataFolderBackups, namesInBackups,
  type DataFolderBackup,
} from "./data-folder-backup.ts";
import { openDatabase } from "./db.ts";
import { currentSchemaVersion, irreversibleUpgradeSteps, MIGRATIONS, type Migration } from "./migrate.ts";

/**
 * The way back past an update.
 *
 * A database step that is not `reversible` leaves the version of Clark from before it unable to open the data. A start
 * that is about to take one copies the data first, or stops with nothing changed. Steps that only add something need no
 * copy: the older version still opens what they leave.
 *
 * Each copy carries a mark until the update is through and its owner has been told. That is what the next start goes by
 * when this one is cut off: whether the copy it finds is still the data from before the update, or of an earlier day.
 */

const MARK = "update-not-finished.json";

interface Mark {
  /** The database version the update ends at. */
  to: number;
  /** The database file as the copy left it (`stateOf`). */
  state: string;
}

const databaseOf = (dataDir: string): string => join(dataDir, "node.sqlite");

function versionOf(dataDir: string): number {
  const db = openDatabase({ path: databaseOf(dataDir) });
  try {
    return currentSchemaVersion(db);
  } finally {
    db.close();
  }
}

/** The database file as it lies there, with nothing having it open: any use of it since shows. */
function stateOf(dataDir: string): string {
  return [databaseOf(dataDir), `${databaseOf(dataDir)}-wal`]
    .map((path) => statSync(path, { bigint: true, throwIfNoEntry: false }))
    .map((stats) => (stats === undefined || stats.size === 0n ? "-" : `${String(stats.size)}@${String(stats.mtimeNs)}`))
    .join(" ");
}

function markOf({ folder }: DataFolderBackup): Mark | undefined {
  try {
    const { to, state } = JSON.parse(readFileSync(join(folder, MARK), "utf8")) as Partial<Mark>;
    return typeof to === "number" && typeof state === "string" ? { to, state } : undefined;
  } catch {
    return undefined;
  }
}

/** Take something away that nobody needs. What cannot go now goes at the next update. */
function remove(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Left where it is: it takes room and nothing else.
  }
}

/** How long one start waits for another to be through before it gives up. */
const START_WAIT_MS = 2_000;

/**
 * One start at a time in a data folder, from before the copy an update needs until its database steps are done. Without
 * this, two that begin together both find the folder idle: one clears away the other's unfinished copy, and both take the
 * same steps. The system lets go of the lock when the process ends, however it ends, so none is ever left behind.
 */
export function holdDataFolderStart(dataDir: string): () => void {
  // With what else is held by a running process, which no copy takes.
  const folder = join(dataDir, "locks");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(folder, "start.lock"));
  try {
    db.exec(`PRAGMA busy_timeout = ${String(START_WAIT_MS)}`);
    db.exec("BEGIN EXCLUSIVE");
  } catch (cause) {
    db.close();
    // SQLITE_BUSY, also in its extended forms.
    if ((Number((cause as { errcode?: unknown }).errcode) & 0xff) !== 5) throw cause;
    throw new DataFolderError({ why: "in-use", dataDir: resolve(dataDir) });
  }
  return () => db.close();
}

export interface UpdateBackupOptions {
  dataDir: string;
  now: () => string;
  migrations?: readonly Migration[] | undefined;
  /** The person asked for this update to go on without a copy. */
  without?: boolean | undefined;
  /** Called when a copy is about to be made, which can take minutes. */
  copying?: (() => void) | undefined;
}

/**
 * Copy the data when the steps that come next would shut the version from before out of it. Asked before the database is
 * opened for the start itself, and throws a `DataFolderError` when there can be no copy: nothing has been changed then,
 * and the start must not go on.
 *
 * Only the newest copy an update made is kept. Those a person made are never touched.
 */
export function backUpBeforeUpdate({ dataDir, now, migrations = MIGRATIONS, without = false, copying }: UpdateBackupOptions): DataFolderBackup | undefined {
  if (!existsSync(databaseOf(dataDir))) return undefined;
  const version = versionOf(dataDir);
  if (version === 0 || irreversibleUpgradeSteps(version, migrations).length === 0) return undefined;
  // What another Clark writes from here on would be in neither the copy nor the shape it expects.
  if (dataFolderInUse(dataDir)) throw new DataFolderError({ why: "in-use", dataDir: resolve(dataDir) });

  const earlier = listDataFolderBackups(dataDir, BEFORE_UPDATE);
  const state = stateOf(dataDir);
  /*
   * An update that was cut off: either nothing has touched the data since the copy, or it has taken a step the version
   * before cannot follow, so that version cannot have been used since. Steps that only add something leave it able to,
   * for weeks maybe, and then the copy is of an earlier day.
   */
  const usable = earlier.find((copy) => {
    const mark = markOf(copy);
    if (mark === undefined) return false;
    if (mark.state === state) return true;
    return version < mark.to && irreversibleUpgradeSteps(copy.schemaVersion, migrations).some((step) => step.version <= version);
  });
  if (usable !== undefined) return usable;
  if (without) {
    for (const copy of earlier) settleUpdateBackup(copy);
    return undefined;
  }

  for (const name of namesInBackups(dataDir, BEFORE_UPDATE)) if (name.endsWith(".partial")) remove(join(backupsFolder(dataDir), name));
  copying?.();
  const to = migrations.at(-1)?.version ?? version;
  const made = backUpDataFolder({ dataDir, now, beforeUpdate: true, note: { file: MARK, words: () => JSON.stringify({ to, state: stateOf(dataDir) } satisfies Mark) } });
  // One that started while the files were copied may have written what the copy does not have.
  if (dataFolderInUse(dataDir)) throw new DataFolderError({ why: "in-use", dataDir: resolve(dataDir) });
  for (const copy of earlier) remove(copy.folder);
  return made;
}

/**
 * Asked once a start is through. A copy made for an update to a later version than this one is no longer that of an update
 * under way: the data is in use again, and a later update copies it as it is by then.
 */
export function forgetUnfinishedUpdate(dataDir: string, migrations: readonly Migration[] = MIGRATIONS): void {
  const supported = migrations.at(-1)?.version ?? 0;
  try {
    for (const copy of listDataFolderBackups(dataDir, BEFORE_UPDATE)) {
      if ((markOf(copy)?.to ?? 0) > supported) settleUpdateBackup(copy);
    }
  } catch {
    // Copies that cannot be read or written now are no reason not to start.
  }
}

/** The copy made for the update a database at `version` has been through, until `settleUpdateBackup` says its owner knows of it. */
export function untoldUpdateBackup(dataDir: string, version: number): DataFolderBackup | undefined {
  return listDataFolderBackups(dataDir, BEFORE_UPDATE).find((copy) => (markOf(copy)?.to ?? Number.POSITIVE_INFINITY) <= version);
}

export function settleUpdateBackup({ folder }: DataFolderBackup): void {
  rmSync(join(folder, MARK), { force: true });
}
