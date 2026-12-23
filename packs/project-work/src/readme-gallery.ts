import { createHash } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { nowInstant, type Digest } from "@clarkcant/contracts";

import { composeGalleryMarkdown } from "./gallery-markdown.ts";
import { managedGitBytes, managedRepositoryId, type ManagedWorktree } from "./managed-worktree.ts";
import { captureManagedDiff } from "./worktree-diff.ts";

/** The host supplies reviewed, already decoded local images. An image digest alone grants no write authority. */
export interface GalleryImage {
  path: string;
  alt: string;
  digest: Digest;
  bytes: Uint8Array;
}

export interface GalleryEffect {
  operation: "apply" | "undo";
  taskId: string;
  repositoryId: string;
  revision: string;
  digest: Digest;
  paths: string[];
}

function digest(bytes: Uint8Array | string): Digest {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}` as Digest;
}

function copyImages(images: readonly GalleryImage[]) {
  if (!images.length || images.length > 8) throw new Error("Choose one to eight images.");
  const unique = new Set<string>();
  const paths = new Set<string>();
  let total = 0;
  return images.map(({ path, alt, digest: expected, bytes }) => {
    const segments = path.split("/");
    if (path.length > 220 || segments.some((part) =>
      !/^[a-z0-9_-][a-z0-9_.-]*[a-z0-9_-]$|^[a-z0-9_-]$/i.test(part) ||
      /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))) throw new Error("Choose a portable relative image path.");
    total += bytes.byteLength;
    if (total > 8 * 1024 * 1024 || bytes.byteLength < 12) throw new Error("Image sizes are outside the gallery limits.");
    const data = Buffer.from(bytes);
    const png = path.endsWith(".png") && data.toString("hex", 0, 8) === "89504e470d0a1a0a";
    const webp = path.endsWith(".webp") && data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP";
    if ((!png && !webp) || digest(data) !== expected || unique.has(expected) || paths.has(path.toLowerCase())) {
      throw new Error("Check image formats, revisions and duplicate assets.");
    }
    unique.add(expected);
    paths.add(path.toLowerCase());
    return { path, alt, digest: expected, bytes: data };
  });
}

// Only existing directories. Never follow an asset path out of the admitted linked checkout.
async function imageAt(root: string, path: string, expected: number) {
  let parent = root;
  const parts = path.split("/");
  for (const segment of parts.slice(0, -1)) {
    parent = join(parent, segment);
    if (!(await lstat(parent)).isDirectory()) throw new Error("The image directory changed.");
  }
  const target = join(root, path);
  const info = await lstat(target).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return undefined;
    throw cause;
  });
  if (!info) return undefined;
  if (!info.isFile() || info.nlink !== 1 || info.size !== expected) throw new Error("The image path is occupied.");
  return digest(await readFile(target));
}

const maxReadmeBytes = 1024 * 1024;

async function readmeAt(root: string) {
  const name = join(root, "README.md");
  const info = await lstat(name);
  if (!info.isFile() || info.nlink !== 1 || info.size > maxReadmeBytes) throw new Error("Choose a regular UTF-8 README.");
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(name));
  if (text.includes("\0")) throw new Error("The README is not plain text.");
  return text;
}

async function revision(tree: ManagedWorktree, signal: AbortSignal) {
  const result = await captureManagedDiff(tree, nowInstant, signal);
  if (result.verdict !== "verified" || !result.digest || !result.ref) throw new Error("Check the task's checkout.");
  const head = await managedGitBytes(tree.repoPath, ["rev-parse", "--verify", "HEAD"], signal);
  if (head.toString().trim() !== tree.baseSha) throw new Error("The original repository has moved.");
  return { ref: result.ref, key: `${result.ref}:${result.digest}`, observation: result };
}

// Ignore rules can change outside the checkout while a decision is pending. A deleted tracked image is
// still owned by the repository, even if the path is currently vacant.
async function checkAssetPaths(cwd: string, names: string[], applied: boolean, signal: AbortSignal) {
  const tracked = await managedGitBytes(cwd, ["ls-files", "-z", "--", ...names], signal);
  if (tracked.length) throw new Error("Choose new image paths.");
  if (applied) {
    const visible = await managedGitBytes(cwd, ["ls-files", "-z", "--others", "--exclude-standard", "--", ...names], signal);
    const included = new Set(visible.toString().split("\0"));
    if (names.some((name) => !included.has(name))) throw new Error("An image is missing from the diff.");
    return;
  }
  try {
    await managedGitBytes(cwd, ["check-ignore", "--", ...names], signal);
    throw new Error("Choose image paths that Git will include in the diff.");
  } catch (cause) {
    if (!(cause instanceof Error && "code" in cause && cause.code === 1)) throw cause;
  }
}

// Let Git generate the binary patch. The caller has already authorized local storage for this operation.
// Both sides are private copies with no repository, indexes, hooks, model-provided patches or staged changes.
async function galleryPatch(root: string, before: string, after: string, images: GalleryImage[], signal: AbortSignal) {
  for (const [side, contents] of [["before", before], ["after", after]] as const) {
    await mkdir(join(root, side));
    await writeFile(join(root, side, "README.md"), contents, { flag: "wx", mode: 0o600 });
  }
  for (const image of images) {
    const target = join(root, "after", image.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, image.bytes, { flag: "wx", mode: 0o600 });
  }
  try {
    await managedGitBytes(root, [
      "-c", "core.autocrlf=false", "diff", "--no-index", "--no-prefix", "--no-renames", "--no-color",
      "--no-ext-diff", "--no-textconv", "--binary", "--unified=1048576", "--", "before", "after",
    ], signal);
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === 1 &&
      "stdout" in cause && Buffer.isBuffer(cause.stdout) && cause.stdout.length > 0) {
      const patch = join(root, "gallery.patch");
      await writeFile(patch, cause.stdout, { flag: "wx", mode: 0o600 });
      return patch;
    }
  }
  throw new Error("Could not prepare the gallery patch.");
}

/**
 * Local host operation for an admitted, idle task checkout. The draft never accepts a target path from the model.
 * The caller owns policy, the task lease and the effect ledger. Recheck them on each change, including Undo.
 */
export function prepareReadmeGallery(
  managed: ManagedWorktree,
  heading: string,
  selection: readonly GalleryImage[],
  signal = AbortSignal.timeout(30_000),
) {
  return openGallery(managed, heading, selection, signal);
}

/**
 * Rebuild an interrupted draft from the host's private original README and reviewed images.
 * The expected digest must come from the host's pending effect, never from the checkout or model.
 * It grants no permission. Call reconcile() to inspect the result before requesting another change.
 */
export function resumeReadmeGallery(
  managed: ManagedWorktree,
  heading: string,
  selection: readonly GalleryImage[],
  before: string,
  recoveryDigest: Digest,
  signal = AbortSignal.timeout(30_000),
) {
  return openGallery(managed, heading, selection, signal, { before, recoveryDigest });
}

async function openGallery(
  managed: ManagedWorktree,
  heading: string,
  selection: readonly GalleryImage[],
  signal: AbortSignal,
  recovery?: { before: string; recoveryDigest: Digest },
) {
  const tree = { ...managed };
  const images = copyImages(selection);
  const base = await revision(tree, signal);
  const checkout = managedRepositoryId(tree.taskId, tree.path);
  const before = recovery ? recovery.before : await readmeAt(tree.path);
  if (typeof before !== "string" || Buffer.byteLength(before) > maxReadmeBytes) throw new Error("Invalid original README.");
  const after = composeGalleryMarkdown(before, heading, images);
  if (Buffer.byteLength(after) > maxReadmeBytes) throw new Error("The gallery would exceed the 1 MiB README limit.");
  // UTF-8 encoding replaces unpaired surrogates, making the saved file differ from the approved draft.
  if (/\p{Cs}/u.test(after)) throw new Error("Use valid UTF-8 text for the gallery.");
  if (before === after) throw new Error("These image references are already present. Review the existing gallery.");
  const paths = ["README.md", ...images.map((image) => image.path)];
  const indexEntry = (stop: AbortSignal) => managedGitBytes(tree.path, ["ls-files", "--stage", "-z", "--", "README.md"], stop);
  const originalIndex = await indexEntry(signal);
  // The effect revision includes unrelated edits. Bind only the immutable inputs here so a new
  // process can recognize either side of the exact patch despite changes elsewhere in the tree.
  const recoveryDigest = digest(JSON.stringify([
    "readme-gallery:v1", tree.taskId, checkout, base.ref, digest(originalIndex), before, heading, digest(after),
    images.map(({ path, alt, digest }) => [path, alt, digest]),
  ]));
  if (recovery && recovery.recoveryDigest !== recoveryDigest) throw new Error("The gallery no longer matches the saved draft.");
  const checkFiles = async (applied: boolean, stop: AbortSignal) => {
    if (managedRepositoryId(tree.taskId, tree.path) !== checkout) throw new Error("The task checkout has changed.");
    if (await readmeAt(tree.path) !== (applied ? after : before)) throw new Error("The README has changed.");
    if (!(await indexEntry(stop)).equals(originalIndex)) throw new Error("The staged README has changed.");
    await checkAssetPaths(tree.path, paths.slice(1), applied, stop);
    for (const image of images) {
      const actual = await imageAt(tree.path, image.path, image.bytes.byteLength);
      if (actual !== (applied ? image.digest : undefined)) throw new Error("An image changed.");
    }
  };
  if (!recovery) await checkFiles(false, signal);

  let current = base;
  let applied = false;
  let busy = false;
  let uncertain = recovery !== undefined;
  let cleanup: string | undefined;

  // A stopped Git process may have finished the edit. Reconcile by reading both sides, never by replaying it.
  const reconcile = async (stop = AbortSignal.timeout(30_000)) => {
    if (busy) return "busy" as const;
    busy = true;
    try {
      const live = await revision(tree, stop);
      if (live.ref !== base.ref) return "stale" as const;
      if (!uncertain && live.key !== current.key) return "stale" as const;
      // Other files may have changed while the result was unknown. Identify our effect from the exact
      // owned bytes and index entries, then bind the next authorization to the entire observed revision.
      const present = (await readmeAt(tree.path)) === after;
      if (!uncertain && present !== applied) return "stale" as const;
      await checkFiles(present, stop);
      current = live;
      applied = present;
      uncertain = false;
      return present ? "applied" as const : "original" as const;
    } catch {
      return "unknown" as const;
    } finally {
      busy = false;
    }
  };

  async function cleanUp() {
    if (!cleanup) return true;
    try {
      await rm(cleanup, { recursive: true, force: true, maxRetries: 3 });
      cleanup = undefined;
      return true;
    } catch {
      return false;
    }
  }

  async function change(
    operation: GalleryEffect["operation"],
    authorize: (effect: GalleryEffect, signal: AbortSignal) => Promise<boolean>,
    stop = AbortSignal.timeout(30_000),
    beforeWrite?: (effect: GalleryEffect) => boolean,
  ): Promise<"applied" | "undone" | "unchanged" | "denied" | "busy" | "stale" | "stopped" | "unknown" | "cleanup-pending"> {
    if (busy) return "busy";
    if (uncertain) return "unknown";
    busy = true;
    const waiting = new AbortController();
    try {
      if (!(await cleanUp())) return "cleanup-pending";
      const request: GalleryEffect = {
        operation, taskId: tree.taskId, repositoryId: tree.repositoryId, revision: current.key,
        paths: [...paths],
        digest: digest(JSON.stringify([operation, { ref: current.ref, key: current.key }, digest(before), digest(after), images.map((i) => [i.path, i.digest])])),
      };
      stop.throwIfAborted();
      const allowed = await Promise.race([
        once(stop, "abort", { signal: waiting.signal }).then(() => false),
        authorize(request, stop),
      ]);
      stop.throwIfAborted();
      if (allowed !== true) return "denied";
      if ((await revision(tree, stop)).key !== current.key) return "stale";
      await checkFiles(applied, stop);
      if ((operation === "apply") === applied) return "unchanged";
      cleanup = await mkdtemp(join(tmpdir(), "clark-gallery-"));
      const patch = await galleryPatch(cleanup, before, after, images, stop);
      const args = ["-c", "core.autocrlf=false", "apply", "--whitespace=nowarn", "-p1", ...(applied ? ["--reverse"] : [])];
      await managedGitBytes(tree.path, [...args, "--check", "--", patch], stop);
      if ((await revision(tree, stop)).key !== current.key) return "stale";
      await checkFiles(applied, stop);
      stop.throwIfAborted();
      // Keep the lease check and submission record adjacent to the actual Git invocation.
      if (beforeWrite && !beforeWrite(request)) return "denied";
      // A lost acknowledgement after this point is not a reason to repeat an effect.
      uncertain = true;
      await managedGitBytes(tree.path, [...args, "--", patch], stop);
      await checkFiles(!applied, stop);
      const next = await revision(tree, stop);
      if (next.ref !== base.ref || next.key === current.key) return "unknown";
      current = next;
      applied = !applied;
      uncertain = false;
      return applied ? "applied" : "undone";
    } catch {
      return uncertain ? "unknown" : stop.aborted ? "stopped" : "stale";
    } finally {
      waiting.abort();
      await cleanUp();
      busy = false;
    }
  }
  return {
    before, after, recoveryDigest, paths: [...paths], change, reconcile,
    get observation() { return { ...current.observation }; },
    get cleanupPending() { return cleanup !== undefined; },
  };
}
