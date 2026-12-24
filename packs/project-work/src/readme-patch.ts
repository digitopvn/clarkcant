import { lstat } from "node:fs/promises";
import { join, posix } from "node:path";

import { codeDiffCardSchema, type MessageBlock } from "@clarkcant/contracts";

type DiffFile = Extract<MessageBlock, { type: "code-diff-card" }>["files"][number];

export interface ReadmePatch {
  tracked?: Buffer;
  assets: { path: string; header: string }[];
  /** The READMEs the draft may change, in its own order, and the pictures of the repository it may show. */
  readmes: readonly string[];
  kept: readonly string[];
}

// Git for Windows can list files beneath a junction as ordinary untracked files.
export async function checkReadmeFile(root: string, path: string) {
  let parent = root;
  for (const segment of path.split("/").slice(0, -1)) {
    parent = join(parent, segment);
    if (!(await lstat(parent)).isDirectory()) throw new Error("The draft directory changed.");
  }
  const file = await lstat(join(root, path));
  if (!file.isFile() || file.nlink !== 1 || (/\.md$/i.test(path) && file.size > 1024 * 1024)) {
    throw new Error("The draft file changed.");
  }
}

// Git counts a zero-length range from the previous line, and drops the count for a single line.
function range(before: number, count: number) {
  if (!count) return `${before},0`;
  return count === 1 ? String(before + 1) : `${before + 1},${count}`;
}

/** Strip context from the recorded unified patch, including the source text after each @@ header. */
function changedLines(rows: readonly string[], path: string): DiffFile | undefined {
  if (rows[0] !== `diff --git a/${path} b/${path}` ||
    !/^index [0-9a-f]+\.\.[0-9a-f]+ 100(?:644|755)$/.test(rows[1] ?? "") ||
    rows[2] !== `--- a/${path}` || rows[3] !== `+++ b/${path}`) return;
  const file: DiffFile = { path, additions: 0, deletions: 0, hunks: [] };
  let i = 4;
  while (i < rows.length) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(rows[i++]!);
    if (!header) return;
    const oldCount = Number(header[2] ?? 1);
    const newCount = Number(header[4] ?? 1);
    let left = Number(header[1]) - Number(oldCount > 0);
    let right = Number(header[3]) - Number(newCount > 0);
    const oldEnd = left + oldCount;
    const newEnd = right + newCount;
    while (i < rows.length && !rows[i]!.startsWith("@@ ")) {
      if (rows[i]!.startsWith(" ")) {
        left++;
        right++;
        i++;
        if (rows[i] === "\\ No newline at end of file") i++;
        continue;
      }
      const startLeft = left;
      const startRight = right;
      const lines: DiffFile["hunks"][number]["lines"] = [];
      while (rows[i]?.startsWith("+") || rows[i]?.startsWith("-")) {
        const row = rows[i++]!;
        const added = row.startsWith("+");
        if (added) right++;
        else left++;
        lines.push({ kind: added ? "add" : "remove", text: row.slice(1) });
        if (rows[i] === "\\ No newline at end of file") lines.push({ kind: "context", text: rows[i++]! });
        if (lines.length > 2000) return;
      }
      if (!lines.length || file.hunks.length >= 200) return;
      const removed = left - startLeft;
      const added = right - startRight;
      file.additions += added;
      file.deletions += removed;
      file.hunks.push({ header: `@@ -${range(startLeft, removed)} +${range(startRight, added)} @@`, lines });
    }
    if (left !== oldEnd || right !== newEnd) return;
  }
  return file;
}

/** One changed README after the other, each named by the draft. Every other row starts with a sign or a space. */
function changedReadmes(patch: Buffer, readmes: readonly string[]): DiffFile[] | undefined {
  if (patch.length > 3 * 1024 * 1024 * readmes.length || patch.includes(0)) return;
  const rows = new TextDecoder("utf-8", { fatal: true }).decode(patch).split(/\r?\n/);
  if (rows.pop() !== "") return;
  const starts = rows.flatMap((row, index) => row.startsWith("diff --git ") ? [index] : []);
  if (starts[0] !== 0 || starts.length !== readmes.length) return;
  const parts = starts.map((start, index) => rows.slice(start, starts[index + 1]));
  const files = readmes.flatMap((path) => {
    const part = parts.find(([header]) => header === `diff --git a/${path} b/${path}`);
    return part ? changedLines(part, path) ?? [] : [];
  });
  return files.length === readmes.length ? files : undefined;
}

const markdownPicture = /^!\[[^\]]+\]\(([^)]+\.png)\)$/;
const htmlPicture = /^<img src="([^"<>]+\.png)" alt="[^"<>]+" width="\d+">$/;

/** Project the entire supported draft or nothing. Only names from regular binary additions leave the host. */
export function readmeFiles({ tracked, assets, readmes, kept }: ReadmePatch): DiffFile[] | undefined {
  if (!tracked || !(assets.length || kept.length) || assets.length > 8) return;
  const paths = new Set<string>();
  let bytes = 0;
  for (const { path, header } of assets) {
    if (path.length > 220 || !/^(?:\.github\/)?(?:@?[\w-][\w.-]*\/)*[\w-][\w.-]*\.png$/.test(path) ||
      !header.startsWith(`diff --git a/${path} b/${path}\nnew file mode 100644\n`)) return;
    const size = Number(/\nGIT binary patch\nliteral (\d+)\n/.exec(header)?.[1]);
    bytes += size;
    if (!Number.isSafeInteger(size) || size < 12 || bytes > 8 * 1024 * 1024) return;
    paths.add(path);
  }
  let changed: DiffFile[] | undefined;
  try {
    changed = changedReadmes(tracked, readmes);
  } catch {
    // Never substitute replacement characters for malformed UTF-8.
    return;
  }
  if (!changed) return;
  const files = [...changed];
  const unshown = new Set(paths);
  for (const readme of changed) {
    const folder = posix.dirname(readme.path);
    const here = new Set<string>();
    for (const { lines } of readme.hunks) {
      // Git removes and re-adds the preceding line when the gallery supplies a missing final newline.
      const removed = new Set(lines.filter((line) => line.kind === "remove").map((line) => line.text));
      for (const { kind, text } of lines) {
        const link = kind === "add" ? (markdownPicture.exec(text) ?? htmlPicture.exec(text))?.[1] : undefined;
        if (!link || removed.has(text)) continue;
        const path = posix.join(folder, link);
        if (kept.includes(path)) continue;
        if (!paths.has(path) || here.has(path)) return;
        here.add(path);
        // Listed once, where a README of the draft first shows it. The other may have the same picture already.
        if (unshown.delete(path)) files.push({ path, additions: 0, deletions: 0, hunks: [] });
      }
    }
  }
  if (unshown.size) return;
  return codeDiffCardSchema.shape.files.safeParse(files).data;
}
