import { constants, realpathSync } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";

import { containsSecretShape } from "@clarkcant/contracts";

import { managedRepositoryId } from "./managed-git.ts";
import { identity, inspection, localHeads, repository, safeBranch, type Git } from "./project-revision.ts";

type Location = { symbol: string; path: string };
type Target = {
  root: string; projectId: string; branch?: string; expectedHead?: string; signal: AbortSignal;
  /** Read the commit as it is, whatever the original folder holds: for work done in a copy of that commit. */
  committed?: true;
};
type Observation = { repositoryId: string; branch: string; head: string; matches: Location[] };
type Search = { spellings: readonly string[] } | { folded: string; any?: boolean };
const decode = (bytes: Buffer) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

function source(path: string) {
  return path.length <= 240 && /\.(?:[cm]?[jt]sx?|vue|svelte|py|rb|go|rs|java|kt|swift|php|cs|c|cpp|h|hpp)$/i.test(path) &&
    !/\p{Default_Ignorable_Code_Point}/u.test(path) &&
    path.split("/").every((part) => /^[\p{L}\p{N}\p{So}_@][\p{L}\p{N}\p{M}\p{So}_@. -]*$/u.test(part) && !/[. ]$/.test(part) &&
      !/^(?:node_modules|vendor|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part) &&
      !/(?:^|[ @._-])(?:private|secrets?|credentials?|passwords?)(?:[ @._-]|$)/i.test(part)) &&
    !containsSecretShape("/" + path);
}

/** Pin local tips before the speaker names a branch. This is transient context, never authority to use one. */
export async function snapshotSymbolBranches(input: {
  root: string; projectId: string; signal: AbortSignal;
}): Promise<{ repositoryId: string; heads: ReadonlyMap<string, string> } | undefined> {
  try {
    const { root, projectId } = input;
    if (!projectId || input.signal.aborted) return;
    const { signal, git } = inspection(root, input.signal);
    const repositoryId = await identity(root, projectId, signal);
    if (!repositoryId || !await repository(git, root)) return;
    const heads = await localHeads(git, 512, "refs/heads/");
    if (!heads?.size || await identity(root, projectId, signal) !== repositoryId || signal.aborted) return;
    return { repositoryId, heads };
  } catch {
    // Neither local Git diagnostics nor incomplete observations belong in a voice session.
    return undefined;
  }
}

async function revision(git: Git, root: string, requested?: string, committed = false) {
  const repo = await repository(git, root);
  if (!repo) return;
  const { current } = repo;
  const branch = requested ?? current?.match(/^refs\/heads\/(.+)$/)?.[1];
  if (!branch || !safeBranch(branch)) return;
  const ref = "refs/heads/" + branch;
  const head = (await localHeads(git, 1, ref))?.get(branch);
  if (!head) return;
  if (current === ref && !committed) {
    const index = await git("ls-files", "--cached", "--sparse", "-v", "-z");
    if (index.length > 2 * 1024 * 1024 || decode(index).split("\0").some((entry) => entry && !entry.startsWith("H "))) return;
    // A staged change can be hidden by an unstaged edit restoring the same working bytes.
    await git("diff-index", "--cached", "--quiet", "--no-ext-diff", "--no-textconv", "--no-renames",
      "--ignore-submodules=all", head, "--");
  }
  return { branch, head, checkedOut: current === ref && !committed };
}

/** Compare only bounded candidates. A link or junction in a parent can redirect even an unchanged file. */
async function unchanged(root: string, path: string, expected: Buffer, signal: AbortSignal) {
  let file = root;
  for (const part of path.split("/")) {
    signal.throwIfAborted();
    if (!(await lstat(file)).isDirectory()) return false;
    file = join(file, part);
  }
  const before = await lstat(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size !== BigInt(expected.length)) return false;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
      opened.ctimeNs !== before.ctimeNs || await realpath(file) !== file) return false;
    signal.throwIfAborted();
    const local = Buffer.alloc(expected.length);
    const { bytesRead } = await handle.read(local);
    return bytesRead === local.length && local.equals(expected) && (await handle.stat({ bigint: true })).ctimeNs === opened.ctimeNs;
  } finally {
    await handle.close();
  }
}

/** Limit Git to literal, regular source files from the pinned tree, including on Windows with its shorter argv. */
async function locations(git: Git, head: string, search: Search, signal: AbortSignal, checkout?: string) {
  const tree = await git("ls-tree", "--full-tree", "-rlz", head);
  if (tree.length > 2 * 1024 * 1024) return;
  const files = new Map<string, string>();
  let total = 0;
  for (const entry of decode(tree).split("\0")) {
    if (!entry || !entry.startsWith("100")) continue;
    const item = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t(.+)$/s.exec(entry);
    if (!item) return;
    if (!source(item[3]!)) continue;
    const size = Number(item[2]);
    total += size;
    if (!Number.isFinite(size) || size > 1024 * 1024 || total > 32 * 1024 * 1024 || files.size >= 4096) return;
    files.set(item[3]!, item[1]!);
  }

  const paths = [...files.keys()];
  const patterns = "folded" in search ? ["-i", "-e", search.folded] : search.spellings.flatMap((name) => ["-e", name]);
  const candidates = new Set<string>();
  for (let start = 0; start < paths.length;) {
    let end = start;
    for (let length = 0; end < paths.length && length < 20_000; end++) length += paths[end]!.length + 3;
    let names: Buffer;
    try {
      names = await git("--literal-pathspecs", "grep", "-lzaF", "--full-name", "--no-color", "--no-textconv",
        "--no-recurse-submodules", "--threads=1", ...patterns, head, "--", ...paths.slice(start, end));
    } catch (error) {
      // Git grep reports an empty result with exit code 1.
      if (!(error instanceof Error && "code" in error && error.code === 1)) throw error;
      names = Buffer.alloc(0);
    }
    start = end;
    for (const name of decode(names).split("\0")) {
      if (!name) continue;
      const path = name.slice(head.length + 1);
      if (!name.startsWith(head + ":") || !files.has(path)) return;
      candidates.add(path);
      if (candidates.size > 16) return;
    }
  }
  const matches: Location[] = [];
  const variants = new Set<string>();
  for (const path of candidates) {
    const bytes = await git("cat-file", "blob", files.get(path)!);
    if (bytes.includes(0)) continue;
    if (checkout && !await unchanged(checkout, path, bytes, signal)) return;
    // Git's word boundary would also match $getUserId and can depend on the machine's locale.
    const found = new Set<string>();
    for (const [word] of decode(bytes).matchAll(/[\p{ID_Continue}$\u200c\u200d]+/gu)) {
      if ("folded" in search) {
        if (word.length !== search.folded.length || !/^[a-z0-9_]+$/i.test(word) || word.toLowerCase() !== search.folded) continue;
        // Case alone can change whether a name resembles a credential. Never omit just the unsafe variant.
        if (!variants.has(word) && (variants.size >= 8 || containsSecretShape(word))) return;
        variants.add(word);
      } else if (!search.spellings.includes(word)) continue;
      found.add(word);
    }
    for (const symbol of found) matches.push({ symbol, path });
    if (matches.length > 16) return;
  }
  if ("folded" in search && search.any !== true && variants.size < 2) return;
  return matches;
}

/** Look up only the exact spellings already supplied by the conversation. */
export async function inspectSymbolLocations(input: Target & { spellings: readonly string[] }): Promise<Observation | undefined> {
  if (!Array.isArray(input.spellings) || input.spellings.length < 2 || input.spellings.length > 8) return;
  const spellings = [...new Set(input.spellings)];
  if (spellings.length < 2 || spellings.some((name) => typeof name !== "string" || !/^[a-z_$][a-z0-9_$]{0,79}$/i.test(name) ||
    name.toLowerCase() !== spellings[0]!.toLowerCase() || containsSecretShape(name))) return;
  return observe(input, { spellings });
}

/**
 * Discover a case collision from one compact identifier on an explicitly named branch. Read from the commit alone, the
 * answer is every spelling there is, which can be one or none: undefined then only means that it could not be read.
 */
export async function discoverSymbolLocations(input: Target & { branch: string; folded: string }): Promise<Observation | undefined> {
  const { folded } = input;
  if (!input.branch || typeof folded !== "string" || !/^[a-z_][a-z0-9_]{2,79}$/.test(folded) || containsSecretShape(folded)) return;
  return observe(input, { folded, any: input.committed === true });
}

/** Observed occurrences only. No source lines, checkout, selection or dispatch. An incomplete scan exposes no paths. */
async function observe(input: Target, search: Search): Promise<Observation | undefined> {
  try {
    const { root, projectId, branch, expectedHead } = input;
    if (!projectId || input.signal.aborted || (branch !== undefined && !safeBranch(branch))) return;
    const { signal, git } = inspection(root, input.signal);
    const repositoryId = await identity(root, projectId, signal);
    if (!repositoryId) return;
    const physicalRoot = realpathSync.native(root);
    const pinned = await revision(git, root, branch, input.committed);
    if (!pinned || (expectedHead !== undefined && pinned.head !== expectedHead)) return;
    const matches = await locations(git, pinned.head, search, signal, pinned.checkedOut ? physicalRoot : undefined);
    if (!matches || await identity(root, projectId, signal) !== repositoryId) return;
    const after = await revision(git, root, branch, input.committed);
    if (!after || after.branch !== pinned.branch || after.head !== pinned.head || after.checkedOut !== pinned.checkedOut ||
      managedRepositoryId(projectId, root) !== repositoryId || signal.aborted) return;
    return { repositoryId, branch: pinned.branch, head: pinned.head, matches };
  } catch {
    // Git diagnostics can contain source paths.
    return undefined;
  }
}
