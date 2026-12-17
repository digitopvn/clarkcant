import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";

import { projectRelativePathSchema } from "@clarkcant/contracts";

/** Git supplies forward slashes. Refuse aliases, control characters, devices and alternate data streams. */
export const writableFileSchema = projectRelativePathSchema.max(240).refine((path) =>
  path.split("/").every((part) => part.trim() === part && !part.endsWith(".") &&
    !/[:<>?"*|\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(part) &&
    !/^(?:\.git|git~1|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)),
);

function changed() {
  return new Error("refused: the selected file is missing, linked, renamed or changed");
}

function sameFile(expected: BigIntStats, actual: BigIntStats) {
  return actual.isFile() && actual.nlink === 1n && actual.dev === expected.dev &&
    actual.ino === expected.ino && actual.ctimeNs === expected.ctimeNs;
}

/** Bind the host's tracked path before the model starts. Never infer permission from a resolved alias. */
export async function pinWritableFile(root: string, path: string, maxChars: number) {
  const parts = writableFileSchema.parse(path).split("/");
  const target = join(root, ...parts);
  async function inspect() {
    let parent = root;
    for (const part of parts) {
      // A case-insensitive filesystem can open the wrong spelling even when realpath preserves the input case.
      if (!(await lstat(parent)).isDirectory() || !(await readdir(parent)).includes(part)) throw changed();
      parent = join(parent, part);
    }
    const file = await lstat(target, { bigint: true });
    if (!file.isFile() || file.nlink !== 1n || await realpath(target) !== target) throw changed();
    if (file.size > BigInt(maxChars * 4)) throw new Error("refused: the selected file exceeds the read limit");
    return file;
  }
  let expected = await inspect();
  return {
    path,
    async overwrite(resolved: string, contents: string) {
      if (resolved !== target || !sameFile(expected, await inspect())) throw changed();
      // Opening must neither create nor truncate. Check the descriptor, then read and write that same file.
      const handle = await open(target, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!sameFile(expected, await handle.stat({ bigint: true }))) throw changed();
        const before = Buffer.alloc(Number(expected.size));
        if ((await handle.read(before, 0, before.length, 0)).bytesRead !== before.length) throw changed();
        if (before.toString("utf8").length > maxChars) throw new Error("refused: the selected file exceeds the read limit");
        if (!sameFile(expected, await inspect())) throw changed();
        const after = Buffer.from(contents);
        await handle.writeFile(after);
        await handle.truncate(after.length);
        const check = Buffer.alloc(after.length);
        if ((await handle.read(check, 0, check.length, 0)).bytesRead !== check.length || !check.equals(after)) {
          throw new Error("the selected file could not be verified after writing");
        }
        const written = await handle.stat({ bigint: true });
        if (written.size !== BigInt(after.length) || !sameFile(written, await inspect())) throw changed();
        expected = written;
        return before;
      } finally {
        await handle.close();
      }
    },
  };
}
