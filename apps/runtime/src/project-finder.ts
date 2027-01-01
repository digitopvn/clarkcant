import { createHash } from "node:crypto";
import {
  type BigIntStats, closeSync, existsSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, basename, join, relative, resolve, sep } from "node:path";

import { managedRepositoryId } from "@clarkcant/project-work";
import { disambiguate } from "@clarkcant/core";
import { type Instant, type QuestionOption, redactSecrets } from "@clarkcant/contracts";
import type { ToolDefinition } from "@clarkcant/pi-adapter";
import { isWithinRoot, looksLikePath } from "./path-roots.ts";
import { mentionsProject, projectNameMatcher } from "./project-name.ts";
import {
  type Database,
  type ProjectKind,
  type ProjectMatch,
  type ProjectRecord,
  findProjectByPath,
  getProject,
  listProjects,
  pruneProjects,
  searchProjects,
  touchProjectUse,
  upsertProject,
} from "@clarkcant/storage";

import {
  type DecideDeps,
  decideProject,
} from "./jev-decider.ts";

/**
 * The workspace finder.
 *
 * The interface has one screen, so "add a new skill for the agentkit project" has to find the
 * directory itself. This is the layer that does it: a bounded scan of the home directory, an index of
 * metadata only, a ranked candidate list, and one question when two directories could both be meant.
 *
 * Three properties are deliberate and are what make a scan of a home directory defensible:
 *
 * 1. **Metadata only.** Names, markers, a modification time and a git remote. No file is opened
 *    except `.git/config`, which is where the remote is, and no contents are stored.
 * 2. **Bounded and interruptible.** Depth, entry count and an abort signal, with a yield between
 *    roots, so a scan cannot hold the event loop for the length of a turn.
 * 3. **Nothing leaves the node except a name.** The selector is offered a short name, a path
 *    relative to the root, and the markers — never an absolute path and never a file.
 */

/* ------------------------------------------------------------------ *
 * Scanner
 * ------------------------------------------------------------------ */

/** Directories that are never part of a project a user would name. */
export const SYSTEM_IGNORES: readonly string[] = [
  "Library",
  "Applications",
  //
  // Operating-system and installer trees.
  //
  // Once every drive is a root, these are walked first, and their contents were reported as projects: the first
  // full index on this machine offered Pester and a folder called Assets as findings, which is not an index of
  // anybody's work. Excluded by name, which is enough here because they are top-level directories on every
  // Windows install.
  //
  "Windows",
  "Windows.old",
  "Program Files",
  "Program Files (x86)",
  "ProgramData",
  "PerfLogs",
  "Recovery",
  "$Recycle.Bin",
  "System Volume Information",
  "AppData",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "vendor",
  "Pods",
  "DerivedData",
  ".venv",
  "venv",
  "__pycache__",
  "test-results",
  "playwright-report",
];

const CODE_MARKERS = [
  ".git",
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "Makefile",
  "docker-compose.yml",
  "tsconfig.json",
  "src",
];

const DOC_MARKERS = [".obsidian", "docs", "README.md", "README", "CLAUDE.md", "AGENTS.md", "notes"];

/**
 * The markers that mean "this directory is one project; do not look inside it".
 *
 * The distinction is not cosmetic. A folder holding a `docs` folder is not a project, it is a folder with
 * documentation in it - and because a directory with any marker is recorded and **not** descended into, one
 * such folder turned a whole tree invisible: `D:\www` holds `docs`, was classified as a documentation project,
 * and every repository beneath it disappeared from the index, including the one this node runs from.
 *
 * A repository marker is different. What is inside a repository is that repository's own packages, and offering
 * `packages/core` when the user named the repository is exactly the mistake the stop exists to prevent.
 */
const STRONG_MARKERS: ReadonlySet<string> = new Set([
  ".git",
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "docker-compose.yml",
  "tsconfig.json",
  ".obsidian",
]);

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic", ".tiff", ".svg"];
const MEDIA_EXTENSIONS = [...IMAGE_EXTENSIONS, ".mp4", ".mov", ".mkv", ".mp3", ".wav", ".m4a"];

export interface ScanOptions {
  roots: readonly string[];
  /** Only a previously indexed Git repository can be both a search root and a project. */
  isIndexedGitRoot?: (path: string) => boolean;
  /** Additional ignored directory names, from the user's own preferences. */
  ignore?: readonly string[];
  maxDepth?: number;
  /** Total entries examined before the scan stops early. Bounds a pathological tree. */
  maxEntries?: number;
  signal?: AbortSignal;
  /** Called between roots so a caller can yield to the event loop. */
  yieldBetweenRoots?: () => Promise<void>;
}

export interface ScannedProject {
  path: string;
  name: string;
  kind: ProjectKind;
  markers: string[];
  mtime: number;
  gitRemote?: string;
}

export interface ScanOutcome {
  projects: ScannedProject[];
  visited: number;
  truncated: boolean;
  stoppedEarly: boolean;
  durationMs: number;
}

function isIgnored(name: string, ignores: ReadonlySet<string>): boolean {
  // Every dot-directory, so `.ssh`, `.aws`, `.config` and friends are never entered.
  if (name.startsWith(".") && name !== ".obsidian") return true;
  if (ignores.has(name)) return true;
  if (name.endsWith(".app") || name.endsWith(".photoslibrary") || name.endsWith(".framework")) return true;
  // Cloud placeholders that are not downloaded are directories with no content until touched.
  if (name.endsWith(".icloud")) return true;
  return false;
}

/** A backup copy (its manifest beside its database), or a folder a restore made inside a data folder. */
function isDataCopy(path: string, entries: readonly { name: string }[]): boolean {
  const names = new Set(entries.map((entry) => entry.name));
  if (names.has("backup.sqlite") && names.has("manifest.json")) return true;
  const name = basename(path);
  return (name.startsWith("before-restore-") || name.startsWith("restoring-")) && existsSync(join(dirname(path), "node.sqlite"));
}

function markersOf(entries: { name: string; isDirectory: () => boolean }[]): string[] {
  const names = new Set(entries.map((entry) => entry.name));
  const markers: string[] = [];
  for (const marker of [...CODE_MARKERS, ...DOC_MARKERS]) {
    if (names.has(marker)) markers.push(marker);
  }
  return markers;
}

/** Which kind of thing a directory is, from its markers and the shape of its contents. */
export function kindFrom(input: { markers: readonly string[]; extensionCounts: ReadonlyMap<string, number> }): ProjectKind {
  const markers = new Set(input.markers);
  if (CODE_MARKERS.some((marker) => markers.has(marker))) return "code";
  if (DOC_MARKERS.some((marker) => markers.has(marker))) return "docs";
  let media = 0;
  for (const [extension, count] of input.extensionCounts) {
    if (MEDIA_EXTENSIONS.includes(extension)) media += count;
  }
  if (media >= 3) return "media";
  return "generic";
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

const MAX_GIT_CONFIG_BYTES = 64n * 1024n;

/** A marker can identify a project without authorizing a read through a link or a worktree pointer. */
function readGitConfig(path: string): string | undefined {
  const git = join(realpathSync.native(path), ".git");
  if (!lstatSync(git).isDirectory()) return;
  const file = join(git, "config");
  const info = lstatSync(file, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n || info.size > MAX_GIT_CONFIG_BYTES || realpathSync.native(file) !== file) return;

  // Check both the descriptor and its current path before reading. O_NOFOLLOW alone
  // cannot guard a replaced parent directory and is unavailable on Windows.
  const unchanged = (stats: BigIntStats) => stats.isFile() && stats.nlink === 1n &&
    stats.dev === info.dev && stats.ino === info.ino && stats.size === info.size && stats.ctimeNs === info.ctimeNs;
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!unchanged(fstatSync(fd, { bigint: true })) || realpathSync.native(file) !== file ||
        !unchanged(lstatSync(file, { bigint: true }))) return;
    const bytes = Buffer.alloc(Number(info.size));
    if (readSync(fd, bytes) !== bytes.length || !unchanged(fstatSync(fd, { bigint: true }))) return;
    return bytes.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** The origin remote, read from `.git/config`. The one file this scanner opens, and only for its URL. */
export function readGitRemote(path: string): string | undefined {
  try {
    const config = readGitConfig(path);
    if (config === undefined) return;
    const remoteSection = /\[remote "origin"\]([^[]*)/.exec(config);
    const url = remoteSection === null ? undefined : /\n\s*url\s*=\s*(\S+)/.exec(remoteSection[1] ?? "");
    return url?.[1];
  } catch {
    return undefined;
  }
}

/**
 * Walk the approved roots.
 *
 * A directory with a project marker is recorded and **not** descended into: the projects inside a
 * repository are its packages, and offering them as candidates is how a finder ends up proposing
 * `packages/core` instead of the repository the user named.
 */
export async function scanProjects(options: ScanOptions): Promise<ScanOutcome> {
  const startedAt = Date.now();
  const maxDepth = options.maxDepth ?? 5;
  // Bounded, but bounded where a real machine fits: the ceiling used to be twenty thousand entries, which a
  // developer's disk passes in seconds, so the scan reported itself truncated and the index was missing most of
  // what is actually on the machine. It still stops, and it still says so when it does.
  const maxEntries = options.maxEntries ?? 200_000;
  const ignores = new Set([...SYSTEM_IGNORES, ...(options.ignore ?? [])]);
  const projects: ScannedProject[] = [];
  let visited = 0;
  let truncated = false;
  let stoppedEarly = false;

  /*
   * Yield to the event loop every few directories. A synchronous walk over a home directory — one of which is a
   * cloud drive on a real machine — blocks the process for as long as the walk takes: the abort budget cannot fire,
   * requests are not answered, and a node that could not bind its port does not get to say so.
   */
  /*
   * Directories already walked. The roots can nest - the home folder and the drive the node runs from are both
   * roots, and on macOS or Linux one is inside the other - so without this the second walk reports every project
   * the first one found, and the refresh writes the same path twice.
   */
  const walked = new Set<string>();

  let sinceYield = 0;
  const pause = async (): Promise<void> => {
    sinceYield += 1;
    if (sinceYield < 64) return;
    sinceYield = 0;
    await new Promise((done) => setImmediate(done));
  };

  const walk = async (path: string, depth: number): Promise<void> => {
    if (visited >= maxEntries) {
      truncated = true;
      return;
    }
    if (options.signal?.aborted === true) {
      stoppedEarly = true;
      return;
    }
    const key = resolve(path);
    if (walked.has(key)) return;
    walked.add(key);

    let entries: { name: string; isDirectory: () => boolean; isSymbolicLink: () => boolean }[];
    try {
      entries = readdirSync(path, { withFileTypes: true });
    } catch {
      // An unreadable directory is skipped rather than failing the scan: a permission error deep in
      // a home directory must not stop the whole index from refreshing.
      return;
    }
    visited += entries.length;

    // A copy of a node's data (`clarkcant backup`) and what a restore set aside repeat the projects kept in that data.
    // Listing them would offer the same project several times, two of them stale.
    if (isDataCopy(path, entries)) return;

    const markers = markersOf(entries);
    const extensionCounts = new Map<string, number>();
    for (const entry of entries) {
      if (entry.isDirectory()) continue;
      const extension = extensionOf(entry.name);
      if (extension === "") continue;
      extensionCounts.set(extension, (extensionCounts.get(extension) ?? 0) + 1);
    }

    const hasMarker = markers.length > 0;
    const kind = kindFrom({ markers, extensionCounts });
    const isRootItself = options.roots.some((root) => resolve(root) === key);

    // Home and drive roots are search locations. A repository registered at the root itself
    // stays a project, so a refresh keeps its identity and stops before indexing its packages.
    const candidate = isRootItself
      ? entries.some((entry) => entry.name === ".git" && entry.isDirectory() && !entry.isSymbolicLink()) &&
        options.isIndexedGitRoot?.(key)
      : hasMarker || (kind === "media" && extensionCounts.size > 0);
    if (candidate) {
      let mtime: number;
      try {
        mtime = statSync(path).mtimeMs;
      } catch {
        // An unreadable directory is still indexed with a zero mtime, which makes the next refresh
        // re-examine it rather than treating it as unchanged.
        mtime = 0;
      }
      const remote = markers.includes(".git") ? readGitRemote(path) : undefined;
      projects.push({
        path: isRootItself ? key : path,
        name: basename(key),
        kind,
        markers,
        mtime,
        ...(remote === undefined ? {} : { gitRemote: remote }),
      });
      // Recorded, and then: stop only for a marker that means this directory *is* the project. A weak marker is
      // a hint, and a folder of documentation is where people keep their repositories too.
      if (markers.some((marker) => STRONG_MARKERS.has(marker))) return;
    }

    if (depth >= maxDepth) return;
    await pause();
    for (const entry of entries) {
      // `isSymbolicLink` first: a symlink out of the approved root would let the scan index a tree the
      // user never approved, which is the escape this refuses.
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory() !== true) continue;
      if (isIgnored(entry.name, ignores)) continue;
      await walk(join(path, entry.name), depth + 1);
      if (visited >= maxEntries || stoppedEarly) return;
    }
  };

  for (const root of options.roots) {
    if (options.signal?.aborted === true) {
      stoppedEarly = true;
      break;
    }
    await walk(root, 0);
    // Yielding between roots is what keeps a scan from blocking a turn in the same process.
    if (options.yieldBetweenRoots !== undefined) await options.yieldBetweenRoots();
    if (visited >= maxEntries) break;
  }

  return { projects, visited, truncated, stoppedEarly, durationMs: Date.now() - startedAt };
}

/* ------------------------------------------------------------------ *
 * The finder
 * ------------------------------------------------------------------ */

export interface ProjectFinderDeps {
  db: Database;
  nodeId: string;
  now: () => Instant;
  newId: (prefix: string) => string;
  /** Approved roots. Defaults to the home directory, which is the user's own decision. */
  roots: () => readonly string[];
  /** Extra ignored directory names, from `workspace.ignore`. */
  ignore: () => readonly string[];
  /** For a path relative to a root, which is all that travels. */
  home: () => string;
  /** The selector, when one is configured. Absent means the ranking decides. */
  decider?: DecideDeps;
}

export interface ProjectCandidate {
  id: string;
  name: string;
  /** Relative to the approved root, so no absolute home path is ever put in a prompt. */
  relPath: string;
  kind: ProjectKind;
  markers: string[];
  lastUsedAt: string | undefined;
  score: number | undefined;
  how: "alias" | "search" | "recent";
}

export interface RefreshOutcome {
  scanned: number;
  kept: number;
  removed: number;
  truncated: boolean;
  stoppedEarly: boolean;
  durationMs: number;
}

const INDEX_ROW_LIMIT = 10_000;
const PROJECT_PROBE_LIMIT = 64;

/** Refresh the index. Incremental by directory mtime unless `full` is set. */
export async function refreshProjectIndex(
  deps: ProjectFinderDeps,
  options: { full?: boolean; signal?: AbortSignal } = {},
): Promise<RefreshOutcome> {
  const roots = deps.roots();
  const unregisteredGitRoots: string[] = [];

  const scan = await scanProjects({
    roots,
    isIndexedGitRoot: (path) => {
      if (findProjectByPath(deps.db, deps.nodeId, path)) return true;
      // An explicit registration can land after we visit the root but before the walk finishes.
      // Including its path in the prune set preserves that row without creating one on discovery.
      unregisteredGitRoots.push(path);
      return false;
    },
    ignore: deps.ignore(),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    // Between roots, not between entries: yielding per entry would make the scan an order of
    // magnitude slower for the same responsiveness.
    yieldBetweenRoots: async () => {
      await new Promise((done) => setImmediate(done));
    },
  });

  // The walk yields. Read names and registrations once it finishes, before the synchronous write loop.
  const known = new Map(listProjects(deps.db, deps.nodeId, INDEX_ROW_LIMIT).map((project) => [project.path, project]));
  const at = deps.now();
  let kept = 0;
  for (const project of scan.projects) {
    const existing = known.get(project.path) ?? findProjectByPath(deps.db, deps.nodeId, project.path);
    // Replacing .git/config can invalidate a cached origin without changing the project directory's mtime.
    if (options.full !== true && existing !== undefined && existing.mtime === project.mtime &&
        existing.gitRemote === project.gitRemote) {
      kept += 1;
      continue;
    }
    upsertProject(deps.db, {
      projectId: existing?.projectId ?? deps.newId("prj"),
      nodeId: deps.nodeId,
      path: project.path,
      name: project.name,
      aliases: existing?.aliases ?? [],
      ...(existing?.aliasRepositoryId === undefined ? {} : { aliasRepositoryId: existing.aliasRepositoryId }),
      gitRemote: project.gitRemote,
      markers: project.markers,
      kind: project.kind,
      mtime: project.mtime,
      lastUsedAt: existing?.lastUsedAt,
      indexedAt: at,
    });
    kept += 1;
  }

  // Only a scan that actually finished is allowed to prune: a bounded or interrupted scan did not
  // see every directory, and removing what it did not see would delete the index on every miss. Both
  // halves of that have to be checked — an abort before the first walk reports `truncated: false`
  // having scanned nothing, and pruning on that empties the per-node index, taking the aliases and
  // last-use times a rescan cannot reconstruct.
  const removed =
    (options.full === true || !scan.truncated) && !scan.stoppedEarly
      ? pruneProjects(deps.db, deps.nodeId, [...scan.projects.map((project) => project.path), ...unregisteredGitRoots])
      : 0;

  return {
    scanned: scan.projects.length,
    kept,
    removed,
    truncated: scan.truncated,
    stoppedEarly: scan.stoppedEarly,
    durationMs: scan.durationMs,
  };
}

/** Check the spelling before touching the filesystem. The same root must also own the real target. */
export function inspectProjectDirectory(roots: readonly string[], path: string) {
  const outside = {
    ok: false, code: "OUTSIDE_APPROVED_ROOTS", message: "that directory is not inside an approved root",
  } as const;
  const containing = roots.filter((root) => isWithinRoot(root, path));
  if (containing.length === 0) return outside;
  try {
    const physical = realpathSync.native(path);
    const root = containing.find((candidate) => {
      try {
        return isWithinRoot(realpathSync.native(candidate), physical);
      } catch {
        return false;
      }
    });
    if (root === undefined) return outside;
    const stats = statSync(physical);
    if (!stats.isDirectory()) {
      return { ok: false, code: "NOT_A_DIRECTORY", message: "that path is not a directory" } as const;
    }
    return { ok: true, physical, root, stats } as const;
  } catch {
    return { ok: false, code: "PATH_MISSING", message: "there is no directory at that path" } as const;
  }
}

type ProjectQuery = { query: string; kind?: ProjectKind; limit?: number };

/** Check only the bounded search results. Looking up a candidate never walks the directory tree. */
export function findProjectCandidates(
  deps: ProjectFinderDeps,
  input: ProjectQuery,
): { candidates: ProjectCandidate[]; source: "cache" | "empty" } {
  const { candidates } = currentProjectCandidates(deps, input);
  return { candidates, source: candidates.length === 0 ? "empty" : "cache" };
}

// The storage queries apply LIMIT before the finder can check the roots. Widen the
// metadata window only when excluded rows crowd out the requested number of hits.
function* cachedProjectMatches(deps: ProjectFinderDeps, query: string, size: number) {
  const seen = new Set<string>();
  let recent = false;
  for (;;) {
    const hits: ProjectMatch[] = recent ? [] : searchProjects(deps.db, deps.nodeId, query, size);
    // Recent use can prompt a question on a miss. It never makes a directory a name match.
    recent = hits.length === 0;
    const rows = recent
      ? listProjects(deps.db, deps.nodeId, size)
          .filter((project) => project.lastUsedAt !== undefined)
          .map((project) => ({ project, score: undefined, how: "recent" as const }))
      : hits;
    for (const row of rows) {
      if (seen.has(row.project.projectId)) continue;
      seen.add(row.project.projectId);
      yield row;
    }
    if (rows.length < size || size >= INDEX_ROW_LIMIT) return;
    size = Math.min(INDEX_ROW_LIMIT, size * 4);
  }
}

type CandidateMatch = { candidate: ProjectCandidate; names: string[]; aliasRepositoryId: string | undefined };

function currentProjectCandidates(deps: ProjectFinderDeps, input: ProjectQuery): {
  candidates: ProjectCandidate[];
  matches: CandidateMatch[];
  recovery: Exclude<ProjectResolution, { status: "resolved" }> | undefined;
} {
  const limit = input.limit ?? 8;
  const window = Math.max(1, Math.min(INDEX_ROW_LIMIT, limit * 2));
  const probeLimit = Math.max(PROJECT_PROBE_LIMIT, window);
  const roots = deps.roots();
  const available: CandidateMatch[] = [];
  type Refusal = Extract<ProjectResolution, { status: "rejected" }>;
  const staleNames = new Map<string, Refusal>();
  let probes = 0;
  let rejected: Refusal | undefined;
  for (const { project, score, how } of cachedProjectMatches(deps, input.query, window)) {
    if (input.kind !== undefined && project.kind !== input.kind) continue;
    // An unchecked row might be the only live match or a second checkout with the same name.
    if (probes >= probeLimit) {
      return {
        candidates: [],
        matches: [],
        recovery: {
          status: "ask-for-directory",
          question: "Tui chưa kiểm tra được hết các thư mục khớp. Bạn cho tui đường dẫn thư mục cần dùng được không?",
        },
      };
    }
    const names = [project.name, ...project.aliases].map((name) => name.normalize().toLowerCase());
    const checked = inspectProjectDirectory(roots, project.path);
    if (!checked.ok) {
      // An unrelated recent suggestion cannot turn an unindexed name into a rejected match.
      if (how !== "recent") {
        const refusal = { status: "rejected", code: checked.code, message: checked.message } as const;
        rejected ??= refusal;
        for (const name of names) if (mentionsProject(input.query, name)) staleNames.set(name, refusal);
      }
      // A lexical refusal did no filesystem work. It must not consume the probe budget.
      if (!roots.some((root) => isWithinRoot(root, project.path))) continue;
    } else if (!aliasBindingCurrent(project)) {
      // A stale full-text hit can have come from an alias. Only the directory's own name survives.
      const [canonical, ...aliases] = names;
      const refusal = { status: "rejected", code: "PROJECT_UNKNOWN", message: "the project checkout changed" } as const;
      for (const alias of aliases) if (mentionsProject(input.query, alias)) staleNames.set(alias, refusal);
      if (canonical && mentionsProject(input.query, canonical)) {
        available.push({
          candidate: toCandidate(checked.root, project, score, how), names: [canonical], aliasRepositoryId: undefined,
        });
      }
    } else {
      available.push({
        candidate: toCandidate(checked.root, project, score, how), names, aliasRepositoryId: project.aliasRepositoryId,
      });
    }
    probes++;
    if (available.length >= window) break;
  }

  // A live checkout supersedes a stale homonym. When another word in the request also
  // names a stale project, ask about full live mentions only, even if just one remains.
  const current = staleNames.size === 0
    ? available
    : available.filter((item) => item.names.some((name) => mentionsProject(input.query, name)));
  const candidates = rankProjectCandidates(current.map((item) => item.candidate)).slice(0, limit);
  for (const [name, refusal] of staleNames) {
    if (current.some((item) => item.names.includes(name))) continue;
    if (candidates.length === 0) return { candidates, matches: current, recovery: refusal };
    return {
      candidates,
      matches: current,
      recovery: {
        status: "clarify",
        question: "Bạn muốn dùng thư mục nào?",
        options: candidates.slice(0, 5).map((candidate) => candidate.relPath),
      },
    };
  }
  return { candidates, matches: current, recovery: candidates.length === 0 ? rejected : undefined };
}

function toCandidate(
  root: string,
  project: ProjectRecord,
  score: number | undefined,
  // The declaration's own union, so a signal added to the type cannot be silently left out here —
  // which is how `recent` came to be reported as a search hit in the first place.
  how: ProjectCandidate["how"],
): ProjectCandidate {
  return {
    id: project.projectId,
    name: project.name,
    relPath: relativeProjectPath(root, project.path),
    kind: project.kind,
    markers: project.markers,
    lastUsedAt: project.lastUsedAt,
    score,
    how,
  };
}

/**
 * The path as it travels: relative to the approved root that contains it.
 *
 * Relative to the root rather than to the home directory, because a workspace is not always inside
 * home — this repository lives on another volume, and a home-relative path escaped as
 * `../../Volumes/…`, which is both useless to read and a description of the machine's layout. The
 * plan's rule is `relPath-from-root`, and the reason is that the selector and the model see this
 * string: a relative path from an approved root says where something is without saying where the
 * user's home is.
 */
export function relativePaths(deps: ProjectFinderDeps, path: string): string {
  const containing = deps.roots().find((root) => isWithinRoot(root, path));
  return containing === undefined ? "" : relativeProjectPath(containing, path);
}

function relativeProjectPath(root: string, path: string): string {
  const relativeToRoot = relative(root, path);
  // Forward slashes, always.
  //
  // This value is read by a person and by the model — it is what a question offers as a choice and what
  // the transcript shows as "the directory in use" — so it is a name for a location rather than a path
  // for this machine. `path.relative` answers with the platform's separator, which made the same project
  // read as `.data/e2e/x` on one machine and `.data\e2e\x` on another; the branch was found by a browser
  // test that types one and looks for the other.
  return relativeToRoot === "" ? "." : relativeToRoot.split(sep).join("/");
}

/** Exact alias, then recent use, then kind, then the search score, then the shorter name. */
export function rankProjectCandidates(candidates: readonly ProjectCandidate[]): ProjectCandidate[] {
  return [...candidates].sort((left, right) => {
    if (left.how !== right.how) {
      if (left.how === "alias") return -1;
      if (right.how === "alias") return 1;
    }
    const leftUsed = left.lastUsedAt ?? "";
    const rightUsed = right.lastUsedAt ?? "";
    if (leftUsed !== rightUsed) return leftUsed < rightUsed ? 1 : -1;
    if (left.kind !== right.kind && left.kind === "code") return -1;
    if (left.kind !== right.kind && right.kind === "code") return 1;
    if (left.score !== undefined && right.score !== undefined && left.score !== right.score) {
      return left.score - right.score;
    }
    return left.name.length - right.name.length;
  });
}

/** Call after confirming the path is inside the approved roots. Older imported names
 * without a checkout binding retain their existing semantics. */
export function aliasBindingCurrent(project: ProjectRecord): boolean {
  if (project.aliasRepositoryId === undefined) return true;
  try {
    return lstatSync(join(project.path, ".git")).isDirectory() &&
      managedRepositoryId(project.projectId, project.path) === project.aliasRepositoryId;
  } catch {
    return false;
  }
}

export function matchesProjectName(project: ProjectRecord, name: string): boolean {
  const key = name.normalize().toLowerCase();
  return [project.name, ...project.aliases].some((word) => word.normalize().toLowerCase() === key);
}

export type ProjectVerification =
  | { ok: true; project: ProjectRecord }
  | { ok: false; code: "PROJECT_UNKNOWN" | "PATH_MISSING" | "OUTSIDE_APPROVED_ROOTS" | "LEASED"; message: string };

/**
 * Re-check a project before a session is started in it.
 *
 * The index can be stale, the directory can have been moved, and a root can have been removed from
 * the approved list since the scan. Starting a session in a path outside the approved roots is the
 * failure this refuses.
 */
export function verifyProjectLocation(deps: ProjectFinderDeps, projectId: string): ProjectVerification {
  const project = getProject(deps.db, projectId);
  if (project === undefined || project.nodeId !== deps.nodeId) {
    return { ok: false, code: "PROJECT_UNKNOWN", message: "that project is not indexed on this node" };
  }

  const checked = inspectProjectDirectory(deps.roots(), project.path);
  if (!checked.ok) {
    return checked.code === "NOT_A_DIRECTORY" ? { ...checked, code: "PATH_MISSING" } : checked;
  }

  return { ok: true, project: aliasBindingCurrent(project) ? project : { ...project, aliases: [] } };
}

/** Starting a session also requires the source checkout to be free of other writers. */
export function verifyProject(deps: ProjectFinderDeps, projectId: string): ProjectVerification {
  const checked = verifyProjectLocation(deps, projectId);
  if (!checked.ok) return checked;
  const { project } = checked;
  const live = deps.db
    .prepare(
      "SELECT lease_id FROM leases WHERE released_at IS NULL AND expires_at > ? AND resource_id = ? LIMIT 1",
    )
    .get(deps.now(), project.path) as { lease_id: string } | undefined;
  if (live !== undefined) {
    return {
      ok: false,
      code: "LEASED",
      message: "another writer holds a lease on that directory; wait for it to finish",
    };
  }

  return { ok: true, project };
}

/** How a directory was chosen. `path` means the user gave it, not that it was searched for. */
export type ProjectResolutionMode = "jev" | "rank" | "alias" | "path";

export type ProjectResolution =
  | { status: "resolved"; project: ProjectRecord; relPath: string; mode: ProjectResolutionMode; candidates: number }
  | { status: "clarify"; question: string; options: string[] }
  | { status: "ask-for-directory"; question: string }
  | { status: "rejected"; code: string; message: string };

// The selector sees directory labels, never the local evidence behind an alias.
// A full-text hit can also come from part of an alias, without an exact mention.
function aliasEvidence(matches: CandidateMatch[], candidates: ProjectCandidate[], query: string) {
  const mentions = projectNameMatcher(query);
  return matches.flatMap(({ candidate, names: [canonical, ...aliases], aliasRepositoryId }) => {
    if (!aliases.length || candidate.how === "recent" || !candidates.includes(candidate)) return [];
    const mentioned = aliases.filter(mentions);
    // "Atlas Nimbus" can name an alias of Atlas. A mention of Atlas alone still
    // works independently of its aliases, including when they are suspended.
    if (canonical && mentions(canonical) && mentioned.every((name) => canonical.includes(name))) return [];
    return [{ id: candidate.id, aliasRepositoryId, names: mentioned.length ? mentioned : aliases, mentioned }];
  });
}

/**
 * A path the user typed, if their words contain one.
 *
 * The answer to "which directory?" is a path, and a finder that treats it as a search query asks the
 * question again — which is exactly the loop this closes. `~/…` and absolute paths are recognised,
 * quoted or bare; a path containing a space has to be quoted, and that is a rule the user can see
 * rather than one that silently truncates their answer. Trailing punctuation is dropped, because a
 * path rarely ends a sentence without a full stop after it.
 */
export function pathFromIntent(intent: string): string | undefined {
  const quoted = /"([^"]+)"|'([^']+)'/.exec(intent);
  const candidates: string[] = [];
  const quotedValue = quoted?.[1] ?? quoted?.[2];
  if (quotedValue !== undefined) candidates.push(quotedValue);
  // Every spelling of a path a person might type: a home-relative one, a Windows drive letter, a UNC
  // share, and a rooted path. The first version of this matched only the slash forms, so on Windows a
  // typed `D:\...` was treated as a search query and the finder asked the question again — the loop
  // this function exists to close.
  for (const match of intent.match(/(?:^|\s)(~[\\/][^\s]*|[A-Za-z]:[\\/][^\s]*|\\\\[^\s]*|\/[^\s]*)/g) ?? []) {
    candidates.push(match.trim());
  }
  for (const raw of candidates) {
    const trimmed = raw.replace(/[.,;:]+$/, "");
    if (looksLikePath(trimmed)) return trimmed;
  }
  return undefined;
}

/**
 * A tilde at the front of a path, expanded the way the platform would.
 *
 * Both separators are accepted, because the tilde form is typed by hand and `~\` is what a Windows
 * shell offers to complete.
 */
function expandHome(raw: string, home: string): string {
  if (!raw.startsWith("~")) return raw;
  const rest = raw.slice(1);
  if (rest !== "" && !rest.startsWith("/") && !rest.startsWith("\\")) return raw;
  return join(home, rest.replace(/^[\\/]/, ""));
}

/**
 * Index one directory the user named.
 *
 * A named directory is indexed even when it carries no marker, because the user saying "this one" is
 * the signal — the scanner's marker rule exists to keep a home directory from offering hundreds of
 * unremarkable folders, not to tell a user their own folder is not a folder. Everything still has to
 * be inside an approved root: a path is not a way to reach outside what the user approved.
 */
export function indexDirectoryPath(
  deps: ProjectFinderDeps,
  raw: string,
): { ok: true; projectId: string } | { ok: false; code: string; message: string } {
  const path = resolve(expandHome(raw, deps.home()));
  const checked = inspectProjectDirectory(deps.roots(), path);
  if (!checked.ok) return checked;

  const existing = findProjectByPath(deps.db, deps.nodeId, path);
  if (existing !== undefined) return { ok: true, projectId: existing.projectId };

  let entries: { name: string; isDirectory: () => boolean }[];
  try {
    entries = readdirSync(checked.physical, { withFileTypes: true });
  } catch {
    return { ok: false, code: "PATH_UNREADABLE", message: "that directory could not be read" };
  }
  const markers = markersOf(entries);
  const extensionCounts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.isDirectory()) continue;
    const extension = extensionOf(entry.name);
    if (extension === "") continue;
    extensionCounts.set(extension, (extensionCounts.get(extension) ?? 0) + 1);
  }

  const projectId = deps.newId("prj");
  upsertProject(deps.db, {
    projectId,
    nodeId: deps.nodeId,
    path,
    name: basename(path),
    aliases: [],
    gitRemote: markers.includes(".git") ? readGitRemote(checked.physical) : undefined,
    markers,
    kind: kindFrom({ markers, extensionCounts }),
    mtime: checked.stats.mtimeMs,
    lastUsedAt: undefined,
    indexedAt: deps.now(),
  });
  return { ok: true, projectId };
}

/**
 * Resolve what the user meant to a directory.
 *
 * The order is the plan's: candidates from the cache, a refresh on a miss, then one candidate
 * resolves itself, several go to the selector, and anything the selector will not decide becomes a
 * single clarifying question. A directory is never invented, and a path is never guessed.
 */
export async function resolveProject(
  deps: ProjectFinderDeps,
  input: { intent: string; kind?: ProjectKind },
): Promise<ProjectResolution> {
  // The path is read from the user's own words, *before* redaction, and everything that travels keeps
  // using the redacted form below. Two reasons, and the first one was a live defect: the redactor
  // replaces an absolute path with a placeholder — a home path is exactly what it is built to remove —
  // so extracting after it meant a typed directory never resolved and the user was asked for it again,
  // forever. The second is that this is the answer to a question the node asked: it is used locally to
  // open a directory, never sent to a provider, and Phase 11 requires the selector's state to carry no
  // absolute home path at all.
  const typedPath = pathFromIntent(input.intent.slice(0, 500));
  const usableIntent = redactSecrets(input.intent).slice(0, 300);

  // A path is checked first, and deliberately: searching on the words of a path returns whatever else
  // happens to share them, and then the user is asked for the directory they just gave.
  if (typedPath !== undefined) {
    const indexed = indexDirectoryPath(deps, typedPath);
    if (!indexed.ok) return { status: "rejected", code: indexed.code, message: indexed.message };
    const verified = verifyProject(deps, indexed.projectId);
    if (!verified.ok) return { status: "rejected", code: verified.code, message: verified.message };
    return {
      status: "resolved",
      project: verified.project,
      relPath: relativePaths(deps, verified.project.path),
      mode: "path",
      candidates: 1,
    };
  }

  const query = { query: usableIntent, ...(input.kind === undefined ? {} : { kind: input.kind }) };
  let result = currentProjectCandidates(deps, query);

  // A miss on a cold index is a scan, not a failure. The scan is awaited here because the caller is
  // about to answer the user; the *background* refresh on mount is the one that must not block.
  if (!result.recovery && result.candidates.length === 0) {
    await refreshProjectIndex(deps, { full: false });
    result = currentProjectCandidates(deps, query);
  }

  if (result.recovery) return result.recovery;
  const { candidates } = result;
  if (candidates.length === 0) {
    return {
      status: "ask-for-directory",
      question:
        "Tui không tìm thấy thư mục nào khớp. Bạn cho tui đường dẫn thư mục cần dùng được không?",
    };
  }

  const aliases = aliasEvidence(result.matches, candidates, usableIntent);
  const recheckAliases = (): Exclude<ProjectResolution, { status: "resolved" }> | undefined => {
    if (!aliases.length) return undefined;
    const current = currentProjectCandidates(deps, query);
    if (current.recovery) return current.recovery;
    for (const original of aliases) {
      const match = current.matches.find(({ candidate }) => candidate.id === original.id);
      if (!match || match.candidate.how === "recent" || match.aliasRepositoryId !== original.aliasRepositoryId ||
          !original.names.every((name) => match.names.includes(name, 1))) {
        return {
          status: "rejected",
          code: "PROJECT_UNKNOWN",
          message: "The project alias or checkout changed. Choose the project again.",
        };
      }
      for (const name of original.mentioned) {
        const sameName = current.matches.filter((item) => item.names.includes(name));
        if (sameName.length > 1) {
          return {
            status: "clarify",
            question: "Bạn muốn dùng thư mục nào?",
            options: sameName.slice(0, 5).map((item) => item.candidate.relPath),
          };
        }
      }
    }
    return undefined;
  };

  const pick = (id: string, mode: ProjectResolutionMode): ProjectResolution => {
    const verified = verifyProject(deps, id);
    if (!verified.ok) return { status: "rejected", code: verified.code, message: verified.message };
    const changed = recheckAliases();
    if (changed) return changed;
    return {
      status: "resolved",
      project: verified.project,
      relPath: relativePaths(deps, verified.project.path),
      mode,
      candidates: candidates.length,
    };
  };

  /** The question asked instead of opening the directory used last. */
  const offerRecent = (candidate: { relPath: string }): ProjectResolution => ({
    status: "clarify",
    question: `Tui không tìm thấy thư mục nào khớp. Có phải bạn muốn dùng ${candidate.relPath} (thư mục dùng gần đây nhất) không?`,
    options: [candidate.relPath],
  });

  /**
   * Resolve a candidate, unless it is only the directory used last.
   *
   * A recent candidate is a proposal and not a match, so it is never opened silently — asking for a
   * project that does not exist must not open whatever was used before it. The single-candidate path
   * has always refused it; the decider path did not, so a selector choosing from a list could do exactly
   * what the rule forbids. Found by the browser test that types a name nothing matches and expects a
   * question rather than a session.
   */
  const resolve = (candidate: { how: string; id: string; relPath: string }, mode: ProjectResolutionMode): ProjectResolution =>
    candidate.how === "recent" ? offerRecent(candidate) : pick(candidate.id, mode);

  const single = candidates[0];
  if (candidates.length === 1 && single !== undefined) {
    return resolve(single, single.how === "alias" ? "alias" : "rank");
  }

  if (deps.decider !== undefined) {
    const decision = await decideProject(deps.decider, {
      intent: usableIntent,
      candidates: candidates.map((candidate) => ({
        id: candidate.id,
        name: candidate.name,
        relPath: candidate.relPath,
        kind: candidate.kind,
        markers: candidate.markers,
      })),
      verify: (id) => verifyProject(deps, id).ok && !recheckAliases(),
    });
    if (decision.status === "selected") {
      const chosen = candidates.find((candidate) => candidate.id === decision.id);
      return chosen === undefined ? pick(decision.id, "jev") : resolve(chosen, "jev");
    }
    const changed = recheckAliases();
    if (changed) return changed;
    // The roots may have changed while the selector was deciding. A clarification also
    // discloses directory names, so check each option again before handing it to the caller.
    for (const candidate of candidates) {
      const checked = verifyProjectLocation(deps, candidate.id);
      if (!checked.ok) return { status: "rejected", code: checked.code, message: checked.message };
      candidate.relPath = relativePaths(deps, checked.project.path);
    }
  }

  // One question, never a guess: two directories with similar names is exactly the case the plan
  // names, and answering with the wrong repository is worse than asking.
  const asked = disambiguate(candidates.map((candidate) => ({ id: candidate.id, label: candidate.relPath })));
  if (asked.resolved) {
    const chosen = candidates.find((candidate) => candidate.id === asked.id);
    return chosen === undefined ? pick(asked.id, "rank") : resolve(chosen, "rank");
  }
  return { status: "clarify", question: asked.question, options: asked.options };
}

/** A command can run immediately. Only a verified folder can release the turn's lookup guard. */
export async function resolveCommandFolder(deps: ProjectFinderDeps, intent: string) {
  const ask = (options: string[] = [], message = "Bạn muốn dùng thư mục được phép nào?") => {
    // Different roots can show the same relative label. A reply could not bind it to one folder.
    if (options.some((label) => !indexedFolderOption(deps, label))) {
      return { status: "ask", message: "Bạn cho biết đường dẫn chính xác đến thư mục cần dùng nhé.", options: [] } as const;
    }
    return { status: "ask", message, options } as const;
  };
  const location = intent.trim().replace(/^(["'])(.+)\1$/u, "$2");
  const name = location.replace(/^(?:(?:in (?:the )?)?(?:project|repository|repo)|(?:trong )?(?:dự án|kho git))\s+/iu, "");
  const matches = (project: ProjectRecord) => matchesProjectName(project, location) || matchesProjectName(project, name);
  const choose = (id: string, byName: boolean) => {
    const checked = verifyProject(deps, id);
    if (!checked.ok) return ask([], checked.message);
    if (byName && !matches(checked.project)) return ask();
    return { status: "resolved", cwd: checked.project.path, relPath: relativePaths(deps, checked.project.path) } as const;
  };

  // In find_project results ~/ means an indexed location under an approved root, even when home is also a root.
  if (location.startsWith("~")) {
    const folder = indexedFolder(deps, location, false);
    return folder ? choose(folder.projectId, false) : ask();
  }
  if (looksLikePath(location)) {
    const indexed = indexDirectoryPath(deps, location);
    return indexed.ok ? choose(indexed.projectId, false) : ask([], indexed.message);
  }
  if (!location || location.length > 300 || redactSecrets(location) !== location || pathFromIntent(location)) return ask();

  // Use full names and current aliases before considering search rank. Suggestions can crowd out a
  // namesake, and full-text search may discard a short name or match only part of a longer one.
  const lookup = () => {
    const rows = listProjects(deps.db, deps.nodeId, INDEX_ROW_LIMIT + 1);
    if (rows.length > INDEX_ROW_LIMIT) return ask();
    const named = rows.filter(matches);
    if (named.length > PROJECT_PROBE_LIMIT) return ask();
    const exact = named.flatMap(({ projectId }) => {
      const checked = verifyProjectLocation(deps, projectId);
      return checked.ok && matches(checked.project) ? [checked.project] : [];
    });
    if (exact.length === 1 && exact[0]) return choose(exact[0].projectId, true);
    if (exact.length) return ask(exact.slice(0, 5).map((item) => relativePaths(deps, item.path)));

    const { candidates, recovery } = currentProjectCandidates(deps, { query: location });
    if (recovery) return ask(recovery.status === "clarify" ? recovery.options : []);
    if (candidates.length) return ask(candidates.slice(0, 5).map((item) => item.relPath));
    return undefined;
  };
  const cached = lookup();
  if (cached) return cached;
  const scan = await refreshProjectIndex(deps, { full: false });
  return scan.truncated || scan.stoppedEarly ? ask() : lookup() ?? ask();
}

/** Record a use, which is what makes recent-use a real signal on the next question. */
export function markProjectUsed(deps: ProjectFinderDeps, projectId: string): boolean {
  return touchProjectUse(deps.db, projectId, deps.now());
}

/** A short context block for the initial prompt: what was chosen, and how to change it. */
export function projectContext(project: ProjectRecord): string {
  const markers = project.markers.slice(0, 6).join(", ");
  return (
    `Thư mục đã chọn: ${project.name} (${project.kind}${markers === "" ? "" : `, dấu hiệu: ${markers}`}). ` +
    "Nếu không phải, nói \"không phải, dùng dự án X\"."
  );
}

export function findProjectById(deps: ProjectFinderDeps, projectId: string): ProjectRecord | undefined {
  const checked = verifyProjectLocation(deps, projectId);
  return checked.ok ? checked.project : undefined;
}

export function findProjectAtPath(deps: ProjectFinderDeps, path: string): ProjectRecord | undefined {
  const project = findProjectByPath(deps.db, deps.nodeId, path);
  return project && inspectProjectDirectory(deps.roots(), project.path).ok ? project : undefined;
}

function folderOption(roots: readonly string[], project: ProjectRecord): QuestionOption | undefined {
  const checked = inspectProjectDirectory(roots, project.path);
  if (!checked.ok) return;
  // A refresh can keep the index row when a different directory replaces this
  // one. Bind both identities, without storing a machine path on the card.
  const { dev, ino, birthtimeMs } = checked.stats;
  const identity = [project.projectId, checked.physical, dev, ino, birthtimeMs];
  const id = "folder_" + createHash("sha256").update(JSON.stringify(identity)).digest("base64url");
  return { id, label: relativeProjectPath(checked.root, project.path) };
}

/** A project chip identifies the row even when two roots share a displayed location. */
export function indexedFolderOptionById(deps: ProjectFinderDeps, projectId: string) {
  const project = getProject(deps.db, projectId);
  return project?.nodeId === deps.nodeId ? folderOption(deps.roots(), project) : undefined;
}

// A relative location may occur under more than one root. Never pick a winner by
// search rank, by root order or by silently indexing a new folder on an answer.
function indexedFolder(deps: ProjectFinderDeps, input: string, typed: boolean) {
  // On a lookup card "~/" is the finder's approved-root prefix, including when
  // copied into a text answer. Expanding it against home could select a sibling.
  const location = input.replace(/^~[\\/]/u, "");
  if (!location || location.startsWith("~") || location.split(/[\\/]/u).includes("..")) return;
  const roots = deps.roots();
  const absolute = looksLikePath(location);
  if (absolute && (!typed || input !== location)) return;
  const paths = absolute ? [resolve(location)] : roots.map((root) => resolve(root, location));
  let match: { option: QuestionOption; projectId: string } | undefined;
  for (const path of new Set(paths)) {
    const project = findProjectByPath(deps.db, deps.nodeId, path);
    if (!project) continue;
    if (match) return;
    const option = folderOption(roots, project);
    if (!option || (!absolute && option.label !== location.split(sep).join("/"))) return;
    match = { option, projectId: project.projectId };
  }
  return match;
}

export function indexedProjectIdAtLocation(deps: ProjectFinderDeps, location: string) {
  return indexedFolder(deps, location, true)?.projectId;
}

export function indexedFolderOption(deps: ProjectFinderDeps, location: string) {
  return indexedFolder(deps, location, false)?.option;
}

/** Convert the finder's display spelling into a host choice before a card is stored. */
export function bindProjectOption(deps: ProjectFinderDeps, option: QuestionOption): QuestionOption {
  const folder = indexedFolderOption(deps, option.label);
  return folder ? { ...option, ...folder } : option;
}

/** Only the typed path or the exact stored choice can resolve this answer. */
export function verifiedProjectAnswer(deps: ProjectFinderDeps, answer: { location: string; optionId?: string }) {
  const location = answer.optionId === undefined ? answer.location.replace(/^(["'])(.+)\1$/u, "$2") : answer.location;
  if (!location) return;
  const folder = indexedFolder(deps, location, answer.optionId === undefined)?.option;
  if (answer.optionId !== undefined && folder?.id !== answer.optionId) return;
  return folder?.label;
}

/**
 * `find_project`, as the Session Manager exposes it to the main model.
 *
 * The tool returns names and relative paths, never absolute ones: the model is choosing a directory
 * to work in, and a home path in a prompt is a path in a log.
 */
export function createFindProjectTool(deps: ProjectFinderDeps, beginLookup?: () => () => void): ToolDefinition {
  return {
    name: "find_project",
    label: "Tìm thư mục dự án",
    description:
      "Find a project or folder by name, alias or topic within approved roots. ~/ marks a path relative to an approved root. " +
      "Use it when the user names a project without giving a path. Pass refresh: true to rescan approved roots. " +
      "If the result asks for clarification, ask the person for the approved directory and wait for a new message.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: { type: "string", description: "What the user called the project, in their words." },
        kind: { type: "string", description: "Restrict to one kind.", enum: ["code", "docs", "media", "generic"] },
        refresh: {
          type: "boolean",
          description:
            "Rebuild the index from approved folders before searching.",
        },
      },
    },
    promptSnippet: "find_project — locate a project directory on this machine",
    execute: async (params: Record<string, unknown>): Promise<{ text: string }> => {
      // A miss, exception or ambiguous result keeps the current message in clarification.
      const resolved = beginLookup?.();
      const query = typeof params.query === "string" ? params.query : "";
      if (query.trim() === "") return { text: "No query was given." };
      const kind =
        params.kind === "code" || params.kind === "docs" || params.kind === "media" || params.kind === "generic"
          ? params.kind
          : undefined;

      // A checkout created since startup may need a fresh scan of the approved roots.
      let rebuilt: string | undefined;
      if (params.refresh === true) {
        const outcome = await refreshProjectIndex(deps, {});
        rebuilt = `Rebuilt the index: ${outcome.scanned} scanned, ${outcome.kept} already known, ${outcome.removed} gone`;
        if (outcome.truncated || outcome.stoppedEarly) {
          return { text: rebuilt + " — the scan stopped early. Ask for the approved directory path." };
        }
      }
      const prefix = rebuilt === undefined ? "" : `${rebuilt}\n`;

      const { candidates, recovery } = currentProjectCandidates(deps, { query, ...(kind === undefined ? {} : { kind }) });
      if (recovery?.status === "ask-for-directory") {
        return { text: prefix + "The lookup was incomplete. Ask for the approved directory path." };
      }
      if (recovery?.status === "clarify") {
        return { text: prefix + "Ask which approved directory to use before continuing.\n" + recovery.options.join("\n") };
      }
      if (candidates.length === 0) {
        return { text: prefix + "No approved indexed directory matches. Ask which approved directory to use." };
      }
      const lines = candidates.map(
        (candidate) => `- ${candidate.name} (${candidate.kind}) at ~/${candidate.relPath}`,
      );
      // The index uses "alias" for an exact name or alias. A sole text-search hit
      // (e.g. Archive-notes for Archive) is still just a suggestion.
      if (candidates.length !== 1 || candidates[0]?.how !== "alias") {
        return { text: prefix + "Ask which approved directory to use before continuing.\n" + lines.join("\n") };
      }
      resolved?.();
      return { text: `${prefix}${candidates.length} match(es):\n${lines.join("\n")}` };
    },
  };
}

export { homedir };
