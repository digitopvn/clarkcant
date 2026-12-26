import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readlinkSync, realpathSync, type Stats } from "node:fs";
import { join } from "node:path";

/**
 * Reading below a folder without going through a link.
 *
 * A package service writes its private folder while the node runs, and can put a link where a file or a folder was
 * between the moment it is listed and the moment it is opened. A link followed then leads wherever the node may read, so
 * what was listed is opened in a way that does not follow one.
 *
 * Linux reaches each entry through its folder held open (`/proc/self/fd`), and macOS has an open that refuses a link
 * anywhere on the way. Elsewhere the file that was opened is compared with what its path names, which is weaker: links
 * swapped several times between those two steps could pass.
 */

/** What is there now is not what was listed. */
export class ChangedMeanwhile extends Error {
  constructor(path: string) {
    super(`${path} is a link or something else than it was`);
    this.name = "ChangedMeanwhile";
  }
}

/** A link where a file or a folder was, a file where a folder or a link was, a socket where a file was. */
const CHANGED: ReadonlySet<string | undefined> = new Set(["ELOOP", "ENOTDIR", "EINVAL", "ENXIO"]);

/** `O_NOFOLLOW_ANY` of macOS, which Node does not name: no link anywhere in the path. It is not given with `O_NOFOLLOW`. */
const NO_LINK_ANYWHERE = 0x2000_0000;

const THROUGH_HANDLES = process.platform === "linux" && existsSync("/proc/self/fd");

function unlessChanged<T>(path: string, run: () => T): T {
  try {
    return run();
  } catch (cause) {
    if (CHANGED.has((cause as NodeJS.ErrnoException).code)) throw new ChangedMeanwhile(path);
    throw cause;
  }
}

/** Something in a folder, under the name the disk has for it. */
export interface Entry {
  /** When the name is not `whole`, only a way to say which one it was: nothing can be opened by it. */
  name: string;
  /** Whether the name is text (UTF-8). Linux takes any bytes for a name. */
  whole: boolean;
  kind: "folder" | "file" | "link" | "other";
}

/** Bytes as text, and whether the text still says those bytes. */
function textOf(bytes: Buffer): { text: string; whole: boolean } {
  const text = bytes.toString("utf8");
  return { text, whole: Buffer.from(text, "utf8").equals(bytes) };
}

export function kindOf(entry: Pick<Stats, "isDirectory" | "isFile" | "isSymbolicLink">): Entry["kind"] {
  return entry.isDirectory() ? "folder" : entry.isFile() ? "file" : entry.isSymbolicLink() ? "link" : "other";
}

/**
 * What is in a folder. Names are read as bytes: read as text, a name that is none turns into one that stands for nothing,
 * or for another file beside it.
 */
export function entriesOf(path: string): Entry[] {
  return readdirSync(path, { withFileTypes: true, encoding: "buffer" }).map((entry) => {
    const { text, whole } = textOf(entry.name);
    return { name: text, whole, kind: kindOf(entry) };
  });
}

export interface HeldFolder {
  entries(): Entry[];
  /** A path that reaches this entry of the folder, good while the folder is held. */
  at(name: string): string;
  close(): void;
}

/** Hold a folder that is not a link. `path` has to reach it without one too. */
export function holdFolder(path: string): HeldFolder {
  if (THROUGH_HANDLES) {
    const handle = unlessChanged(path, () => openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW));
    const inside = `/proc/self/fd/${String(handle)}`;
    return {
      entries: () => entriesOf(inside),
      at: (name) => `${inside}/${name}`,
      close: () => closeSync(handle),
    };
  }
  if (!lstatSync(path).isDirectory()) throw new ChangedMeanwhile(path);
  return { entries: () => entriesOf(path), at: (name) => join(path, name), close: () => undefined };
}

/** Whether the path names the very file that was opened, with no link on the way. */
function isWhereItSays(path: string, opened: Stats): boolean {
  const real = realpathSync.native(path);
  const named = lstatSync(path);
  if (!named.isFile() || named.ino !== opened.ino) return false;
  return process.platform === "win32" ? real.toLowerCase() === path.toLowerCase() : real === path;
}

/** Open a regular file to read, at a path that reaches its folder without a link. A pipe put there is not waited on. */
export function openFile(path: string): number {
  const refusing = process.platform === "darwin" ? NO_LINK_ANYWHERE : constants.O_NOFOLLOW;
  const file = unlessChanged(path, () => openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | refusing));
  try {
    const opened = fstatSync(file);
    if (!opened.isFile() || (!THROUGH_HANDLES && process.platform !== "darwin" && !isWhereItSays(path, opened))) throw new ChangedMeanwhile(path);
    return file;
  } catch (cause) {
    closeSync(file);
    throw cause;
  }
}

/**
 * Every file and folder below a folder, by its path, with no link among them or on the way to one. `readdirSync` with
 * `recursive` goes through links to folders, so a few of them make it walk the whole disk, or never end.
 */
export function* everythingBelow(folder: string): Generator<string> {
  const toRead = [folder];
  for (let next = toRead.pop(); next !== undefined; next = toRead.pop()) {
    for (const entry of readdirSync(next, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const path = join(next, entry.name);
      if (entry.isDirectory()) toRead.push(path);
      yield path;
    }
  }
}

/** Where a link leads, or undefined when that is not text (UTF-8). */
export function readLink(path: string): string | undefined {
  const { text, whole } = textOf(unlessChanged(path, () => readlinkSync(path, { encoding: "buffer" })));
  return whole ? text : undefined;
}

/**
 * Open the file at `path`, with forward slashes, below a folder. A link at the first step is followed, as in a data folder,
 * where a person may keep one of its parts on a larger disk. One further down is not.
 */
export function openFileBelow(root: string, path: string): number {
  const [first = "", ...rest] = path.split("/");
  let reached = realpathSync.native(join(root, first));
  const held: HeldFolder[] = [];
  try {
    for (const name of rest) {
      const folder = holdFolder(reached);
      held.push(folder);
      reached = folder.at(name);
    }
    return openFile(reached);
  } finally {
    for (const folder of held) folder.close();
  }
}
