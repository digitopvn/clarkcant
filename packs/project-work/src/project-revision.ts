import { lstatSync, realpathSync } from "node:fs";
import { lstat, opendir } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

import { containsSecretShape } from "@clarkcant/contracts";

import { managedGitBytes, managedRepositoryId, pointer } from "./managed-git.ts";

export type Git = (...args: string[]) => Promise<Buffer>;
const decode = (bytes: Buffer) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

export function inspection(root: string, stop?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  const signal = stop ? AbortSignal.any([stop, timeout]) : timeout;
  const git: Git = (...args) => managedGitBytes(root, ["--git-dir=.git", ...args], signal);
  return { signal, git };
}

export function safeBranch(name: string) {
  return name.length <= 128 && !/^(?:HEAD$|refs\/|[a-f0-9]{40}$|[a-f0-9]{64}$)/i.test(name) &&
    !name.includes("..") && !containsSecretShape(name) &&
    name.split("/").every((part) => /^[a-z0-9_][a-z0-9_.-]*$/i.test(part) && !/(?:\.|\.lock)$/i.test(part));
}

/** Git follows links inside loose object buckets, packs and ref namespaces. Check them before starting Git. */
export async function identity(root: string, projectId: string, signal: AbortSignal, checkout = false) {
  const dir = join(root, ".git");
  const entry = (file: string) => lstatSync(join(dir, file), { throwIfNoEntry: false });
  if (!isAbsolute(root) || !lstatSync(root).isDirectory() || !lstatSync(dir).isDirectory() || entry("commondir") ||
    ["HEAD", "config", "config.worktree", "index", "packed-refs"].some((file) => entry(file)?.isFile() === false) ||
    !entry("objects")?.isDirectory() || !entry("refs")?.isDirectory()) return;
  const folders = [dir];
  let seen = 0;
  for (const folder of folders) {
    signal.throwIfAborted();
    if (!(await lstat(folder)).isDirectory()) return;
    for await (const child of await opendir(folder, { bufferSize: 128 })) {
      signal.throwIfAborted();
      if (++seen > 16_384 || child.name.includes("\ufffd") || (!child.isDirectory() && !child.isFile())) return;
      if (!child.isDirectory()) continue;
      // Adding a worktree writes shared branch logs and creates its own Git metadata here.
      if (folder === dir && !/^(?:objects|refs|info|reftable)$/i.test(child.name) &&
        !(checkout && /^(?:logs|worktrees)$/i.test(child.name))) continue;
      if (folders.length >= 1024) return;
      folders.push(join(folder, child.name));
    }
  }
  if (entry("objects/info/alternates")) return;
  return managedRepositoryId(projectId, root);
}

export async function repository(git: Git, root: string) {
  // Configuration can change between processes. Never ask Git to convert working files, even after this check.
  const config = decode(await git("config", "--no-includes", "--list", "--name-only", "-z"));
  if (config.split("\0").some((key) => /^(?:filter\.|include(?:if)?\.|core\.(?:worktree|attributesfile|excludesfile)$)/i.test(key))) return;
  const [top, dir, common, current] = decode(await git("rev-parse", "--show-toplevel", "--absolute-git-dir",
    "--path-format=absolute", "--git-common-dir", "--symbolic-full-name", "HEAD")).trimEnd().split(/\r?\n/);
  if (!top || !dir || !common || realpathSync.native(top) !== realpathSync.native(root) ||
    realpathSync.native(dir) !== realpathSync.native(join(root, ".git")) || dir !== common) return;
  return { current };
}

/** Strict shortening excludes a name that could also mean a tag. Never return a truncated set of refs. */
export async function localHeads(git: Git, limit: number, ...refs: string[]) {
  const bytes = await git("-c", "core.warnAmbiguousRefs=true", "for-each-ref", "--ignore-case", "--count=" + (limit + 1),
    "--format=%(refname)%00%(refname:short)%00%(objecttype)%00%(symref)%00%(objectname)", ...refs);
  if (bytes.length > 256 * 1024) return;
  const records = decode(bytes).trimEnd().split(/\r?\n/);
  if (records.length > limit) return;
  const heads = new Map<string, string>();
  const names = new Set<string>();
  for (const record of records) {
    const [full, branch, type, alias, head] = record.split("\0");
    if (!branch || !safeBranch(branch) || full !== "refs/heads/" + branch || type !== "commit" || alias !== "" ||
      !head || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) continue;
    if (names.has(branch.toLowerCase())) return;
    names.add(branch.toLowerCase());
    heads.set(branch, head);
  }
  return heads;
}

/** The selected commit is the task's base SHA. Keep the original checkout's branch and tip separately. */
export interface PinnedProjectBranch {
  projectId: string;
  repositoryId: string;
  branch: string;
  sourceBranch: string;
  sourceHead: string;
}

type ProjectRevision = { root: string; expectedHead: string; signal?: AbortSignal | undefined };

/** Pin both direct local refs, without consulting or changing any working files or the person's index. */
export async function captureProjectRevision(
  input: ProjectRevision & { projectId: string; branch: string },
): Promise<PinnedProjectBranch> {
  const { root, projectId, branch, expectedHead } = input;
  const { signal, git } = inspection(root, input.signal);
  const failure = new Error("The project or its Git revision could not be verified.");
  try {
    signal.throwIfAborted();
    if (!projectId || !safeBranch(branch) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(expectedHead) ||
      relative(root, realpathSync.native(root))) throw failure;
    const repositoryId = await identity(root, projectId, signal, true);
    if (!repositoryId) throw failure;
    const current = (await repository(git, root))?.current;
    const sourceBranch = current?.match(/^refs\/heads\/(.+)$/)?.[1];
    if (!current || !sourceBranch || !safeBranch(sourceBranch)) throw failure;
    const refs = [...new Set([current, "refs/heads/" + branch])];
    const heads = await localHeads(git, refs.length, ...refs);
    const sourceHead = heads?.get(sourceBranch);
    if (!sourceHead || heads?.get(branch) !== expectedHead ||
      await identity(root, projectId, signal, true) !== repositoryId ||
      pointer(join(root, ".git", "HEAD")) !== "ref: " + current) throw failure;
    signal.throwIfAborted();
    return { projectId, repositoryId, branch, sourceBranch, sourceHead };
  } catch {
    // Git diagnostics can contain private paths or ref names.
    input.signal?.throwIfAborted();
    throw failure;
  }
}

/** The pinned commit is still in that same repository. Unlike the check below, its branches may have moved since. */
export async function verifyPinnedCommit(
  input: ProjectRevision & { pinnedBranch: PinnedProjectBranch },
): Promise<void> {
  const { root, expectedHead, pinnedBranch: pin } = input;
  const { signal, git } = inspection(root, input.signal);
  try {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(expectedHead) || relative(root, realpathSync.native(root)) ||
      await identity(root, pin.projectId, signal, true) !== pin.repositoryId || !(await repository(git, root)) ||
      decode(await git("cat-file", "-t", expectedHead)).trim() !== "commit") throw new Error("Unknown commit.");
  } catch {
    // Git diagnostics can contain private paths.
    input.signal?.throwIfAborted();
    throw new Error("The pinned commit could not be verified.");
  }
}

export async function verifyProjectRevision(
  input: ProjectRevision & { pinnedBranch: PinnedProjectBranch },
): Promise<void> {
  const { pinnedBranch: pin } = input;
  const live = await captureProjectRevision({ ...input, projectId: pin.projectId, branch: pin.branch });
  if (live.repositoryId !== pin.repositoryId || live.sourceBranch !== pin.sourceBranch || live.sourceHead !== pin.sourceHead) {
    throw new Error("The project or the original checkout changed.");
  }
}
