import { createHash } from "node:crypto";
import {
  accessSync, chmodSync, closeSync, constants, existsSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync,
  readSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statfsSync, statSync, symlinkSync, writeFileSync, writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createBackup, digestOfFile, digestOfOpened, verifyBackup, type BackupManifest } from "./backup.ts";
import { openDatabase } from "./db.ts";
import { MIGRATIONS, recordedOldestBuild } from "./migrate.ts";
import {
  ChangedMeanwhile, entriesOf, everythingBelow, holdFolder, kindOf, openFile, openFileBelow, readLink, type Entry, type HeldFolder,
} from "./read-without-links.ts";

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
/**
 * The dependency locks of installed packages, each named by its digest. A restore adds the copy's to the folder and
 * moves none aside: a copy made before they were copied has none, and the database it brings back refers to them.
 */
const LOCKS = "locks";
/** Held by a start or a restore (`holdDataFolderStart`). It never moves: a lock file that moved would no longer be one. */
const START_LOCK = "start.lock";
const FILES = "files";
/** Where package services keep their data: `services/<package>/<facet>`. */
const SERVICES = "services";
const MANIFEST = "manifest.json";
const LAYOUT = 1;
/** What the names of the copies an update made start with. One a person made is named by its time alone. */
export const BEFORE_UPDATE = "before-update-";

/** What a copy leaves out, by its path in the data folder. */
const LEFT_OUT: ReadonlySet<string> = new Set([
  // Copied by SQLite, never as files.
  DATABASE, `${DATABASE}-wal`, `${DATABASE}-shm`, `${DATABASE}-journal`,
  BACKUPS,
  // With the journal SQLite keeps beside it while it is held.
  START_LOCK, `${START_LOCK}-journal`,
  // Sites Clark's own browser is signed in to. Signing in again is cheaper than one more copy of those sign-ins.
  "browser-profiles",
  // Uploads that were never finished.
  "blobs/staging",
  // How a node tells its data from a copy of it: without this file it signs every browser out, as it has to.
  "web-sessions.seal",
]);

const BEFORE = "before-restore-";
const RESTORING = "restoring-";
/** In the data folder while a restore moves things about. One that is still there says the restore was cut off. */
const RESTORE_MARK = "restore-not-finished.json";
/** How long after its last step a restore whose process still runs is taken to be at work, rather than gone. */
const RESTORE_AT_WORK_MS = 60_000;

/** What a restore leaves in the data folder itself when `backups` is on another disk. It belongs to no copy either. */
const isLeftByRestore = (path: string): boolean => path.startsWith(BEFORE) || path.startsWith(RESTORING) || path.startsWith(RESTORE_MARK);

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
  /**
   * What was there and is not in the copy: it could not be read, changed into something else while it was being copied,
   * or is something a copy cannot hold.
   */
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
  /**
   * A restore was cut off while it moved things, and the data folder is not whole until it is finished. `busy`: it may
   * still be at it. `missing` names what finishing it did not find; `detail` is what the system said, or nothing.
   */
  | { why: "restore-unfinished"; dataDir: string; busy: boolean; detail: string; missing?: string }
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

type Found = {
  /** Below the data folder, with forward slashes. */
  path: string;
  /** `skipped`: there, and not something that is copied. */
  kind: "file" | "link" | "skipped";
  /** A path that reaches it without a link on the way, good until the next one is asked for. */
  at: string;
};

const isLeftOut = (path: string): boolean => LEFT_OUT.has(path) || isLeftByRestore(path);

/** Lower case, because some disks take `Web-Sessions.seal` for `web-sessions.seal`. */
const isLeftOutOrBelow = (path: string): boolean => {
  const parts = path.toLowerCase().split("/");
  return parts.some((_, at) => isLeftOut(parts.slice(0, at + 1).join("/")));
};

/** Where package services write. What is there can be anything at all, under any name. */
const isServiceData = (path: string): boolean => path.startsWith(`${SERVICES}/`);

/** What is wrong with the disk or with the node itself, which no one file is the cause of. */
const NODE_TROUBLE: ReadonlySet<string> = new Set(["ENOSPC", "EDQUOT", "EROFS", "EMFILE", "ENFILE", "ENOMEM"]);

/** Whether what went wrong leaves out this one file or folder, rather than ending the whole copy. */
function isItsOwnTrouble(path: string, cause: unknown): boolean {
  if (path === IDENTITY) return false;
  if (cause instanceof ChangedMeanwhile || isForbidden(cause)) return true;
  const code = codeOf(cause);
  return isServiceData(path) && code !== undefined && !NODE_TROUBLE.has(code);
}

/**
 * Everything below a data folder except what is left out. A folder that goes away meanwhile has nothing in it, and what
 * cannot be copied is named instead of ending the whole copy.
 *
 * A link right in the data folder is followed: that is how a person keeps `blobs` on a larger disk, and it is the node's
 * all the same. One further down is part of what the node keeps, and stays a link: also one that a running service puts
 * there while the folder is walked.
 */
function* walk(root: string): Generator<Found> {
  let entries: Entry[];
  try {
    entries = entriesOf(root);
  } catch (cause) {
    if (isMissing(cause)) return;
    throw cause;
  }
  for (const entry of entries) {
    const path = entry.name;
    if (isLeftOut(path)) continue;
    if (!entry.whole) {
      yield { path, kind: "skipped", at: "" };
      continue;
    }
    let { kind } = entry;
    if (kind === "link") {
      const leadsTo = statSync(join(root, path), { throwIfNoEntry: false });
      if (leadsTo !== undefined) kind = kindOf(leadsTo);
    }
    let at = join(root, path);
    if (kind === "folder" || kind === "file") {
      try {
        at = realpathSync.native(at);
      } catch (cause) {
        if (isMissing(cause)) continue;
        if (!isForbidden(cause)) throw cause;
      }
    }
    if (kind === "folder") yield* walkBelow(path, at);
    else yield { path, kind: kind === "other" ? "skipped" : kind, at };
  }
}

/** How deep folders are followed. Each level on the way down is a folder held open, and a node nests only a few. */
const DEEPEST = 256;

/**
 * A folder and all below it. It keeps its own list of the folders on the way down: calls inside calls run out of room
 * in a folder that somebody nested a few thousand deep.
 */
function* walkBelow(top: string, reached: string): Generator<Found> {
  const open: { path: string; folder: HeldFolder; entries: Iterator<Entry> }[] = [];
  /** Go into a folder, or say that it is skipped. */
  function* enter(path: string, at: string): Generator<Found> {
    let folder: HeldFolder | undefined;
    try {
      if (open.length < DEEPEST) {
        folder = holdFolder(at);
        open.push({ path, folder, entries: folder.entries().values() });
        return;
      }
    } catch (cause) {
      folder?.close();
      if (isMissing(cause)) return;
      if (!isItsOwnTrouble(path, cause)) throw cause;
    }
    yield { path, kind: "skipped", at };
  }
  try {
    yield* enter(top, reached);
    for (let here = open.at(-1); here !== undefined; here = open.at(-1)) {
      const next = here.entries.next();
      if (next.done === true) {
        open.pop();
        here.folder.close();
        continue;
      }
      const entry = next.value;
      const path = `${here.path}/${entry.name}`;
      // Half of a lock that was being written as the copy was made is not a lock.
      if (isLeftOut(path) || (here.path === LOCKS && path.endsWith(".partial"))) continue;
      const at = here.folder.at(entry.name);
      if (!entry.whole || entry.kind === "other") yield { path, kind: "skipped", at };
      else if (entry.kind === "folder") yield* enter(path, at);
      else yield { path, kind: entry.kind, at };
    }
  } finally {
    for (const { folder } of open) folder.close();
  }
}

/**
 * Copy one open file, close it, and say what was copied. A copy is readable by its owner alone, whatever the original
 * was. No more than `size` is taken, which is how long the file was when it was opened: one that is being added to would
 * otherwise never be done.
 */
function copyFile(from: number, target: string, size = fstatSync(from).size): { bytes: number; digest: string } {
  try {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const to = openSync(target, "wx+", 0o600);
    try {
      const hash = createHash("sha256");
      const piece = Buffer.allocUnsafe(1 << 20);
      let bytes = 0;
      while (bytes < size) {
        const read = readSync(from, piece, 0, Math.min(piece.length, size - bytes), null);
        if (read === 0) break;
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
  let there = folder;
  while (!existsSync(there) && dirname(there) !== there) there = dirname(there);
  try {
    const { bavail, blocks, bsize } = statfsSync(there);
    return blocks > 0 ? bavail * bsize : undefined;
  } catch {
    return undefined;
  }
}

/** Kept free beside what services keep, at most. */
const SPARE_BYTES = 256 * 1024 * 1024;

/** The service whose data a path is in: `services/<package>/<facet>`. */
const serviceOf = (path: string): string => path.split("/").slice(0, 3).join("/");

/**
 * The room for service data, shared out so that one service cannot take what another needs: each gets what it keeps, or
 * an equal share of what is left when that is less. What nobody was promised is for what grew since it was counted.
 */
function shareRoom(room: number, kept: ReadonlyMap<string, number>): { take: (path: string, size: number) => boolean } {
  const promised = new Map<string, number>();
  let left = room;
  let waiting = kept.size;
  for (const [service, bytes] of [...kept].sort((a, b) => a[1] - b[1])) {
    const share = Math.min(bytes, left / waiting);
    promised.set(service, share);
    left -= share;
    waiting -= 1;
  }
  return {
    take: (path, size) => {
      const service = serviceOf(path);
      const own = promised.get(service) ?? 0;
      if (size > own + left) return false;
      promised.set(service, Math.max(0, own - size));
      left -= Math.max(0, size - own);
      return true;
    },
  };
}

/**
 * Asked before the first byte is written: a disk filled to the end is trouble for everything else on it too. It answers
 * how much is left for what package services keep. Theirs is copied only as far as it fits, so that one file made to
 * look enormous does not stand in the way of a copy of everything else.
 */
function roomForServiceData(dataDir: string, parent: string, beforeUpdate: boolean): ReturnType<typeof shareRoom> {
  const free = freeAt(parent);
  if (free === undefined) return { take: () => true };
  const database = [DATABASE, `${DATABASE}-wal`].reduce((sum, name) => sum + sizeOf(join(dataDir, name)), 0);
  let files = 0;
  const kept = new Map<string, number>();
  for (const { path, kind, at } of walk(dataDir)) {
    if (kind !== "file") continue;
    if (!isServiceData(path)) files += sizeOf(at);
    else kept.set(serviceOf(path), (kept.get(serviceOf(path)) ?? 0) + sizeOf(at));
  }
  // The step that follows may write every page of the database once more before the old ones are let go.
  const needs = files + database * (beforeUpdate ? 2 : 1);
  if (free < needs) throw new DataFolderError({ why: "no-space", folder: parent, needs, free });
  return shareRoom(Math.max(0, free - needs - Math.min(SPARE_BYTES, free / 20)), kept);
}

/** The longest path the system takes. */
const LONGEST_PATH = process.platform === "win32" ? 32_000 : process.platform === "darwin" ? 1_023 : 4_095;

/**
 * Whether a restore can write this. It puts the copy together below `backups`, where every path is longer than it was,
 * and one that is too long there would end the whole restore.
 */
const fitsARestore = (dataDir: string, path: string): boolean =>
  Buffer.byteLength(join(resolve(dataDir), BACKUPS, `${RESTORING}0000-00-00T00-00-00Z-000.partial`, path)) <= LONGEST_PATH;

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
  /**
   * A file to put in the copy's folder before it takes its name, so that a whole copy is never there without it. Its words
   * are asked for once the database has been copied and closed.
   */
  note?: { file: string; words: () => string } | undefined;
}

/** Copy a node's data. The node may be running. */
export function backUpDataFolder({ dataDir, into, now, beforeUpdate = false, note }: BackUpOptions): DataFolderBackup {
  if (existsSync(join(dataDir, RESTORE_MARK))) {
    throw new DataFolderError({ why: "restore-unfinished", dataDir: resolve(dataDir), busy: false, detail: "" });
  }
  if (!existsSync(join(dataDir, DATABASE)) || !existsSync(join(dataDir, IDENTITY))) throw new DataFolderError({ why: "no-data", dataDir: resolve(dataDir) });
  const parent = resolve(into ?? backupsFolder(dataDir));
  const root = realOf(dataDir);
  if (isWithin(root, realOf(parent)) && !isWithin(join(root, BACKUPS), realOf(parent))) throw new DataFolderError({ why: "inside-data", folder: parent });

  const createdAt = now();
  let partial: string | undefined;
  try {
    const room = roomForServiceData(dataDir, parent, beforeUpdate);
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
    if (note !== undefined) writeFileSync(join(partial, note.file), note.words(), { mode: 0o600 });
    // Asked now, while there is something to do about it, and not on the day the copy is needed.
    const { problems } = verifyBackup(partial);
    if (problems.length > 0) throw new Error(problems.join("; "));

    const files: CopiedFile[] = [];
    const links: DataFolderManifest["links"] = [];
    const unread: string[] = [];
    for (const { path, kind, at } of walk(dataDir)) {
      const target = join(partial, FILES, ...path.split("/"));
      try {
        if (kind === "skipped" || !fitsARestore(dataDir, path)) unread.push(path);
        else if (kind === "link") {
          const to = readLink(at);
          if (to === undefined) unread.push(path);
          else links.push({ path, to });
        } else {
          const from = openFile(at);
          const { size } = fstatSync(from);
          if (isServiceData(path) && !room.take(path, size)) {
            closeSync(from);
            unread.push(path);
            continue;
          }
          let copied = copyFile(from, target, size);
          if (path.startsWith("sessions/") && path.endsWith(".jsonl") && dropHalfLine(target)) {
            copied = { bytes: readFileSync(target).byteLength, digest: digestOfFile(target) };
          }
          files.push({ path, ...copied });
        }
      } catch (cause) {
        if (isMissing(cause)) continue;
        // What a service changed into something else meanwhile is named, not followed.
        if (!isItsOwnTrouble(path, cause)) throw cause;
        // What was half written is cleared away. Not under a name that is taken: some disks take two names for one.
        if (codeOf(cause) !== "EEXIST" && existsSync(target)) rmSync(target, { force: true });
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
      for (const path of everythingBelow(partial)) flushToDisk(path);
      flushToDisk(partial);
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

/** Half of a surrogate pair is written to disk as another character, so two names that differ here can be one there. */
const isWellFormed = (text: string): boolean => Buffer.from(text, "utf8").toString("utf8") === text;

/**
 * The folder of all services, of one package's, or of one facet's: what a node gives a service as its private folder.
 * The name is compared as a disk that takes two spellings for one would.
 */
function isServiceFolder(path: string): boolean {
  const parts = path.split("/");
  return parts.length <= 3 && parts[0]?.toUpperCase().toLowerCase() === SERVICES;
}

/** One spelling for the names some disks take for one another: of another case, or with accents written apart. */
const asTheDiskMayTakeIt = (path: string): string => path.normalize("NFD").toLowerCase();

/**
 * Whether a link listed at `path` leads to somewhere below the data folder by its words alone: relative, never above the
 * data folder, and through no other link. So not through a listed one, and not into what a restore does not itself put
 * there (`services`, which its own service writes, the lock folder, and what no copy holds), where one could be waiting.
 */
function leadsWithin(path: string, to: string, links: ReadonlySet<string>): boolean {
  if (isAbsolute(to) || (process.platform === "win32" && to.includes("\\"))) return false;
  const at = path.split("/").slice(0, -1);
  for (const part of to.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (at.pop() === undefined) return false;
      continue;
    }
    at.push(part);
    const reached = asTheDiskMayTakeIt(at.join("/"));
    const top = reached.split("/")[0];
    if (links.has(reached) || top === SERVICES || top === LOCKS || isLeftOutOrBelow(reached)) return false;
  }
  return true;
}

/** Whether there is a link at this path that leads exactly there. */
function isLinkTo(path: string, to: string): boolean {
  try {
    return readlinkSync(path, { encoding: "buffer" }).equals(Buffer.from(to));
  } catch {
    return false;
  }
}

/**
 * Make the folders down to where a link goes, going through no link. A disk that takes two names for one, as a Mac's
 * does, may have a link made before standing where a folder is wanted.
 */
function makeFoldersBelow(root: string, names: readonly string[]): void {
  let folder = root;
  for (const name of names) {
    folder = join(folder, name);
    try {
      mkdirSync(folder, { mode: 0o700 });
    } catch (cause) {
      if (codeOf(cause) !== "EEXIST") throw cause;
      if (!lstatSync(folder).isDirectory()) throw new Error(`${names.join("/")} is listed below a link`, { cause });
    }
  }
}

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
    try {
      const file = openFileBelow(join(folder, FILES), path);
      try {
        if (digestOfOpened(file) !== digest) problems.push(`${path} is not what was copied (${String(bytes)} bytes)`);
      } finally {
        closeSync(file);
      }
    } catch (cause) {
      problems.push(cause instanceof ChangedMeanwhile ? `${path} is reached through a link, which no copy holds` : `${path} could not be read: ${wordsOf(cause)}`);
    }
  }
  problems.push(...manifest.links.filter(({ path }) => !staysInside(path)).map(({ path }) => `${String(path)} points outside the copy`));
  for (const { path } of [...manifest.files, ...manifest.links]) {
    if (typeof path === "string" && !isWellFormed(path)) problems.push(`${JSON.stringify(path)} is not a name a disk can hold`);
  }
  // No copy this node makes holds these, and restoring one would put it where the node expects its own.
  for (const { path } of [...manifest.files, ...manifest.links]) {
    if (staysInside(path) && isLeftOutOrBelow(path)) problems.push(`${path} is listed, and no copy holds it`);
  }
  // Anything listed below a link would be written through it, to wherever it leads. No copy of this node has that.
  const linked = new Set<unknown>(manifest.links.map(({ path }) => path));
  for (const { path } of [...manifest.files, ...manifest.links]) {
    if (!staysInside(path)) continue;
    const parts = path.split("/");
    if (parts.some((_, at) => at > 0 && linked.has(parts.slice(0, at).join("/")))) problems.push(`${path} is listed below a link`);
  }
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

/** How long one start waits for another to be through before it gives up. */
const START_WAIT_MS = 2_000;

/**
 * One start or restore at a time in a data folder: a start holds this from before it finishes a cut-off restore until its
 * database steps are done. Without it, two that begin together both find the folder idle: they move the same files, one
 * clears away the other's unfinished copy, and both take the same steps. The system lets go of the lock when the process
 * ends, however it ends, so none is ever left behind.
 */
export function holdDataFolderStart(dataDir: string): () => void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, START_LOCK));
  try {
    db.exec(`PRAGMA busy_timeout = ${String(START_WAIT_MS)}`);
    db.exec("BEGIN EXCLUSIVE");
  } catch (cause) {
    db.close();
    // SQLITE_BUSY, also in its extended forms.
    if ((Number((cause as { errcode?: unknown }).errcode) & 0xff) !== SQLITE_BUSY) throw cause;
    throw new DataFolderError({ why: "in-use", dataDir: resolve(dataDir) });
  }
  return () => db.close();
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

interface RestoreMark {
  /** The copy that is being put back, by its name. */
  backup: string;
  /** Where the new data is put together, and where the old goes: both as seen from the data folder. */
  staged: string;
  before: string;
  /** First what was there moves out, then the copy moves in. */
  phase: "moving-out" | "moving-in";
  pid: number;
  /** The computer or container that number belongs to. */
  host?: string;
}

/** Written whole or not at all, and on the disk before the step it speaks of is taken. */
function writeMark(dataDir: string, mark: RestoreMark): void {
  const path = join(dataDir, RESTORE_MARK);
  writeFileSync(`${path}.partial`, JSON.stringify(mark), { mode: 0o600 });
  flushToDisk(`${path}.partial`);
  renameSync(`${path}.partial`, path);
  flushToDisk(dataDir);
}

/** What the data folder holds as its own: everything but the copies and what restores leave. */
const presentIn = (dataDir: string): string[] =>
  readdirSync(dataDir).filter((name) => name !== BACKUPS && name !== LOCKS && !name.startsWith(START_LOCK) && !isLeftByRestore(name));

const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

const flushIfThere = (path: string): void => {
  if (existsSync(path)) flushToDisk(path);
};

function processRuns(pid: number): boolean {
  // Zero and below name whole groups of processes, which is nobody in particular.
  if (!(pid > 0) || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return codeOf(cause) === "EPERM";
  }
}

export interface FinishedRestore {
  /** The name of the copy that was being put back. */
  backup: string;
  /** Where what was there before the restore is kept. Absent when there was nothing. */
  before: string | undefined;
}

/**
 * Finish a restore that was cut off while it moved things. Asked before anything opens or creates a database here: a
 * folder caught half way holds no data, or only part of it, and a node started on it would begin empty.
 *
 * Forwards is the safe way: the whole copy was put together and compared before the first thing moved. Nothing is
 * deleted; what is in the way goes where the data from before the restore is kept.
 */
export function finishInterruptedRestore(dataDir: string): FinishedRestore | undefined {
  const path = join(dataDir, RESTORE_MARK);
  if (!existsSync(path)) return undefined;
  const unfinished = (detail: string, busy = false, missing?: string): DataFolderError =>
    new DataFolderError({ why: "restore-unfinished", dataDir: resolve(dataDir), busy, detail, ...(missing === undefined ? {} : { missing }) });
  try {
    const mark = JSON.parse(readFileSync(path, "utf8")) as RestoreMark;
    // Another container's process numbers say nothing here, so a fresh mark of its is taken at its word.
    const elsewhere = mark.host !== undefined && mark.host !== hostname();
    if (Date.now() - statSync(path).mtimeMs < RESTORE_AT_WORK_MS && (elsewhere || processRuns(mark.pid))) throw unfinished("", true);
    if (dataFolderInUse(dataDir)) throw unfinished("", true);
    const staged = resolve(dataDir, mark.staged);
    const before = resolve(dataDir, mark.before);
    const mine = { pid: process.pid, host: hostname() };
    const putAside = (name: string): void => {
      mkdirSync(before, { recursive: true, mode: 0o700 });
      renameSync(join(dataDir, name), join(before, freeName(before, name)));
    };
    if (mark.phase === "moving-out" && !existsSync(staged)) throw unfinished("", false, staged);
    // Now this process's own, so that another one starting meanwhile leaves it to finish.
    writeMark(dataDir, { ...mark, ...mine });
    if (mark.phase === "moving-out") {
      presentIn(dataDir).forEach(putAside);
      flushIfThere(before);
      writeMark(dataDir, { ...mark, ...mine, phase: "moving-in" });
    }
    if (existsSync(staged)) {
      for (const name of readdirSync(staged)) {
        if (isThere(join(dataDir, name))) putAside(name);
        renameSync(join(staged, name), join(dataDir, name));
      }
    }
    const missing = [DATABASE, IDENTITY].find((name) => !existsSync(join(dataDir, name)));
    if (missing !== undefined) throw unfinished("", false, join(resolve(dataDir), missing));
    rmSync(staged, { recursive: true, force: true, maxRetries: 3 });
    flushToDisk(dataDir);
    rmSync(path, { force: true });
    return { backup: mark.backup, before: existsSync(before) ? before : undefined };
  } catch (cause) {
    if (cause instanceof DataFolderError) throw cause;
    throw unfinished(wordsOf(cause));
  }
}

export interface RestoredDataFolder {
  backup: DataFolderBackup;
  dataDir: string;
  /** Where what was there before is kept: a whole data folder of its own. Absent when there was nothing. */
  before: string | undefined;
  /** Links the copy lists that were not made: ones that choose what a service is given, or that lead out of the data folder. */
  notLinked: string[];
}

const isLock = (path: string): boolean => path.startsWith(`${LOCKS}/`);

/**
 * Add the copy's dependency locks to the ones that are there. It takes nothing away, so it needs no taking back and no
 * finishing: it is done before the first thing moves. One that no longer reads as the copy has it is kept in `before`.
 */
function putLocksBack(folder: string, manifest: DataFolderManifest, dataDir: string, before: string): void {
  for (const { path, digest } of manifest.files.filter((file) => isLock(file.path))) {
    const below = path.split("/");
    const target = join(dataDir, ...below);
    const there = isThere(target);
    if (there && digestOfFile(target) === digest) continue;
    // Beside where it goes, which may be on another disk than the rest of the data.
    const unfinished = `${target}.partial`;
    rmSync(unfinished, { force: true });
    if (copyFile(openFileBelow(join(folder, FILES), path), unfinished).digest !== digest) throw new Error(`${path} is not what was checked`);
    flushToDisk(unfinished);
    if (there) copyFile(openSync(target, "r"), join(before, ...below));
    renameSync(unfinished, target);
    flushToDisk(dirname(target));
  }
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
  // A start that is copying the data has no database open meanwhile, so only this says it is there.
  const release = holdDataFolderStart(dataDir);
  try {
    return moveIn({ folder, manifest, dataDir, now, refuseInUse });
  } finally {
    release();
  }
}

/** The part of a restore that changes the data folder, with the folder held. */
function moveIn({ folder, manifest, dataDir, now, refuseInUse }: {
  folder: string;
  manifest: DataFolderManifest;
  dataDir: string;
  now: () => string;
  refuseInUse: () => void;
}): RestoredDataFolder {
  /*
   * One that was cut off before this one is completed first, so that what it left is a whole folder to keep. One that
   * cannot be completed is what this restore is the way out of: what is there is kept aside like any other data, and its
   * mark stays until this one has written its own, or is taken back.
   */
  let unfinishable: Buffer | undefined;
  try {
    finishInterruptedRestore(dataDir);
  } catch (cause) {
    if (!(cause instanceof DataFolderError) || cause.problem.why !== "restore-unfinished" || cause.problem.busy) throw cause;
    unfinishable = readFileSync(join(dataDir, RESTORE_MARK));
  }

  const moved: { from: string; to: string; out: boolean }[] = [];
  let mark: RestoreMark | undefined;
  let staged: string | undefined;
  try {
    const stamp = stampOf(now());
    staged = stage(dataDir, stamp);
    const { digest } = copyFile(openSync(join(folder, "backup.sqlite"), "r"), join(staged, DATABASE));
    if (digest !== manifest.digest) throw new Error("the copied database is not the one that was checked");
    for (const file of manifest.files.filter(({ path }) => !isLock(path))) {
      const copied = copyFile(openFileBelow(join(folder, FILES), file.path), join(staged, ...file.path.split("/")));
      if (copied.digest !== file.digest) throw new Error(`${file.path} is not what was checked`);
    }
    // Only lock files go back into the lock folder. A link there would need the folder moved aside.
    const notLinked: string[] = [];
    const listed = new Set(manifest.links.map(({ path }) => asTheDiskMayTakeIt(path)));
    for (const { path, to } of manifest.links.filter((link) => link.path !== LOCKS && !isLock(link.path))) {
      const parts = path.split("/");
      // A copy chooses neither what a service is given nor where the node's own writes end up: such a link stays only
      // where the person already has that very one. What a service keeps inside its folder is its own.
      const asked = isServiceFolder(path) || (!isServiceData(path) && !leadsWithin(path, to, listed));
      if (asked && !isLinkTo(join(dataDir, ...parts), to)) {
        notLinked.push(path);
        continue;
      }
      makeFoldersBelow(staged, parts.slice(0, -1));
      symlinkSync(to, join(staged, ...parts));
    }

    for (const path of everythingBelow(staged)) flushToDisk(path);

    const beside = dirname(staged);
    // Their names are on the disk too before the mark says to go by them.
    flushToDisk(staged);
    flushToDisk(beside);
    const before = join(beside, freeName(beside, `${BEFORE}${stamp}`));
    const present = presentIn(dataDir);
    refuseInUse();
    if (present.length > 0) mkdirSync(before, { mode: 0o700 });
    putLocksBack(folder, manifest, dataDir, before);
    const under = (path: string): string => relative(resolve(dataDir), resolve(path));
    mark = { backup: basename(folder), staged: under(staged), before: under(before), phase: "moving-out", pid: process.pid, host: hostname() };
    writeMark(dataDir, mark);
    const move = (from: string, to: string, out: boolean): void => {
      renameSync(from, to);
      moved.push({ from, to, out });
    };
    for (const name of present) move(join(dataDir, name), join(before, name), true);
    flushIfThere(before);
    mark = { ...mark, phase: "moving-in" };
    writeMark(dataDir, mark);
    for (const name of readdirSync(staged)) move(join(staged, name), join(dataDir, name), false);
    rmSync(staged, { recursive: true, force: true });
    flushToDisk(dataDir);
    rmSync(join(dataDir, RESTORE_MARK), { force: true });
    return { backup: backupOf(folder, manifest), dataDir: resolve(dataDir), before: present.length > 0 ? before : undefined, notLinked };
  } catch (cause) {
    // Taken back in the order it was done, and the mark keeps saying which way is whole should this be cut off too.
    try {
      for (const { from, to, out } of moved.reverse()) {
        if (out && mark?.phase === "moving-in") {
          mark = { ...mark, phase: "moving-out" };
          writeMark(dataDir, mark);
        }
        renameSync(to, from);
      }
      if (unfinishable !== undefined) writeFileSync(join(dataDir, RESTORE_MARK), unfinishable, { mode: 0o600 });
      else rmSync(join(dataDir, RESTORE_MARK), { force: true });
    } catch {
      // It could not be taken back either. The mark and what was put together stay, and the next start finishes it.
      throw new DataFolderError({ why: "restore-unfinished", dataDir: resolve(dataDir), busy: false, detail: wordsOf(cause) });
    }
    if (staged !== undefined) rmSync(staged, { recursive: true, force: true, maxRetries: 3 });
    if (cause instanceof DataFolderError) throw cause;
    throw new DataFolderError({ why: "cannot-copy", detail: wordsOf(cause) });
  }
}
