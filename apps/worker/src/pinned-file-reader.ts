import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, sep } from "node:path";

import { projectRelativePathSchema } from "@clarkcant/contracts";
import { writableFileSchema } from "./pinned-file.ts";

export type PinnedCheckout = { path: string; identity: BigIntStats };

function refused(): never {
  // The model and the run record both receive this message. Do not forward filesystem errors or resolved names.
  throw new Error("refused: use an existing, unlinked path in the selected checkout outside Git metadata");
}

/** Validate the whole request before touching the filesystem. Never normalize away a traversal or a link hop. */
function checkoutParts(root: PinnedCheckout, path: string) {
  const asked = path.replaceAll(sep, "/");
  const base = root.path.replaceAll(sep, "/");
  if (asked === "." || asked === "./" || asked === base || asked === base + "/") return [];
  const local = asked.startsWith(base + "/") ? asked.slice(base.length + 1) : asked.replace(/^\.\//, "");
  if (!projectRelativePathSchema.safeParse(local).success) refused();
  // Apply the same device and metadata exclusions to names without imposing the write limit on a whole read path.
  const parts = local.split("/");
  if (!parts.every((part) => writableFileSchema.safeParse(part).success)) refused();
  return parts;
}

function sameEntry(before: BigIntStats, after: BigIntStats) {
  return before.dev === after.dev && before.ino === after.ino && before.ctimeNs === after.ctimeNs;
}

async function inspect(root: PinnedCheckout, path: string, kind: "file" | "directory") {
  const parts = checkoutParts(root, path);
  let target = root.path;
  let info = await lstat(target, { bigint: true });
  if (!info.isDirectory() || info.dev !== root.identity.dev || info.ino !== root.identity.ino) refused();
  for (const part of parts) {
    // Require a real directory and exact spelling before descending, including on hosts with short-name aliases.
    if (!info.isDirectory() || !(await readdir(target)).includes(part)) refused();
    target = join(target, part);
    info = await lstat(target, { bigint: true });
  }
  if (kind === "directory" ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n) refused();
  if (await realpath(target) !== target) refused();
  return { target, info };
}

export async function pinnedFilePath(root: PinnedCheckout, path: string) {
  return (await inspect(root, path, "file").catch(refused)).target;
}

export async function readPinnedFile(root: PinnedCheckout, path: string, maxChars: number) {
  const { target, info } = await inspect(root, path, "file").catch(refused);
  // Match the writer's UTF-8 allowance and never let a growing file expand the allocation.
  if (info.size > BigInt(maxChars * 4)) throw new Error("refused: the project file exceeds the read limit");
  try {
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n || !sameEntry(info, opened) ||
          !sameEntry(opened, (await inspect(root, path, "file")).info)) refused();
      const contents = Buffer.alloc(Number(info.size));
      if ((await handle.read(contents, 0, contents.length, 0)).bytesRead !== contents.length) refused();
      if (!sameEntry(opened, (await inspect(root, path, "file")).info)) refused();
      return contents.toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    refused();
  }
}

export async function listPinnedDirectory(root: PinnedCheckout, path: string) {
  try {
    const { target, info } = await inspect(root, path, "directory");
    const entries = await readdir(target, { withFileTypes: true });
    if (!sameEntry(info, (await inspect(root, path, "directory")).info)) refused();
    return entries.filter((entry) => (entry.isFile() || entry.isDirectory()) &&
      writableFileSchema.safeParse(entry.name).success);
  } catch {
    refused();
  }
}
