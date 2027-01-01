import { constants, existsSync } from "node:fs";
import { type FileHandle, lstat, open, readdir, readlink, realpath } from "node:fs/promises";
import { extname, join, sep } from "node:path";

import { type AppIntentLocale, redactSecrets } from "@clarkcant/contracts";

import { hostText } from "./host-text.ts";
import { isSecretFileName } from "./secret-files.ts";

/**
 * Searching files, read-only.
 *
 * The node's own history search answers "what did we say about this". This answers "where is this on
 * the machine", which is a different question and the one an agent without it cannot answer at all:
 * before this, a request to find a file was answered by searching a database of conversations, and the
 * honest result was nothing.
 *
 * Where it starts is the caller's decision: the folders this node may work in, or the whole machine for one search the
 * person approved (`search-files-tool.ts`). It never leaves the folders it was given, not even through a link.
 *
 * Four properties are load-bearing, and all of them are about not becoming a liability:
 *
 *   - **Nothing is indexed.** A walk happens when it is asked for and its results are not kept, so
 *     there is no growing copy of somebody's disk to protect, and nothing to keep up to date. The cost
 *     is speed, which is paid only by the search that is running.
 *   - **It is bounded, and it says how.** A scan that walks a whole disk takes as long as it takes, so
 *     there is a ceiling on files, on time and on results — and the ceiling that was hit is reported
 *     rather than presented as "no more matches".
 *   - **It reads, never writes.** No path here opens a file for writing, and the approval that governs
 *     a write is a separate decision made elsewhere. Searching the whole machine does not imply
 *     permission to change any of it.
 *   - **It shows no secrets.** A file that holds keys by convention is found by its name and never opened, and a
 *     matching line that holds a secret anywhere else is left out of the answer.
 */

/** Directories never descended into. Names, because that is what the walk sees. */
const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  // Source-control and dependency trees: enormous, repetitive, and nobody's file is in one.
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".pnpm-store",
  ".yarn",
  ".venv",
  "venv",
  "__pycache__",
  ".tox",
  ".gradle",
  ".m2",
  ".nuget",
  ".cargo",
  // Build output: a copy of something the search will find at its source.
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  ".turbo",
  ".parcel-cache",
  "coverage",
  // Operating system and application state: not the user's files, and slow to walk.
  "Windows",
  "Program Files",
  "Program Files (x86)",
  "ProgramData",
  "AppData",
  "$Recycle.Bin",
  "System Volume Information",
  "Recovery",
  "PerfLogs",
  "Library",
  "Applications",
  ".Trash",
  "proc",
  "sys",
  "dev",
  "run",
  "snap",
  "_cacache",
]);

/** Extensions never read for content: binary, compressed, or too large to be prose. */
const BINARY_EXTENSIONS = new Set([
  ".exe", ".dll", ".so", ".dylib", ".bin", ".obj", ".o", ".a", ".lib", ".class", ".jar", ".wasm",
  ".zip", ".gz", ".tar", ".7z", ".rar", ".bz2", ".xz", ".zst",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".svgz", ".tif", ".tiff",
  ".mp3", ".wav", ".ogg", ".flac", ".m4a", ".mp4", ".mov", ".avi", ".mkv", ".webm",
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".db", ".sqlite", ".sqlite3", ".mdb", ".iso", ".img", ".vhd", ".vhdx",
  ".ttf", ".otf", ".woff", ".woff2", ".eot",
  ".pyc", ".pyo", ".lock", ".map",
]);

/** The largest file whose contents are read. Beyond this it is data, not text to search. */
const MAX_CONTENT_BYTES = 2 * 1024 * 1024;

export interface FileSearchRequest {
  /** What to look for. Matched case-insensitively in file names and in file contents. */
  query: string;
  /** Only look at names. Used when the question is "where is the file called X". */
  namesOnly?: boolean;
  /** Most results to return. */
  limit?: number;
  /** Most files to open before stopping. */
  maxFiles?: number;
  /** Wall-clock budget in milliseconds. */
  budgetMs?: number;
}

export interface FileSearchHit {
  path: string;
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  /** Whether the query matched the file's name or a line inside it. */
  match: "name" | "content";
  /** The matching line, trimmed, when the match was inside the file. Absent when that line holds a secret. */
  snippet?: string;
  lineNumber?: number;
}

export interface FileSearchOutcome {
  hits: FileSearchHit[];
  /** What was actually looked at, so a thin result is not read as an empty machine. */
  scanned: { files: number; directories: number };
  /** Directory names not descended into, reported so the limits of the answer are visible. */
  skipped: string[];
  /** True when a ceiling stopped the walk before the disk was exhausted. */
  truncated: boolean;
  /** Which ceiling, so the caller can say why the answer is partial. */
  stoppedBecause?: "results" | "files" | "budget";
}

interface FoundEntry {
  name: string;
  directory: boolean;
  opaque?: boolean;
}

export interface FileSearchOptions {
  /** Where to start. */
  roots: readonly string[];
  /** Folders never entered, by their real path. */
  hidden?: readonly string[];
  /**
   * How the tree is read, so the walk can be exercised without touching a real disk. `opaque` marks what is neither a
   * folder nor an ordinary file: a link, a pipe, a device. It is found by its name and never opened.
   */
  list?: (directory: string) => Promise<FoundEntry[]>;
  readText?: (path: string) => Promise<string>;
  stat?: (path: string) => Promise<{ size: number; modifiedAt: string }>;
  now?: () => number;
}

/**
 * The roots a whole-machine search starts from.
 *
 * Windows has no portable API for "list the drives", and the alternatives are worse than the obvious
 * one: shelling out to `wmic` depends on a tool Microsoft has deprecated, and PowerShell is a second
 * interpreter to launch before a search can begin. Probing the letters costs 26 cheap calls to the
 * filesystem and depends on nothing.
 *
 * On everything else, the root is the root.
 */
export function machineRoots(): string[] {
  if (process.platform !== "win32") return [sep];
  const drives: string[] = [];
  for (let letter = "A".charCodeAt(0); letter <= "Z".charCodeAt(0); letter += 1) {
    const root = `${String.fromCharCode(letter)}:\\`;
    try {
      if (existsSync(root)) drives.push(root);
    } catch {
      // A letter with no readable media is not an error: it is a drive that is not there.
    }
  }
  return drives;
}

/** Whether a file's contents are worth reading, by extension and size. */
function isTextual(name: string, sizeBytes: number): boolean {
  if (sizeBytes > MAX_CONTENT_BYTES) return false;
  return !BINARY_EXTENSIONS.has(extname(name).toLowerCase());
}

/**
 * Open what is at a real path itself, and nothing that a link put in its place, or in place of a folder above it, leads
 * to: whoever can write in a folder being searched can put one there meanwhile.
 *
 * Linux says where an open file is, so nothing can change between the question and the answer. Elsewhere the path is
 * followed again once the file is open and has to lead to that same file, which leaves a far smaller window.
 */
async function openInPlace(path: string): Promise<FileHandle> {
  // Neither flag exists on Windows, where they are left out. Without the second, opening a pipe waits for a writer.
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if ((await placeOf(file, path)) !== path) throw new Error("the path leads somewhere else now");
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function placeOf(file: FileHandle, path: string): Promise<string | undefined> {
  if (process.platform === "linux") return readlink(`/proc/self/fd/${String(file.fd)}`);
  const opened = await file.stat({ bigint: true });
  const found = await lstat(path, { bigint: true });
  return opened.ino === found.ino ? realpath(path) : undefined;
}

async function readPlainFile(path: string): Promise<string> {
  const file = await openInPlace(path);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_CONTENT_BYTES) throw new Error("this is not a file to read as text");
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

async function readFolder(directory: string): Promise<FoundEntry[]> {
  const found = async (path: string) => (await readdir(path, { withFileTypes: true })).map((entry) => ({
    name: entry.name,
    // A link is never followed: a linked folder turns a bounded walk into one that can loop for ever, and either
    // kind can lead out of the folders this search was given.
    directory: entry.isDirectory(),
    opaque: !entry.isDirectory() && !entry.isFile(),
  }));
  if (process.platform === "linux") {
    const folder = await openInPlace(directory);
    try {
      return await found(`/proc/self/fd/${String(folder.fd)}`);
    } finally {
      await folder.close();
    }
  }
  const entries = await found(directory);
  if ((await realpath(directory)) !== directory) throw new Error("the path leads somewhere else now");
  return entries;
}

/** A folder a search does not enter by itself: a source-control or dependency tree, or one whose name is hidden. */
export function isSkippedFolder(name: string): boolean {
  return SKIPPED_DIRECTORIES.has(name) || name.startsWith(".");
}

/**
 * The line a match is on, for a reader who wants to see it rather than open the file.
 *
 * The secret detector reads the whole file and not the line: a line out of the middle of a key looks like nothing in
 * particular. A line it would have changed is not shown at all, since what is left of it can still say too much.
 */
function lineFor(content: string, index: number): { snippet?: string; lineNumber: number } {
  const before = content.slice(0, index);
  const lineNumber = before.split("\n").length;
  const start = before.lastIndexOf("\n") + 1;
  const end = content.indexOf("\n", index);
  const snippet = content.slice(start, end === -1 ? Math.min(content.length, index + 200) : end).trim().slice(0, 300);
  return redactSecrets(content).includes(snippet) ? { snippet, lineNumber } : { lineNumber };
}

export async function searchFileSystem(
  request: FileSearchRequest,
  options: FileSearchOptions,
): Promise<FileSearchOutcome> {
  const query = request.query.trim();
  // The operator's decision: a search that hides results is worse than one that takes a moment. The ceilings
  // are still reported when they are hit (see `stoppedBecause`), because a partial answer the caller knows is
  // partial is useful and one that looks complete is not.
  const limit = Math.max(1, Math.min(request.limit ?? 100, 500));
  const maxFiles = Math.max(1, Math.min(request.maxFiles ?? 200_000, 1_000_000));
  const budgetMs = Math.max(50, Math.min(request.budgetMs ?? 20_000, 120_000));
  const now = options.now ?? (() => Date.now());
  const startedAt = now();

  const outcome: FileSearchOutcome = {
    hits: [],
    scanned: { files: 0, directories: 0 },
    // Sorted with an explicit comparator so the list is stable across locales: it is reported to the
    // caller, and a list that reorders itself by machine is a list nobody can diff.
    skipped: [...SKIPPED_DIRECTORIES].sort((left, right) => left.localeCompare(right)),
    truncated: false,
  };
  if (query === "") return outcome;

  const list = options.list ?? readFolder;
  const readText = options.readText ?? readPlainFile;
  const stat =
    options.stat ??
    (async (path: string) => {
      const info = await lstat(path);
      return { size: info.size, modifiedAt: new Date(info.mtimeMs).toISOString() };
    });

  const needle = query.toLowerCase();
  // A folder may be named through a link. What is found is named the same way; what is opened is the real place.
  const queue: { path: string; real: string }[] = [];
  for (const path of options.roots) queue.push({ path, real: options.list === undefined ? await realpath(path).catch(() => path) : path });
  const hidden = new Set(options.hidden ?? []);

  /**
   * Which ceiling has been reached, if any.
   *
   * Asked before every file rather than once per directory, which was the first version of this and was
   * wrong in a way the tests caught: a directory holding a thousand matching files returned all of them,
   * because the only check happened on the way in.
   */
  const ceiling = (): FileSearchOutcome["stoppedBecause"] | undefined => {
    if (outcome.hits.length >= limit) return "results";
    if (outcome.scanned.files >= maxFiles) return "files";
    if (now() - startedAt > budgetMs) return "budget";
    return undefined;
  };

  while (queue.length > 0) {
    const stopped = ceiling();
    if (stopped !== undefined) {
      outcome.truncated = true;
      outcome.stoppedBecause = stopped;
      break;
    }

    const folder = queue.shift();
    if (folder === undefined) break;
    outcome.scanned.directories += 1;

    let entries: FoundEntry[];
    try {
      entries = await list(folder.real);
    } catch {
      // An unreadable directory is ordinary on a real machine — permissions, a disconnected drive, a
      // file that vanished between listing and reading. It is not a reason to fail the search.
      continue;
    }

    for (const entry of entries) {
      const stoppedInside = ceiling();
      if (stoppedInside !== undefined) {
        outcome.truncated = true;
        outcome.stoppedBecause = stoppedInside;
        break;
      }

      const path = join(folder.path, entry.name);
      const real = join(folder.real, entry.name);
      if (entry.directory) {
        if (!isSkippedFolder(entry.name) && !hidden.has(real)) queue.push({ path, real });
        continue;
      }
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;

      outcome.scanned.files += 1;
      let info: { size: number; modifiedAt: string };
      try {
        info = await stat(real);
      } catch {
        continue;
      }

      if (entry.name.toLowerCase().includes(needle)) {
        outcome.hits.push({
          path,
          name: entry.name,
          sizeBytes: info.size,
          modifiedAt: info.modifiedAt,
          match: "name",
        });
        continue;
      }

      if (request.namesOnly === true || entry.opaque === true || isSecretFileName(entry.name) || !isTextual(entry.name, info.size)) continue;
      try {
        const content = await readText(real);
        const index = content.toLowerCase().indexOf(needle);
        if (index === -1) continue;
        outcome.hits.push({
          path,
          name: entry.name,
          sizeBytes: info.size,
          modifiedAt: info.modifiedAt,
          match: "content",
          ...lineFor(content, index),
        });
      } catch {
        // A file that cannot be read as text is not a match, and not a failure.
      }
    }
  }

  return outcome;
}

/**
 * What a search says, in words a reader can act on.
 *
 * Written for two audiences at once: the model, which needs the paths, and the person reading the
 * transcript afterwards, who needs to know what was and was not looked at. The only paths in it are those of the files
 * it found: where else it looked is counted and never named.
 */
export function describeSearch(outcome: FileSearchOutcome, query: string, language?: AppIntentLocale): string {
  const say = hostText(language).fileSearch;
  const { files, directories } = outcome.scanned;
  const stopped = outcome.truncated ? say.stoppedBy[outcome.stoppedBecause ?? "limit"] : undefined;
  if (outcome.hits.length === 0) return say.nothing(query, stopped === undefined ? say.scanned(files, directories) : say.stoppedEarly(stopped));
  const lines = outcome.hits.map((hit) => {
    if (hit.match === "name") return `- ${hit.path}`;
    return `- ${hit.path} [${say.line(hit.lineNumber ?? 1)}: ${hit.snippet ?? say.lineWithheld}]`;
  });
  const tail = stopped === undefined ? say.scanned(files, directories) : say.stoppedWithMore(stopped);
  return `${say.found(outcome.hits.length, query)}\n${lines.join("\n")}\n${tail}`;
}
