import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  BEFORE_UPDATE, backUpDataFolder, backupsFolder, checkDataFolderBackup, dataFolderInUse, DataFolderError, listDataFolderBackups, namesInBackups,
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
  /** Also available when an interrupted copy has lost its manifest. Absent on older copies. */
  from?: number;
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

function markOf({ folder }: Pick<DataFolderBackup, "folder">): Mark | undefined {
  try {
    const { from, to, state } = JSON.parse(readFileSync(join(folder, MARK), "utf8")) as Partial<Mark>;
    if (typeof to === "number" && Number.isSafeInteger(to) && to > 0 && typeof state === "string" && state.length > 0 &&
        (from === undefined || (typeof from === "number" && Number.isSafeInteger(from) && from > 0 && from < to))) {
      return { to, state, ...(from === undefined ? {} : { from }) };
    }
  } catch (cause) {
    // Only an absent marker means this update was settled. A torn marker can still guard the only original.
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
  }
  throw new DataFolderError({ why: "damaged", folder, problems: ["Cannot read the unfinished update marker."] });
}

/** Take something away that nobody needs. What cannot go now goes at the next update. */
function remove(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Left where it is: it takes room and nothing else.
  }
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
  const to = migrations.at(-1)?.version ?? version;
  if (version === 0 || version >= to) return undefined;
  const needsCopy = irreversibleUpgradeSteps(version, migrations).length > 0;
  // What another Clark writes from here on would be in neither the copy nor the shape it expects.
  if (needsCopy && dataFolderInUse(dataDir)) throw new DataFolderError({ why: "in-use", dataDir: resolve(dataDir) });

  const earlier = listDataFolderBackups(dataDir, BEFORE_UPDATE);
  const state = stateOf(dataDir);
  /*
   * An update that was cut off: either nothing has touched the data since the copy, or it has taken a step the version
   * before cannot follow, so that version cannot have been used since. Steps that only add something leave it able to,
   * for weeks maybe, and then the copy is of an earlier day.
   */
  const names = namesInBackups(dataDir, BEFORE_UPDATE);
  const listed = new Map(earlier.map((copy) => [copy.name, copy]));
  // A broken manifest hides a copy from the normal listing. Its independent marker still matters.
  for (const name of new Set([...listed.keys(), ...names])) {
    if (name.endsWith(".partial")) continue;
    const folder = join(backupsFolder(dataDir), name);
    let mark: Mark | undefined;
    try {
      mark = markOf({ folder });
    } catch (cause) {
      if (without && cause instanceof DataFolderError) continue;
      throw cause;
    }
    if (mark === undefined || version >= mark.to) continue;
    const from = mark.from ?? listed.get(name)?.schemaVersion;
    const crossed = from === undefined ? mark.state !== state
      : irreversibleUpgradeSteps(from, migrations).some((step) => step.version <= version);
    if (!crossed && (!needsCopy || mark.state !== state)) continue;
    try {
      return checkDataFolderBackup(folder);
    } catch (cause) {
      if (!(cause instanceof DataFolderError) || (cause.problem.why !== "damaged" && cause.problem.why !== "not-found")) throw cause;
      // A fresh copy of a partly upgraded database would no longer lead back to the original version.
      if (crossed && !without) {
        if (cause.problem.why === "damaged") throw cause;
        throw new DataFolderError({ why: "damaged", folder, problems: ["Cannot read the backup manifest."] });
      }
    }
  }
  if (without) {
    for (const copy of earlier) settleUpdateBackup(copy);
    return undefined;
  }
  if (!needsCopy) return undefined;

  for (const name of names) if (name.endsWith(".partial")) remove(join(backupsFolder(dataDir), name));
  copying?.();
  const made = backUpDataFolder({ dataDir, now, beforeUpdate: true, note: { file: MARK, words: () => JSON.stringify({ from: version, to, state: stateOf(dataDir) } satisfies Mark) } });
  checkDataFolderBackup(made.folder);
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
  const copy = listDataFolderBackups(dataDir, BEFORE_UPDATE).find((item) => (markOf(item)?.to ?? Number.POSITIVE_INFINITY) <= version);
  return copy === undefined ? undefined : checkDataFolderBackup(copy.folder);
}

export function settleUpdateBackup({ folder }: DataFolderBackup): void {
  rmSync(join(folder, MARK), { force: true });
}
