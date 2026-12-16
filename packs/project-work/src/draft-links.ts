import { lstatSync, readlinkSync } from "node:fs";
import { join } from "node:path";

function portable(part: string) {
  return /^[a-z0-9_.-]+$/i.test(part) && !part.endsWith(".") &&
    !/^(?:\.git$|(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))/i.test(part);
}

// Resolve only leading parent steps. Normalizing a/../b could step through a link at a.
function destination(name: string, target: string) {
  const parent = name.split("/");
  if (!parent.every(portable)) throw new Error("Unsupported tracked link path.");
  parent.pop();
  const parts = target.split("/");
  while (parts[0] === "." || parts[0] === "..") {
    if (parts.shift() === ".." && !parent.pop()) throw new Error("Link leaves the checkout.");
  }
  if (!parts.length || !parts.every(portable)) throw new Error("Unsupported tracked link target.");
  return [...parent, ...parts].join("/");
}

function entryAt(root: string, name: string) {
  const parts = name.split("/");
  let path = root;
  for (const part of parts) {
    if (!lstatSync(path).isDirectory()) throw new Error("A link parent changed.");
    path = join(path, part);
  }
  return lstatSync(path);
}

/** Inspect the pinned Git objects, never a link or target from the person's working tree. */
export async function draftLinks(head: string, git: (args: string[]) => Promise<Buffer>) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const tree = await git(["ls-tree", "--full-tree", "-rzt", head]);
  // Git paths are bytes. Do not require UTF-8 filenames just to rule out links.
  const marker = "120000 ";
  if (tree.indexOf(marker) !== 0 && !tree.includes("\0" + marker)) return undefined;
  const entries = decoder.decode(tree).split("\0");
  const links = [];
  const modes = new Map<string, string>();
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    const name = entry.slice(tab + 1);
    if (seen.has(name.toLowerCase())) throw new Error("Ambiguous tracked paths.");
    seen.add(name.toLowerCase());
    modes.set(name, entry.slice(0, 6));
    if (entry.startsWith(marker)) links.push({ name, oid: entry.slice("120000 blob ".length, tab) });
  }
  // Bound the number of object reads, including when the task is running on a slow filesystem.
  if (links.length > 64) throw new Error("Too many tracked links.");
  const checked: { name: string; target: string; path: string; directory: boolean }[] = [];
  for (const { name, oid } of links) {
    const target = decoder.decode(await git(["cat-file", "blob", oid]));
    if (target.length > 4095) throw new Error("Tracked link target is too long.");
    const path = destination(name, target);
    const mode = modes.get(path);
    // A tree can contain only one entry at each path, so all parents of an exact match are trees.
    // Excluding directories containing links also rejects directory cycles and indirect chains.
    const directory = mode === "040000" && !links.some((other) => other.name.startsWith(path + "/"));
    if (mode !== "100644" && mode !== "100755" && !directory) {
      throw new Error("Choose a direct link to a tracked file or directory.");
    }
    checked.push({ name, target, path, directory });
  }
  if (process.platform === "win32") {
    // Git for Windows can create a broken link of the wrong kind with a clean status and correct target text.
    const attributes = decoder.decode(await git([
      "check-attr", "--source=" + head, "-z", "symlink", "--", ...checked.map(({ name }) => name),
    ])).split("\0");
    for (const [index, { name, directory }] of checked.entries()) {
      const [path, key, kind] = attributes.slice(index * 3, index * 3 + 3);
      if (path !== name || key !== "symlink" || (kind !== "unspecified" && kind !== (directory ? "dir" : "file"))) {
        throw new Error("The tracked link attribute does not match its target.");
      }
    }
  }
  return (root: string, enabled: boolean) => {
    for (const { name, target, path, directory } of checked) {
      const link = entryAt(root, name);
      const end = entryAt(root, path);
      if (directory ? !end.isDirectory() : !end.isFile()) throw new Error("A tracked link target changed.");
      if (enabled ? !link.isSymbolicLink() : !link.isFile()) throw new Error("Git changed a tracked link type.");
      if (enabled && readlinkSync(join(root, name)).replaceAll("\\", "/") !== target) {
        throw new Error("Git could not preserve a tracked link.");
      }
    }
  };
}
