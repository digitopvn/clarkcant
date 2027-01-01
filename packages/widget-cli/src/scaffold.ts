/**
 * What `clark widget init` and `clark theme init` share: the name a new package takes from its folder, and writing its
 * files without ever replacing one the author already has.
 */
import { existsSync, lstatSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** A file a scaffold writes, by its path inside the package, with `/` separators. */
export interface ScaffoldFile {
  path: string;
  contents: string | Buffer;
}

/** Long enough for any folder name a person types, short enough that the ids built on it stay within their limits. */
const MAX_DISPLAY_NAME = 80;
const MAX_SLUG = 64;

/**
 * The last segment of a new package id, from the folder it is created in.
 *
 * The folder is resolved first, so `.`, `my-widget/` and `..` name the folder they lead to. Lower-case letters, digits
 * and hyphens, starting with a letter: the shape a capability name's segments take, so a service facet added later can
 * name its capabilities under this id. Accents are removed rather than turned into hyphens.
 */
export function packageSlug(directory: string, fallback: string): string {
  const name = basename(resolve(directory))
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    // Not decomposed by any normal form, and common in Vietnamese names.
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (name === "") return fallback;
  return (/^[a-z]/.test(name) ? name : `${fallback}-${name}`).slice(0, MAX_SLUG).replace(/-+$/, "");
}

/** What a new package is called until its author renames it: the folder's own name, as words. */
export function packageDisplayName(directory: string, fallback: string): string {
  const words = basename(resolve(directory))
    .normalize("NFC")
    .replace(/[-_\s\p{Cc}]+/gu, " ")
    .trim();
  const [first, ...rest] = Array.from(words);
  return first === undefined ? fallback : [first.toLocaleUpperCase(), ...rest].slice(0, MAX_DISPLAY_NAME).join("").trim();
}

/** Whether something is at `path`, a dangling link included. */
function taken(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The first part of `path` under `root` that is there and is not a folder, or undefined. */
function blockedFolder(root: string, segments: readonly string[]): string | undefined {
  for (let index = 1; index <= segments.length; index += 1) {
    const relative = segments.slice(0, index).join("/");
    const full = join(root, ...segments.slice(0, index));
    if (!taken(full)) return undefined;
    if (!existsSync(full) || !statSync(full).isDirectory()) return relative;
  }
  return undefined;
}

/**
 * Write a new package into `root`, or nothing at all: every target is checked before the first write, so a folder that
 * already holds any of them is left exactly as it was.
 */
export function writeNewPackage(root: string, files: readonly ScaffoldFile[], folders: readonly string[] = []): void {
  if (taken(root) && (!existsSync(root) || !statSync(root).isDirectory())) {
    throw new Error(`${root} is a file, not a folder; name a new folder`);
  }
  const conflicts = new Set<string>();
  for (const folder of folders) {
    const blocked = blockedFolder(root, folder.split("/"));
    if (blocked !== undefined) conflicts.add(blocked);
  }
  for (const { path } of files) {
    const segments = path.split("/");
    const blocked = blockedFolder(root, segments.slice(0, -1));
    if (blocked !== undefined) conflicts.add(blocked);
    else if (taken(join(root, ...segments))) conflicts.add(path);
  }
  if (conflicts.size > 0) {
    const named = [...conflicts].sort();
    const shown = named.slice(0, 8).join(", ");
    const rest = named.length > 8 ? ` and ${String(named.length - 8)} more` : "";
    throw new Error(
      `nothing was written: ${resolve(root)} already has ${shown}${rest}, and init never replaces a file. ` +
        "Name a new or empty folder.",
    );
  }
  for (const folder of folders) mkdirSync(join(root, ...folder.split("/")), { recursive: true });
  for (const { path, contents } of files) {
    const target = join(root, ...path.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    // Exclusive: a file that appeared since the check above is refused rather than replaced.
    writeFileSync(target, contents, { flag: "wx" });
  }
}
