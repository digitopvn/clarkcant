import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { declaredReachIsEmpty, declaredReachOf, directoryEntrySchema, type DirectoryEntry, type PackageManifest } from "@clarkcant/contracts";

import { directoryEntryOf } from "./directory-entry-of.ts";
import type { DirectoryIndexState, DirectoryOrigin, DirectorySourceStatus } from "./directory-index.ts";
import { digestOfDirectory, localPackageSkip } from "./package-fetch.ts";
import { readPackage } from "./widget-package.ts";

/**
 * The packages that ship with the app, listed as one more directory source.
 *
 * A node installs them itself, through the same install path as any other listing: this module only says what the
 * app's own folder holds. It grants nothing. The list is reviewed like code, and a package on it that asks for anything
 * beyond its own sandbox is not listed at all, so shipping a package can never widen what runs on a node unasked.
 */

export interface BundledPackage {
  /** The manifest id the folder must declare. */
  packageId: string;
  /** The package's folder, relative to the app's own folder. */
  path: string;
}

/**
 * The reviewed list. An entry here installs itself on every node that has never had it, and follows the app's version
 * after that. Removing one would leave nodes that installed it with a package nothing lists any more.
 */
export const BUNDLED_PACKAGES: readonly BundledPackage[] = [
  { packageId: "com.clarkcant.reference.text-editor", path: "examples/reference-apps/text-editor" },
  { packageId: "com.clarkcant.reference.spreadsheet", path: "examples/reference-apps/spreadsheet" },
  { packageId: "com.clarkcant.reference.studio", path: "examples/reference-apps/studio" },
];

export const BUNDLED_DIRECTORY_SOURCE: DirectoryOrigin = { id: "bundled", kind: "bundled", label: "ClarkCant (built-in)" };

/** The same bounds a path on this machine is digested and copied within when it is installed. */
const DIGEST_LIMITS = { maxFiles: 5_000, maxBytes: 64 * 1024 * 1024 };

/** Why a manifest may not ship with the app, or undefined when it asks for nothing beyond its own frame. */
export function beyondItsSandbox(manifest: PackageManifest): string | undefined {
  if (manifest.requestedCapabilities.length > 0) return "it requests capabilities";
  if (!declaredReachIsEmpty(declaredReachOf(manifest))) return "it reaches origins, secrets or accounts";
  const { networkOrigins, filesystem, microphone, camera, lifecycleScripts } = manifest.permissions;
  if (networkOrigins.length > 0 || filesystem.length > 0 || microphone || camera || lifecycleScripts.length > 0) {
    return "it asks for permissions";
  }
  const outside = manifest.facets.find((facet) => facet.isolation !== "isolated-ui" && facet.isolation !== "declarative");
  if (outside !== undefined) return `its facet ${outside.id} runs as ${outside.isolation}`;
  if (manifest.dependencies.length > 0) return "it depends on other packages";
  return undefined;
}

/** The bytes of the files an install copies from `root`: what `skip` leaves out is left out with everything under it. */
function sizeOfDirectory(root: string, skip: (rel: string) => boolean, under = ""): number {
  return readdirSync(join(root, under), { withFileTypes: true }).reduce((total, entry) => {
    const rel = under === "" ? entry.name : `${under}/${entry.name}`;
    if (skip(rel)) return total;
    if (entry.isDirectory()) return total + sizeOfDirectory(root, skip, rel);
    return total + (entry.isFile() ? statSync(join(root, rel)).size : 0);
  }, 0);
}

function listingOf(root: string, bundled: BundledPackage): { ok: true; entry: DirectoryEntry } | { ok: false; reason: string } {
  const path = resolve(root, bundled.path);
  const pkg = readPackage(path);
  const refused = (reason: string) => ({ ok: false as const, reason: `${bundled.packageId}: ${reason}` });
  if (pkg.problems.length > 0) return refused(pkg.problems[0] ?? "it could not be read");
  const { manifest } = pkg;
  if (manifest.id !== bundled.packageId) return refused(`the folder declares ${manifest.id}`);
  if (pkg.skippedFacets.length > 0) return refused("it declares a facet this node does not know");
  const beyond = beyondItsSandbox(manifest);
  if (beyond !== undefined) return refused(beyond);
  if (manifest.publisher === undefined) return refused("it names no publisher");
  // The same files the install copies, so the digest listed is the digest of the copy.
  const skip = localPackageSkip(path);
  const digest = digestOfDirectory(path, { skip, limits: DIGEST_LIMITS });
  if (!digest.ok) return refused(digest.message);
  const entry = directoryEntryOf(manifest, {
    source: { kind: "local", path },
    publisher: manifest.publisher,
    sizeBytes: sizeOfDirectory(path, skip),
    digest: digest.digest,
  });
  const parsed = directoryEntrySchema.safeParse(entry);
  return parsed.success ? { ok: true, entry: parsed.data } : refused("its listing does not match the directory entry schema");
}

export interface BundledListings {
  entries: DirectoryEntry[];
  problems: string[];
}

/** Read what `packages` hold under `root` now. */
export function readBundledListings(root: string, packages: readonly BundledPackage[] = BUNDLED_PACKAGES): BundledListings {
  const entries: DirectoryEntry[] = [];
  const problems: string[] = [];
  for (const bundled of packages) {
    let listed: ReturnType<typeof listingOf>;
    try {
      listed = listingOf(root, bundled);
    } catch (cause) {
      listed = { ok: false, reason: `${bundled.packageId}: ${cause instanceof Error ? cause.message : String(cause)}` };
    }
    if (listed.ok) entries.push(listed.entry);
    else problems.push(listed.reason);
  }
  return { entries, problems };
}

/*
 * The app's files change when the app is updated, which starts a new process, so they are read once per process. A
 * directory is read on every frame file a widget loads, and hashing three packages each time would be that cost again.
 * A node that runs from a checkout sees an edit to a shipped package after a restart, as it does any other code.
 */
const listingsByRoot = new Map<string, BundledListings>();

/** The listings under `root`, read once per process. Problems are written to the node's log once. */
function bundledListings(root: string): BundledListings {
  const known = listingsByRoot.get(root);
  if (known !== undefined) return known;
  const read = readBundledListings(root);
  for (const problem of read.problems) process.stderr.write(`built-in packages: not listed — ${problem}\n`);
  listingsByRoot.set(root, read);
  return read;
}

/** What the app at `root` ships, as a directory source's state. */
export function readBundledDirectory(root: string): { status: DirectorySourceStatus; state: DirectoryIndexState } {
  const origin = BUNDLED_DIRECTORY_SOURCE;
  const { entries, problems } = bundledListings(root);
  if (entries.length === 0) {
    const reason = (problems.join("; ") || "the app ships no packages").slice(0, 500);
    return {
      status: { origin, state: "unreadable", entryCount: 0, reason },
      state: { kind: "unreadable", directory: origin.label, reason },
    };
  }
  return {
    status: { origin, state: "ready", entryCount: entries.length },
    state: { kind: "configured", directory: origin.label, entries },
  };
}
