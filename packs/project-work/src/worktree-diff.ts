import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { constants, existsSync, realpathSync } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";

import { projectRelativePathSchema, type Evidence, type Instant, type RunRecord } from "@clarkcant/contracts";

import {
  checkManagedCheckout,
  managedBaseSha,
  managedBranchFor,
  managedGitBytes,
  managedRepositoryId,
  managedWorktreePath,
  type ManagedWorktree,
} from "./managed-worktree.ts";
import { checkReadmeFile, readmeFiles, type ReadmePatch } from "./readme-patch.ts";

const diff = ["--binary", "--full-index", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--no-relative"];
type ExpectedEdit = { relativePath: string; output: { path: string; sha256: string } };
type SelectedPatch = { selectedFile: string; allowClean?: boolean; patch?: string; cleanSha256?: string };
/** Every change in a checkout as one text patch, for a run that was not held to a single file. */
type WholePatch = { maxBytes: number; whole?: string };
type PatchRequest = ReadmePatch | SelectedPatch | WholePatch;
type DiffTree = Pick<ManagedWorktree, "taskId" | "repoPath" | "repositoryId" | "path" | "baseSha"> & {
  /** A single-file draft requires one unstaged content change, not just a readable Git diff. */
  expectedEdit?: ExpectedEdit;
  /** The relative path re-derived from the host-owned task at comparison time. */
  selectedFile?: string;
};

/**
 * Why a checkout's changes cannot be read, or opened as a patch, when there is something a person can do or be told
 * about it. `repository`: another Git repository lies inside, at `path`. `staged`: what is staged is not what the files
 * hold. `too-large` and `not-text`: there is no patch a person could read in full.
 */
export type UnreadableDiff = { why: "repository"; path: string } | { why: "staged" | "too-large" | "not-text" };
type NoteUnreadable = (reason: UnreadableDiff) => void;

/** Never trim or decode patch bytes. An oversized or incomplete read cannot identify a diff. */
async function git(cwd: string, args: string[], signal: AbortSignal): Promise<Buffer> {
  try {
    return await managedGitBytes(cwd, args, signal);
  } catch (cause) {
    // --no-index reports a difference with exit 1, including the addition of an empty file.
    if (args[1] === "--no-index" && cause instanceof Error && "code" in cause && cause.code === 1
      && "stdout" in cause && Buffer.isBuffer(cause.stdout) && cause.stdout.length > 0) return cause.stdout;
    throw cause;
  }
}

const sha256 = (bytes: Buffer): Buffer => createHash("sha256").update(bytes).digest();
const decode = (bytes: Buffer): string => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

/** Only the host's selected path is opened. The worker's report must match its name and exact bytes. */
async function fileDigest(root: string, relativePath: string, signal: AbortSignal, output?: ExpectedEdit["output"], textOnly = false) {
  const mismatch = new Error("The selected file no longer matches the worker's output.");
  let file = await realpath(root);
  for (const part of projectRelativePathSchema.parse(relativePath).split("/")) {
    if (!(await lstat(file)).isDirectory()) throw mismatch;
    file = join(file, part);
  }
  if (output && output.path !== file) throw mismatch;
  const before = await lstat(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size > 1024n * 1024n) throw mismatch;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev ||
        opened.ctimeNs !== before.ctimeNs || await realpath(file) !== file) throw mismatch;
    signal.throwIfAborted();
    const bytes = Buffer.alloc(Number(before.size));
    if ((await handle.read(bytes)).bytesRead !== bytes.length) throw mismatch;
    if (textOnly && (bytes.includes(0) || !isUtf8(bytes))) throw mismatch;
    const digest = sha256(bytes);
    if (output && digest.toString("hex") !== output.sha256) throw mismatch;
    const after = await lstat(file, { bigint: true });
    if (after.ino !== opened.ino || after.dev !== opened.dev || after.ctimeNs !== opened.ctimeNs) throw mismatch;
    return digest;
  } finally {
    await handle.close();
  }
}

/** --raw -z --patch prefixes the same patch we hash with exact, unquoted names and modes.
 * Check the whole list, including committed changes that a clean porcelain status cannot see. */
function selectedBytes(bytes: Buffer, preview: SelectedPatch, unreadable: NoteUnreadable): Buffer {
  const end = bytes.indexOf("\0\0");
  const invalid = new Error("Expected a single text modification.");
  if (end < 0) throw invalid;
  if (bytes.length - end - 2 > 32 * 1024) {
    unreadable({ why: "too-large" });
    throw invalid;
  }
  const change = /^:(100644|100755) \1 [0-9a-f]+ [0-9a-f]+ M\0([^\0]+)$/u.exec(decode(bytes.subarray(0, end)));
  if (!change || change[2] !== preview.selectedFile) throw invalid;
  const patch = bytes.subarray(end + 2);
  if (!isUtf8(patch) || patch.includes(0) || patch.includes("\nGIT binary patch\n")) {
    unreadable({ why: "not-text" });
    throw invalid;
  }
  const text = decode(patch);
  const [header, index, before, after, hunk] = text.split("\n", 5);
  if (!text.endsWith("\n") || !header?.startsWith("diff --git ") ||
    !/^index [0-9a-f]+\.\.[0-9a-f]+ 100(?:644|755)$/.test(index ?? "") ||
    !before?.startsWith("--- ") || !after?.startsWith("+++ ") || !hunk?.startsWith("@@ -")) throw invalid;
  preview.patch = text;
  return patch;
}

/** In a kept checkout include what is staged separately, even when an unstaged edit undoes it. */
async function diffDigest(
  tree: DiffTree, base: string, head: string, present: boolean, signal: AbortSignal, request?: PatchRequest,
  unreadable: NoteUnreadable = () => undefined,
): Promise<string> {
  const review = request && "assets" in request ? request : undefined;
  const preview = request && "selectedFile" in request ? request : undefined;
  const whole = request && "maxBytes" in request ? request : undefined;
  if ((preview || whole) && !present) throw new Error("Expected the task checkout.");
  if (tree.expectedEdit !== undefined && (!present || head !== base)) throw new Error("Expected an uncommitted draft");
  const cwd = present ? tree.path : tree.repoPath;
  if (present) await checkManagedCheckout(tree.repoPath, tree.path, signal);
  if (review && present) for (const file of review.readmes) await checkReadmeFile(cwd, file);
  const output = await git(cwd, ["diff", ...diff, "--ignore-submodules=none",
    ...(preview ? ["--raw", "-z", "--patch"] : []), base, ...(present ? [] : [head]), "--"], signal);
  const clean = preview?.allowClean && !output.length;
  const tracked = preview && !clean ? selectedBytes(output, preview, unreadable) : output;
  const staged = present
    ? await git(cwd, ["diff", ...diff, "--ignore-submodules=none", "--cached", head, "--"], signal)
    : Buffer.alloc(0);
  // Each part is a fixed-width digest. A clean tree and the corresponding preserved branch agree.
  const hash = createHash("sha256").update(sha256(tracked)).update(sha256(staged));
  const parts = [tracked];
  // The patch above is what the working files hold. A staged change they no longer hold would be hashed and not shown.
  if (whole && staged.length && (await git(cwd, ["diff", ...diff, "--ignore-submodules=none", "--"], signal)).length) {
    unreadable({ why: "staged" });
    throw new Error("Staged and working changes differ");
  }
  if (present) {
    // The review can describe only an unstaged draft against the admitted commit. Keep the very
    // bytes being hashed, never another diff read after deciding that the evidence is current.
    if (review) {
      review.assets = [];
      if (head === base && !staged.length) review.tracked = tracked;
    }
    const selected = tree.expectedEdit?.relativePath ?? tree.selectedFile;
    const status = decode(await git(cwd, ["status", "--porcelain=v2", "-z", "--no-renames",
      "--untracked-files=all", "--ignore-submodules=none", ...(selected === undefined ? [] : ["--ignored=matching"])], signal));
    if (tree.expectedEdit || preview) {
      // The edit is either wholly committed or one unstaged change at the admitted base.
      const modified = /^1 \.M N\.\.\. (100644|100755) \1 \1 [0-9a-f]+ [0-9a-f]+ ([^\0]+)\0$/u.exec(status);
      const matches = clean || head !== base ? status === "" : modified?.[2] === selected;
      if ((!clean && !tracked.length) || staged.length || !matches) throw new Error("Unexpected draft changes");
    }
    // Git may normalize line endings. Include the physical bytes for drafts that verified a worker write.
    if (selected !== undefined) {
      const physical = await fileDigest(cwd, selected, signal, tree.expectedEdit?.output, !!preview);
      hash.update(sha256(Buffer.from(selected))).update(physical);
      // A clean index can hide working bytes. Require the comparator to match the original Git blob.
      if (preview && clean) preview.cleanSha256 = physical.toString("hex");
    }
    for (const entry of status.split("\0")) {
      if (entry.startsWith("u ") || /^1 .. S.(?:M.|.U) /.test(entry)) throw new Error("Incomplete repository diff");
      // A verified single-file checkout had no ignored additions. Invalidate it without reading their contents.
      if (entry.startsWith("! ")) hash.update(sha256(Buffer.from(entry)));
      if (!entry.startsWith("? ")) continue;
      if (entry.endsWith("/")) {
        unreadable({ why: "repository", path: entry.slice(2, -1) });
        throw new Error("Nested repository");
      }
      const path = entry.slice(2);
      if (review) await checkReadmeFile(cwd, path);
      // The Git patch records the name, mode and bytes (the target text for a symlink), without staging the file.
      const patch = await git(cwd, ["diff", "--no-index", ...diff, "--", "/dev/null", path], signal);
      hash.update(sha256(patch));
      if (whole) parts.push(patch);
      if (review && review.assets.length <= 8) {
        review.assets.push({ path, header: patch.subarray(0, 1024).toString("utf8") });
      }
    }
  }
  if (whole) whole.whole = wholeText(parts, whole.maxBytes, unreadable);
  return `sha256:${hash.digest("hex")}`;
}

/** Only text a person can read, in full. A cut or binary patch would leave out what it does not show. */
function wholeText(parts: readonly Buffer[], maxBytes: number, unreadable: NoteUnreadable): string {
  const bytes = Buffer.concat([...parts]);
  const invalid = new Error("Expected a readable patch.");
  if (bytes.length === 0) throw invalid;
  if (!isUtf8(bytes) || bytes.includes(0) || bytes.includes("\nGIT binary patch\n")) {
    unreadable({ why: "not-text" });
    throw invalid;
  }
  if (bytes.length > maxBytes) {
    unreadable({ why: "too-large" });
    throw invalid;
  }
  return decode(bytes);
}

/** Only a task's registered checkout, or its preserved branch after normal cleanup, can supply the diff. */
async function taskHead(tree: DiffTree, present: boolean, signal: AbortSignal): Promise<string> {
  const branch = `refs/heads/${managedBranchFor(tree.taskId)}`;
  const records = decode(await git(tree.repoPath, ["worktree", "list", "--porcelain", "-z"], signal)).split("\0\0");
  const checkout = records.map((record) => record.split("\0")).find((fields) => fields.includes(`branch ${branch}`));
  if (!present && checkout === undefined && !existsSync(tree.path)) {
    return decode(await git(tree.repoPath, ["rev-parse", "--verify", branch], signal)).trim();
  }
  const path = checkout?.[0]?.slice("worktree ".length);
  if (!present || !path || realpathSync.native(path) !== realpathSync.native(tree.path)) throw new Error("Checkout changed");
  const head = checkout?.find((line) => line.startsWith("HEAD "))?.slice(5);
  if (!head) throw new Error("No task commit");
  return head;
}

function referencePrefix(repositoryId: string): string {
  return `git-diff:v1:${repositoryId}:`;
}

/** A verified observation of repository state only. This says nothing about review, approval, or task success. */
export async function captureManagedDiff(
  tree: DiffTree, now: () => Instant, signal = AbortSignal.timeout(15_000), unreadable?: NoteUnreadable,
): Promise<Evidence> {
  return observeDiff(tree, now, signal, undefined, unreadable);
}

async function observeDiff(
  tree: DiffTree, now: () => Instant, signal: AbortSignal, request?: PatchRequest, unreadable?: NoteUnreadable,
): Promise<Evidence> {
  try {
    if (!tree.baseSha || tree.repositoryId !== managedRepositoryId(tree.taskId, tree.repoPath)) throw new Error("Unknown repository");
    const present = existsSync(tree.path);
    const head = await taskHead(tree, present, signal);
    const digest = await diffDigest(tree, tree.baseSha, head, present, signal, request, unreadable);
    // HEAD alone does not detect an index or file edit between two reads. Refuse a mixed observation.
    if (present && digest !== await diffDigest(tree, tree.baseSha, head, present, signal, request, unreadable)) throw new Error("Task edits changed");
    if (head !== await taskHead(tree, present, signal) || tree.repositoryId !== managedRepositoryId(tree.taskId, tree.repoPath)) {
      throw new Error("Task checkout changed");
    }
    signal.throwIfAborted();
    return {
      kind: "file-diff", observedAt: now(), verdict: "verified", digest,
      ref: `${referencePrefix(tree.repositoryId)}${tree.baseSha}:${head}`,
      summary: "The host captured the task's Git diff. Review and approval are separate.",
    };
  } catch {
    // Git errors may quote paths or patch contents. Never copy them to evidence.
    return { kind: "file-diff", observedAt: now(), verdict: "not-verified", summary: "The full Git diff could not be captured." };
  }
}

const NOTHING = `sha256:${createHash("sha256").update(sha256(Buffer.alloc(0))).update(sha256(Buffer.alloc(0))).digest("hex")}`;

/** Whether a verified observation saw no change from the base at all, committed or not. */
export function isEmptyDiff(observation: Evidence): boolean {
  return observation.kind === "file-diff" && observation.verdict === "verified" && observation.digest === NOTHING;
}

export type ManagedDiffStatus =
  | { status: "unavailable"; unreadable?: UnreadableDiff }
  | { status: "current" | "stale"; recorded: Evidence; live: Evidence };

type DiffInput = {
  taskId: string; runId: string; taskRevision: number; repoPath: string; worktreesDir: string; selectedFile?: string;
  /** The task whose checkout the run worked in, when it went on in an earlier task's. */
  checkoutTaskId?: string;
};

/** Check an existing run without checking out a branch, starting a worker or recording a new review. */
export async function checkManagedDiff(runRecord: RunRecord, input: DiffInput, now: () => Instant): Promise<ManagedDiffStatus> {
  return checkRun(runRecord, input, now);
}

/** The caller names a live comparison, which may be newer than the worker's original edit. */
export async function checkSelectedFileDiff(
  runRecord: RunRecord, input: DiffInput & { selectedFile: string; headSha: string; digest: string; allowClean?: boolean }, now: () => Instant,
  signal?: AbortSignal,
): Promise<{ status: "available"; patch: string; recorded: Evidence; live: Evidence } |
  { status: "clean"; sha256: string; recorded: Evidence; live: Evidence } | { status: "changed" } |
  { status: "unavailable"; unreadable?: UnreadableDiff }> {
  const preview: SelectedPatch = { selectedFile: input.selectedFile, allowClean: input.allowClean === true };
  try {
    signal?.throwIfAborted();
    const checked = await checkRun(runRecord, input, now, preview, signal);
    if (checked.status === "unavailable") return checked;
    if (signal?.aborted) return { status: "unavailable" };
    const { live, recorded } = checked;
    if (live.ref?.split(":").at(-1) !== input.headSha || live.digest !== input.digest) return { status: "changed" };
    if (preview.cleanSha256) return { status: "clean", sha256: preview.cleanSha256, recorded, live };
    if (!preview.patch) return { status: "unavailable" };
    return { status: "available", patch: preview.patch, recorded, live };
  } catch {
    return { status: "unavailable" };
  }
}

/**
 * The whole patch of one exact revision of a run's checkout, or that it has changed since.
 *
 * The bytes returned are the ones hashed into the digest the caller named, so what is read is what was asked about.
 */
export async function checkWholeDiff(
  runRecord: RunRecord, input: DiffInput & { headSha: string; digest: string; maxBytes: number }, now: () => Instant,
  signal?: AbortSignal,
): Promise<{ status: "available"; patch: string; recorded: Evidence; live: Evidence } | { status: "changed" } |
  { status: "unavailable"; unreadable?: UnreadableDiff }> {
  const request: WholePatch = { maxBytes: input.maxBytes };
  try {
    signal?.throwIfAborted();
    const checked = await checkRun(runRecord, input, now, request, signal);
    if (checked.status === "unavailable" || signal?.aborted) {
      // A revision that cannot be shown is still told apart from one that has moved on.
      const plain = signal?.aborted ? checked : await checkRun(runRecord, input, now, undefined, signal);
      if (plain.status !== "unavailable" && !names(plain.live, input)) return { status: "changed" };
      const unreadable = checked.status === "unavailable" ? checked.unreadable : undefined;
      return { status: "unavailable", ...(unreadable === undefined ? {} : { unreadable }) };
    }
    if (!names(checked.live, input)) return { status: "changed" };
    if (request.whole === undefined) return { status: "unavailable" };
    return { status: "available", patch: request.whole, recorded: checked.recorded, live: checked.live };
  } catch {
    return { status: "unavailable" };
  }
}

function names(live: Evidence, wanted: { headSha: string; digest: string }): boolean {
  return live.ref?.split(":").at(-1) === wanted.headSha && live.digest === wanted.digest;
}

/** A stale or incomplete observation must never disclose lines from a different revision. */
export async function checkReadmeDiff(
  runRecord: RunRecord, input: DiffInput, now: () => Instant, { readmes, kept }: Pick<ReadmePatch, "readmes" | "kept"> = { readmes: ["README.md"], kept: [] },
) {
  const review: ReadmePatch = { assets: [], readmes, kept };
  const checked = await checkRun(runRecord, input, now, review);
  if (checked.status === "unavailable") return checked;
  const { recorded, live } = checked;
  if (checked.status === "stale") return { status: "stale" as const, recorded, live };
  const files = readmeFiles(review);
  return files ? { status: "current" as const, recorded, live, files } : { status: "unavailable" as const };
}

async function checkRun(
  runRecord: RunRecord, input: DiffInput, now: () => Instant, request?: PatchRequest, signal?: AbortSignal,
): Promise<ManagedDiffStatus> {
  const { taskId, runId, taskRevision, repoPath, worktreesDir } = input;
  const owner = input.checkoutTaskId ?? taskId;
  if (runRecord.taskId !== taskId || runRecord.runId !== runId || runRecord.taskRevision !== taskRevision) {
    return { status: "unavailable" };
  }
  let repositoryId: string;
  try {
    repositoryId = managedRepositoryId(owner, repoPath);
  } catch {
    return { status: "unavailable" };
  }
  const prefix = referencePrefix(repositoryId);
  const observations = runRecord.evidence.filter((entry) => entry.kind === "file-diff" && entry.verdict === "verified");
  const recorded = observations.find((entry) => entry.ref?.startsWith(prefix) && entry.digest);
  if (!recorded?.digest) return { status: "unavailable" };
  const baseSha = await managedBaseSha(worktreesDir, owner, repoPath);
  // A verified worker edit was an unstaged change at the admitted base. Never adopt a replacement base.
  if (request && "selectedFile" in request && (observations.length !== 1 || !baseSha ||
    recorded.ref !== `${prefix}${baseSha}:${baseSha}` || !/^sha256:[0-9a-f]{64}$/.test(recorded.digest))) {
    return { status: "unavailable" };
  }
  const timeout = AbortSignal.timeout(15_000);
  let unreadable: UnreadableDiff | undefined;
  const live = await observeDiff({
    taskId: owner, repositoryId, repoPath: resolve(repoPath), path: managedWorktreePath(worktreesDir, owner, repoPath),
    baseSha,
    ...(input.selectedFile === undefined ? {} : { selectedFile: input.selectedFile }),
  }, now, signal ? AbortSignal.any([timeout, signal]) : timeout, request, (reason) => { unreadable = reason; });
  if (live.verdict !== "verified") return { status: "unavailable", ...(unreadable === undefined ? {} : { unreadable }) };
  const current = recorded.ref === live.ref && recorded.digest === live.digest;
  return { status: current ? "current" : "stale", recorded, live };
}
