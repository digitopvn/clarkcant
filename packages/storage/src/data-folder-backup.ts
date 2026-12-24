import { createHash } from "node:crypto";
import {
  accessSync, chmodSync, closeSync, constants, existsSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync,
  readSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statfsSync, statSync, symlinkSync, writeFileSync, writeSync, type Dirent,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createBackup, digestOfFile, verifyBackup, type BackupManifest } from "./backup.ts";
import { openDatabase } from "./db.ts";
import { MIGRATIONS, recordedOldestBuild } from "./migrate.ts";

/**
 * A copy of everything a node keeps, and the way back from one.
 *
 * A node is its data folder: the database, who it is, the files it was sent and its sessions. The database is copied by
 * SQLite itself (`createBackup`), so a copy may be taken while the node runs. Putting one back is refused while it does:
 * the running node would go on writing to the data that was taken away.
 *
 * Copies live in the data folder's own `backups` folder unless another place is named. That is the one place every way of
 * running a node can write to, and it is never copied into a copy.
 */

const DATABASE = "node.sqlite";
const IDENTITY = "identity.json";
const BACKUPS = "backups";
const FILES = "files";
const MANIFEST = "manifest.json";
const LAYOUT = 1;
/** What the names of the copies an update made start with. One a person made is named by its time alone. */
export const BEFORE_UPDATE = "before-update-";

/** What a copy leaves out, by its path in the data folder. */
const LEFT_OUT: ReadonlySet<string> = new Set([
  // Copied by SQLite, never as files.
  DATABASE, `${DATABASE}-wal`, `${DATABASE}-shm`, `${DATABASE}-journal`,
  BACKUPS,
  // Held by the process that made them.
  "locks",
  // Sites Clark's own browser is signed in to. Signing in again is cheaper than one more copy of those sign-ins.
  "browser-profiles",
  // Uploads that were never finished.
  "blobs/staging",
  // How a node tells its data from a copy of it: without this file it signs every browser out, as it has to.
  "web-sessions.seal",
]);

const BEFORE = "before-restore-";
const RESTORING = "restoring-";

/** What a restore leaves in the data folder itself when `backups` is on another disk. It belongs to no copy either. */
const isLeftByRestore = (path: string): boolean => path.startsWith(BEFORE) || path.startsWith(RESTORING);

export interface CopiedFile {
  /** Below the data folder, with forward slashes. */
  path: string;
  bytes: number;
  digest: string;
}

export interface DataFolderManifest extends BackupManifest {
  layout: number;
  nodeId: string;
  label: string;
  files: CopiedFile[];
  links: { path: string; to: string }[];
  /** Files that were there and could not be read. */
  unread: string[];
}

export interface DataFolderBackup {
  /** The folder's own name, which is how a person names it. */
  name: string;
  folder: string;
  createdAt: string;
  schemaVersion: number;
  /** All of it, the database included. */
  bytes: number;
  unread: string[];
}

export type DataFolderProblem =
  | { why: "no-data"; dataDir: string }
  | { why: "inside-data"; folder: string }
  | { why: "cannot-copy"; detail: string }
  /** In bytes: what the copy needs where it would be made, and what is free there. */
  | { why: "no-space"; folder: string; needs: number; free: number }
  | { why: "in-use"; dataDir: string }
  | { why: "other-account"; dataDir: string }
  | { why: "not-found"; folder: string }
  | { why: "damaged"; folder: string; problems: string[] }
  | { why: "newer"; found: number; supported: number };

export class DataFolderError extends Error {
  readonly problem: DataFolderProblem;

  constructor(problem: DataFolderProblem) {
    super(`data folder backup: ${JSON.stringify(problem)}`);
    this.name = "DataFolderError";
    this.problem = problem;
  }
}

export function backupsFolder(dataDir: string): string {
  return join(dataDir, BACKUPS);
}

/** Whether a folder is where a node keeps its data, or kept it: also when part of it is damaged or gone. */
export function holdsNodeData(dataDir: string): boolean {
  return [DATABASE, IDENTITY, BACKUPS].some((name) => existsSync(join(dataDir, name)));
}

/** A name such as 2026-12-24T13-30-05Z, which every file system takes and which sorts by time. */
function stampOf(at: string): string {
  return at.replace(/\.\d+/, "").replaceAll(":", "-");
}

function freeName(parent: string, wanted: string): string {
  for (let count = 1; ; count += 1) {
    const name = count === 1 ? wanted : `${wanted}-${String(count)}`;
    if (!existsSync(join(parent, name)) && !existsSync(join(parent, `${name}.partial`))) return name;
  }
}

const codeOf = (cause: unknown): string | undefined => (cause as NodeJS.ErrnoException).code;
const isMissing = (cause: unknown): boolean => codeOf(cause) === "ENOENT";
const isForbidden = (cause: unknown): boolean => codeOf(cause) === "EACCES" || codeOf(cause) === "EPERM";
const wordsOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** Set a mode where there are modes. A disk without them, such as a Windows one in WSL, may refuse, and has none to set. */
function setMode(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
  } catch (cause) {
    if (!isForbidden(cause) && codeOf(cause) !== "ENOTSUP") throw cause;
  }
}

type Found = { path: string; kind: "file" | "link" | "closed" | "other" };

function kindOf(entry: Pick<Dirent, "isDirectory" | "isFile" | "isSymbolicLink">): Found["kind"] | "folder" {
  return entry.isDirectory() ? "folder" : entry.isFile() ? "file" : entry.isSymbolicLink() ? "link" : "other";
}

/**
 * Everything below a folder except what is left out. A folder that goes away meanwhile has nothing in it, and one this
 * account may not read is named instead of ending the whole copy.
 *
 * A link right in the data folder is followed: that is how a person keeps `blobs` on a larger disk, and it is the node's
 * all the same. One further down is part of what the node keeps, and stays a link.
 */
function* walk(root: string, below = ""): Generator<Found> {
  let entries: Dirent[];
  try {
    entries = readdirSync(join(root, below), { withFileTypes: true });
  } catch (cause) {
    if (isMissing(cause)) return;
    if (below === "" || !isForbidden(cause)) throw cause;
    yield { path: below, kind: "closed" };
    return;
  }
  for (const entry of entries) {
    const path = below === "" ? entry.name : `${below}/${entry.name}`;
    if (LEFT_OUT.has(path) || isLeftByRestore(path)) continue;
    let kind = kindOf(entry);
    if (kind === "link" && below === "") {
      const leadsTo = statSync(join(root, path), { throwIfNoEntry: false });
      if (leadsTo !== undefined) kind = kindOf(leadsTo);
    }
    if (kind === "folder") yield* walk(root, path);
    else yield { path, kind };
  }
}

/** Copy one file and say what was copied. A copy is readable by its owner alone, whatever the original was. */
function copyFile(source: string, target: string): { bytes: number; digest: string } {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const from = openSync(source, "r");
  try {
    const to = openSync(target, "wx+", 0o600);
    try {
      const hash = createHash("sha256");
      const piece = Buffer.allocUnsafe(1 << 20);
      let bytes = 0;
      for (let read = readSync(from, piece); read > 0; read = readSync(from, piece)) {
        const part = piece.subarray(0, read);
        for (let written = 0; written < read; ) written += writeSync(to, part, written);
        hash.update(part);
        bytes += read;
      }
      if ((fstatSync(from).mode & 0o100) !== 0) setMode(target, 0o700);
      return { bytes, digest: `sha256:${hash.digest("hex")}` };
    } finally {
      closeSync(to);
    }
  } finally {
    closeSync(from);
  }
}

/** A session is written line by line. A line that was half written when it was copied is dropped, so it still reads. */
function dropHalfLine(path: string): boolean {
  const bytes = readFileSync(path);
  const end = bytes.lastIndexOf(0x0a) + 1;
  if (end === bytes.length) return false;
  try {
    JSON.parse(bytes.subarray(end).toString("utf8"));
    return false;
  } catch {
    const file = openSync(path, "r+");
    try {
      ftruncateSync(file, end);
    } finally {
      closeSync(file);
    }
    return true;
  }
}

/** The real path of a folder that may not exist yet, so a link into the data folder is seen for what it is. */
function realOf(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch {
    const parent = dirname(full);
    return parent === full ? full : join(realOf(parent), basename(full));
  }
}

function isWithin(root: string, path: string): boolean {
  const below = relative(root, path);
  return below === "" || (!below.startsWith("..") && !isAbsolute(below));
}

const sizeOf = (path: string): number => {
  try {
    return lstatSync(path).size;
  } catch (cause) {
    if (isMissing(cause)) return 0;
    throw cause;
  }
};

/** What is free where a folder is or would be. Unknown on a disk that does not say. */
function freeAt(folder: string): number | undefined {
  try {
    const { bavail, blocks, bsize } = statfsSync(existsSync(folder) ? folder : dirname(folder));
    return blocks > 0 ? bavail * bsize : undefined;
  } catch {
    return undefined;
  }
}

/** Asked before the first byte is written: a disk filled to the end is trouble for everything else on it too. */
function refuseWithoutSpace(dataDir: string, parent: string, beforeUpdate: boolean): void {
  const free = freeAt(parent);
  if (free === undefined) return;
  const database = [DATABASE, `${DATABASE}-wal`].reduce((sum, name) => sum + sizeOf(join(dataDir, name)), 0);
  let files = 0;
  for (const { path, kind } of walk(dataDir)) if (kind === "file") files += sizeOf(join(dataDir, ...path.split("/")));
  // The step that follows may write every page of the database once more before the old ones are let go.
  const needs = files + database * (beforeUpdate ? 2 : 1);
  if (free < needs) throw new DataFolderError({ why: "no-space", folder: parent, needs, free });
}

/** Wait until a file or a folder is on the disk itself, where a power cut leaves it. */
export function flushToDisk(path: string): void {
  const folder = statSync(path).isDirectory();
  // Windows keeps no such promise for a folder, and refuses to be asked.
  if (folder && process.platform === "win32") return;
  const file = openSync(path, folder ? "r" : "r+");
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

export interface BackUpOptions {
  dataDir: string;
  /** The folder to put the copy in, under a name of its own. The data folder's `backups` when none is named. */
  into?: string | undefined;
  now: () => string;
  /**
   * Made because an update needs a way back, and named for it. It is on the disk before this answers, and only where the
   * update has room too: what comes next changes the only other copy of the data.
   */
  beforeUpdate?: boolean | undefined;
}

/** Copy a node's data. The node may be running. */
export function backUpDataFolder({ dataDir, into, now, beforeUpdate = false }: BackUpOptions): DataFolderBackup {
  if (!existsSync(join(dataDir, DATABASE)) || !existsSync(join(dataDir, IDENTITY))) throw new DataFolderError({ why: "no-data", dataDir: resolve(dataDir) });
  const parent = resolve(into ?? backupsFolder(dataDir));
  const root = realOf(dataDir);
  if (isWithin(root, realOf(parent)) && !isWithin(join(root, BACKUPS), realOf(parent))) throw new DataFolderError({ why: "inside-data", folder: parent });

  const createdAt = now();
  let partial: string | undefined;
  try {
    refuseWithoutSpace(dataDir, parent, beforeUpdate);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    const name = freeName(parent, `${beforeUpdate ? BEFORE_UPDATE : ""}${stampOf(createdAt)}`);
    // Named as unfinished until everything is in it, so a copy that was cut off is never taken for one.
    const unfinished = join(parent, `${name}.partial`);
    mkdirSync(unfinished, { mode: 0o700 });
    // Set once it is this copy's own: the one of a copy made at the same moment is not for this one to clear away.
    partial = unfinished;

    // The database first: a file it names is only ever removed later, never still to come.
    const db = openDatabase({ path: join(dataDir, DATABASE) });
    let database: BackupManifest;
    try {
      database = createBackup({ db, destination: partial, now: () => createdAt });
    } finally {
      db.close();
    }
    for (const file of ["backup.sqlite", MANIFEST]) setMode(join(partial, file), 0o600);
    // Asked now, while there is something to do about it, and not on the day the copy is needed.
    const { problems } = verifyBackup(partial);
    if (problems.length > 0) throw new Error(problems.join("; "));

    const files: CopiedFile[] = [];
    const links: DataFolderManifest["links"] = [];
    const unread: string[] = [];
    for (const { path, kind } of walk(dataDir)) {
      const source = join(dataDir, ...path.split("/"));
      const target = join(partial, FILES, ...path.split("/"));
      try {
        if (kind === "closed") unread.push(path);
        else if (kind === "link") links.push({ path, to: readlinkSync(source) });
        else if (kind === "file") {
          let copied = copyFile(source, target);
          if (path.startsWith("sessions/") && path.endsWith(".jsonl") && dropHalfLine(target)) {
            copied = { bytes: readFileSync(target).byteLength, digest: digestOfFile(target) };
          }
          files.push({ path, ...copied });
        }
      } catch (cause) {
        if (isMissing(cause)) continue;
        if (path === IDENTITY || !isForbidden(cause)) throw cause;
        rmSync(target, { force: true });
        unread.push(path);
      }
    }
    const identity = JSON.parse(readFileSync(join(partial, FILES, IDENTITY), "utf8")) as { nodeId?: unknown; label?: unknown };
    const manifest: DataFolderManifest = {
      ...database, layout: LAYOUT, nodeId: String(identity.nodeId ?? ""), label: String(identity.label ?? ""), files, links, unread,
    };
    writeFileSync(join(partial, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
    const folder = join(parent, name);
    if (beforeUpdate) {
      const below = readdirSync(partial, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isSymbolicLink());
      for (const path of [...below.map((entry) => join(entry.parentPath, entry.name)), partial]) flushToDisk(path);
    }
    renameSync(partial, folder);
    if (beforeUpdate) flushToDisk(parent);
    return backupOf(folder, manifest);
  } catch (cause) {
    if (partial !== undefined) rmSync(partial, { recursive: true, force: true, maxRetries: 3 });
    if (cause instanceof DataFolderError) throw cause;
    throw new DataFolderError({ why: "cannot-copy", detail: wordsOf(cause) });
  }
}

function backupOf(folder: string, manifest: DataFolderManifest): DataFolderBackup {
  return {
    name: basename(folder),
    folder,
    createdAt: manifest.createdAt,
    schemaVersion: manifest.schemaVersion,
    bytes: manifest.files.reduce((sum, file) => sum + file.bytes, manifest.bytes),
    unread: manifest.unread,
  };
}

function readManifest(folder: string): DataFolderManifest | undefined {
  let manifest: Partial<DataFolderManifest> | null;
  try {
    manifest = JSON.parse(readFileSync(join(folder, MANIFEST), "utf8")) as Partial<DataFolderManifest> | null;
  } catch {
    return undefined;
  }
  const { layout, files, links, unread } = manifest ?? {};
  if (layout !== LAYOUT || !Array.isArray(files) || !Array.isArray(links) || !Array.isArray(unread)) return undefined;
  // SAFETY: the lists are lists, and every path in them is checked below before it is used.
  return manifest as DataFolderManifest;
}

/** What is in the `backups` folder under names that start like this, whole or not. */
export function namesInBackups(dataDir: string, startingWith = ""): string[] {
  try {
    return readdirSync(backupsFolder(dataDir)).filter((name) => name.startsWith(startingWith));
  } catch (cause) {
    if (!isMissing(cause) && codeOf(cause) !== "ENOTDIR") throw cause;
    return [];
  }
}

/** The copies kept with a node's data, newest first. One that was cut off is not among them. */
export function listDataFolderBackups(dataDir: string, startingWith = ""): DataFolderBackup[] {
  return namesInBackups(dataDir, startingWith)
    .filter((name) => !name.endsWith(".partial"))
    .flatMap((name) => {
      const folder = join(backupsFolder(dataDir), name);
      const manifest = readManifest(folder);
      return manifest === undefined ? [] : [backupOf(folder, manifest)];
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** The copy a person named: by the name it has among the node's own copies, or by its folder. */
export function findDataFolderBackup(dataDir: string, named: string): string {
  const own = join(backupsFolder(dataDir), named);
  return basename(named) === named && existsSync(own) ? own : resolve(named);
}

/** A backslash is part of a name everywhere but on Windows, where it separates folders. */
const staysInside = (path: unknown): path is string =>
  typeof path === "string" && path !== "" && !isAbsolute(path) && (process.platform !== "win32" || !path.includes("\\")) && !path.split("/").some((part) => part === "" || part === "." || part === "..");

function inspect(folder: string): { manifest: DataFolderManifest; problems: string[] } {
  const manifest = readManifest(folder);
  if (manifest === undefined) throw new DataFolderError({ why: "not-found", folder });
  const problems = [...verifyBackup(folder).problems];
  if (!manifest.files.some(({ path }) => path === IDENTITY)) problems.push(`${IDENTITY} is not in the copy`);
  for (const { path, bytes, digest } of manifest.files) {
    if (!staysInside(path)) {
      problems.push(`${String(path)} points outside the copy`);
      continue;
    }
    const file = join(folder, FILES, ...path.split("/"));
    try {
      if (digestOfFile(file) !== digest) problems.push(`${path} is not what was copied (${String(bytes)} bytes)`);
    } catch (cause) {
      problems.push(`${path} could not be read: ${wordsOf(cause)}`);
    }
  }
  problems.push(...manifest.links.filter(({ path }) => !staysInside(path)).map(({ path }) => `${String(path)} points outside the copy`));
  return { manifest, problems };
}

/** Read a copy from end to end. It changes nothing, so it can be asked as often as wanted. */
export function checkDataFolderBackup(folder: string): DataFolderBackup {
  const { manifest, problems } = inspect(folder);
  if (problems.length > 0) throw new DataFolderError({ why: "damaged", folder, problems });
  return backupOf(folder, manifest);
}

/** Whether this build may open the copied database, by the rule the node itself starts with (`migrate`). */
function refuseNewer(folder: string, schemaVersion: number): void {
  const supported = MIGRATIONS.at(-1)?.version ?? 0;
  if (schemaVersion <= supported) return;
  const db = openDatabase({ path: join(folder, "backup.sqlite"), enableWal: false });
  let oldest: number | undefined;
  try {
    oldest = recordedOldestBuild(db);
  } finally {
    db.close();
  }
  if (oldest === undefined || oldest > supported) throw new DataFolderError({ why: "newer", found: schemaVersion, supported });
}

const SQLITE_BUSY = 5;

/**
 * Whether a node has this database open. An open connection holds a lock for as long as it lives, whatever version of
 * Clark it belongs to, and reading the write-ahead log without sharing it needs that lock alone. Asking writes nothing.
 * A database too damaged to answer is in nobody's use: it is the reason somebody is putting a copy back.
 */
export function dataFolderInUse(dataDir: string): boolean {
  const path = join(dataDir, DATABASE);
  if (!existsSync(path)) return false;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path);
    db.exec("PRAGMA busy_timeout = 500");
    db.exec("PRAGMA locking_mode = EXCLUSIVE");
    db.prepare("SELECT COUNT(*) FROM sqlite_master").get();
    return false;
  } catch (cause) {
    return (Number((cause as { errcode?: unknown }).errcode) & 0xff) === SQLITE_BUSY;
  } finally {
    db?.close();
  }
}

/**
 * Whether the data is another account's. What is put back belongs to whoever runs this and to nobody else, so that
 * account's node could no longer open it; and without a way into the database nobody can tell whether it is in use.
 */
function isAnotherAccounts(dataDir: string): boolean {
  const me = process.getuid?.();
  if (me === undefined) return false;
  const held = [DATABASE, IDENTITY, ""].map((name) => join(dataDir, name)).find((path) => existsSync(path));
  if (held === undefined || statSync(held).uid === me) return false;
  if (me === 0) return true;
  try {
    accessSync(held, constants.R_OK | constants.W_OK);
    return false;
  } catch {
    return true;
  }
}

/**
 * An empty folder to put things together in, from where they move into the data folder in one step: in its `backups`, or
 * in the data folder itself when `backups` is on another disk, which nothing can be moved to or from.
 */
function stage(dataDir: string, stamp: string): string {
  const backups = backupsFolder(dataDir);
  mkdirSync(backups, { recursive: true, mode: 0o700 });
  const name = `${freeName(backups, `${RESTORING}${stamp}`)}.partial`;
  const made = join(dataDir, name);
  mkdirSync(made, { mode: 0o700 });
  try {
    renameSync(made, join(backups, name));
    return join(backups, name);
  } catch (cause) {
    if (codeOf(cause) === "EXDEV") return made;
    rmSync(made, { recursive: true, force: true });
    throw cause;
  }
}

export interface RestoredDataFolder {
  backup: DataFolderBackup;
  dataDir: string;
  /** Where what was there before is kept: a whole data folder of its own. Absent when there was nothing. */
  before: string | undefined;
}

/**
 * Put a copy back. Nothing is deleted: what was there moves into the `backups` folder as it was.
 *
 * Everything is copied and compared before the first thing moves, so a full disk or a damaged copy changes nothing.
 */
export function restoreDataFolder({ backup: folder, dataDir, now }: { backup: string; dataDir: string; now: () => string }): RestoredDataFolder {
  const { manifest, problems } = inspect(folder);
  if (problems.length > 0) throw new DataFolderError({ why: "damaged", folder, problems });
  refuseNewer(folder, manifest.schemaVersion);
  if (isAnotherAccounts(dataDir)) throw new DataFolderError({ why: "other-account", dataDir: resolve(dataDir) });
  const refuseInUse = (): void => {
    if (dataFolderInUse(dataDir)) throw new DataFolderError({ why: "in-use", dataDir: resolve(dataDir) });
  };
  refuseInUse();

  const moved: { from: string; to: string }[] = [];
  let staged: string | undefined;
  try {
    const stamp = stampOf(now());
    staged = stage(dataDir, stamp);
    const { digest } = copyFile(join(folder, "backup.sqlite"), join(staged, DATABASE));
    if (digest !== manifest.digest) throw new Error("the copied database is not the one that was checked");
    for (const file of manifest.files) {
      const below = file.path.split("/");
      if (copyFile(join(folder, FILES, ...below), join(staged, ...below)).digest !== file.digest) throw new Error(`${file.path} is not what was checked`);
    }
    for (const { path, to } of manifest.links) {
      const link = join(staged, ...path.split("/"));
      mkdirSync(dirname(link), { recursive: true, mode: 0o700 });
      symlinkSync(to, link);
    }

    const beside = dirname(staged);
    const before = join(beside, freeName(beside, `${BEFORE}${stamp}`));
    const present = readdirSync(dataDir).filter((name) => name !== BACKUPS && !isLeftByRestore(name));
    refuseInUse();
    if (present.length > 0) mkdirSync(before, { mode: 0o700 });
    const move = (from: string, to: string): void => {
      renameSync(from, to);
      moved.push({ from, to });
    };
    for (const name of present) move(join(dataDir, name), join(before, name));
    for (const name of readdirSync(staged)) move(join(staged, name), join(dataDir, name));
    rmSync(staged, { recursive: true, force: true });
    return { backup: backupOf(folder, manifest), dataDir: resolve(dataDir), before: present.length > 0 ? before : undefined };
  } catch (cause) {
    for (const { from, to } of moved.reverse()) renameSync(to, from);
    if (staged !== undefined) rmSync(staged, { recursive: true, force: true, maxRetries: 3 });
    if (cause instanceof DataFolderError) throw cause;
    throw new DataFolderError({ why: "cannot-copy", detail: wordsOf(cause) });
  }
}
