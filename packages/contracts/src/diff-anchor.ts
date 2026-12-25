import { z } from "zod";

import { taskIdSchema } from "./primitives.ts";
import { selectedPatchRequestSchema } from "./surfaces.ts";

/**
 * "This line" in a diff: one line a person pointed at in the patch of a task's checkout.
 *
 * The page draws the lines of a patch and names the one that was pointed at by an id bound to the digest of that patch.
 * The id is a description, never a fact: the node reads the patch again from the checkout and looks the id up in what it
 * reads, so a line that was made up, or one from an older revision, finds nothing. The line's text always comes from the
 * node's own read.
 */

export const PATCH_LINE_KINDS = ["add", "remove", "context"] as const;
export type PatchLineKind = (typeof PATCH_LINE_KINDS)[number];

export interface PatchLine {
  kind: PatchLineKind;
  /** Its number in the file before the change. An added line has none. */
  oldLine?: number;
  /** Its number in the file after the change. A removed line has none. */
  newLine?: number;
  text: string;
}
export interface PatchHunk {
  header: string;
  lines: PatchLine[];
}
export interface PatchFile {
  /** The path after the change, or before it for a deleted file. */
  path: string;
  added: number;
  removed: number;
  hunks: PatchHunk[];
}

export type PatchSide = "old" | "new";

/** A removed line exists only in the old file. Every other line is named by where it is in the new one. */
export function patchLinePlace(line: PatchLine): { side: PatchSide; number: number } {
  return line.kind === "remove" ? { side: "old", number: line.oldLine ?? 0 } : { side: "new", number: line.newLine ?? 0 };
}

/** Stable within one revision of a diff, and different in every other: the digest is part of it. */
export function patchLineId(digest: string, path: string, line: PatchLine): string {
  const { side, number } = patchLinePlace(line);
  return `${digest.replace("sha256:", "").slice(0, 16)}:${side}:${String(number)}:${path}`;
}

const UNQUOTED: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/** Git writes a name with unusual bytes in double quotes, with C escapes and octal bytes. */
function unquoted(name: string): string {
  if (!name.startsWith('"') || !name.endsWith('"')) return name;
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  const body = name.slice(1, -1);
  for (let at = 0; at < body.length; ) {
    const char = String.fromCodePoint(body.codePointAt(at) ?? 0);
    if (char !== "\\") {
      bytes.push(...encoder.encode(char));
      at += char.length;
      continue;
    }
    const octal = /^[0-7]{3}/u.exec(body.slice(at + 1))?.[0];
    if (octal !== undefined) {
      bytes.push(Number.parseInt(octal, 8));
      at += 4;
      continue;
    }
    bytes.push(UNQUOTED[body[at + 1] ?? ""] ?? 92);
    at += 2;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** The name on a `---` or `+++` line, without its `a/` or `b/`; `undefined` for `/dev/null`. */
function sideName(rest: string): string | undefined {
  // Git ends a name that holds a space with a tab.
  const name = unquoted(rest.replace(/\t$/u, ""));
  return name === "/dev/null" ? undefined : name.slice(2);
}

/** A file with no text change has no `---` or `+++` line. Its two names are the same, since renames are not followed. */
function headerName(header: string): string {
  const names = header.slice("diff --git ".length);
  if (names.startsWith('"')) return unquoted(names.slice(0, (names.length - 1) / 2)).slice(2);
  return names.slice(2, (names.length - 1) / 2);
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

/**
 * The files and lines of a unified patch as Git writes it, without rename detection.
 *
 * A hunk is read by the counts in its header, so a changed line that begins like a header (`--- `, `+++ `) stays a line.
 */
export function readPatch(patch: string): PatchFile[] {
  const rows = patch.split("\n");
  const files: PatchFile[] = [];
  let at = 0;
  while (at < rows.length) {
    const header = rows[at] ?? "";
    at += 1;
    if (!header.startsWith("diff --git ")) continue;
    let before: string | undefined;
    let after: string | undefined;
    for (; at < rows.length; at += 1) {
      const row = rows[at] ?? "";
      if (row.startsWith("@@ ") || row.startsWith("diff --git ")) break;
      if (row.startsWith("--- ")) before = sideName(row.slice(4));
      if (row.startsWith("+++ ")) after = sideName(row.slice(4));
    }
    const file: PatchFile = { path: after ?? before ?? headerName(header), added: 0, removed: 0, hunks: [] };
    files.push(file);
    while (at < rows.length) {
      const found = HUNK.exec(rows[at] ?? "");
      if (found === null) break;
      const hunk: PatchHunk = { header: rows[at] ?? "", lines: [] };
      file.hunks.push(hunk);
      at += 1;
      let oldLine = Number(found[1]);
      let newLine = Number(found[3]);
      let oldLeft = Number(found[2] ?? 1);
      let newLeft = Number(found[4] ?? 1);
      for (; at < rows.length && (oldLeft > 0 || newLeft > 0 || (rows[at] ?? "").startsWith("\\")); at += 1) {
        const row = rows[at] ?? "";
        if (row.startsWith("\\")) continue;
        const sign = row[0];
        const text = row.slice(1).replace(/\r$/u, "");
        if (sign === "+") {
          hunk.lines.push({ kind: "add", newLine, text });
          file.added += 1;
          newLine += 1;
          newLeft -= 1;
        } else if (sign === "-") {
          hunk.lines.push({ kind: "remove", oldLine, text });
          file.removed += 1;
          oldLine += 1;
          oldLeft -= 1;
        } else if (sign === " ") {
          hunk.lines.push({ kind: "context", oldLine, newLine, text });
          oldLine += 1;
          newLine += 1;
          oldLeft -= 1;
          newLeft -= 1;
        } else break;
      }
    }
  }
  return files;
}

/** The line an id names in this patch of this revision, or nothing. */
export function findPatchLine(files: readonly PatchFile[], digest: string, lineId: string): { file: PatchFile; line: PatchLine } | undefined {
  for (const file of files) {
    for (const hunk of file.hunks) {
      const line = hunk.lines.find((one) => patchLineId(digest, file.path, one) === lineId);
      if (line !== undefined) return { file, line };
    }
  }
  return undefined;
}

export const DIFF_ANCHOR_LIMITS = { lineIdChars: 4_200, textChars: 2_000, sentenceChars: 2_000 } as const;

const lineIdSchema = z.string().min(1).max(DIFF_ANCHOR_LIMITS.lineIdChars);

/**
 * `POST /conversations/:id/diff-anchor`: the person has a diff open (`lineId` absent) or points at one of its lines.
 * `binding`, `headSha` and `digest` are those of the revision on the screen; the node reads that revision itself.
 */
export const diffAnchorRequestSchema = selectedPatchRequestSchema.extend({ taskId: taskIdSchema, lineId: lineIdSchema.optional() });
export type DiffAnchorRequest = z.infer<typeof diffAnchorRequestSchema>;

/** The line as the node read it. */
export const anchoredDiffLineSchema = z.strictObject({
  lineId: lineIdSchema,
  path: z.string().min(1).max(4_096),
  side: z.enum(["old", "new"]),
  number: z.int().nonnegative(),
  kind: z.enum(PATCH_LINE_KINDS),
  text: z.string().max(DIFF_ANCHOR_LIMITS.textChars),
});
export type AnchoredDiffLine = z.infer<typeof anchoredDiffLineSchema>;

/**
 * `anchored`: the node found the line in the revision named. `watching`: the diff is open and no line is pointed at.
 * `changed`: the diff is no longer that revision, so nothing was anchored. `no-line`: that revision has no such line.
 */
export const diffAnchorResponseSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("anchored"), line: anchoredDiffLineSchema }),
  z.strictObject({ status: z.enum(["watching", "changed", "no-line", "unavailable"]) }),
]);
export type DiffAnchorResponse = z.infer<typeof diffAnchorResponseSchema>;

/**
 * What became of the last sentence said about the line. `asking`: Clark said what it understood and waits for yes or no.
 * `sent`: it went to Clark with the line. `declined`: the person said no. `stale`: the diff had changed, so nothing was
 * done with it. `unavailable`: the diff could not be read, so nothing was done. `expired`: the question was not answered
 * in time, so a yes no longer does anything.
 */
export const diffAnchorHeardSchema = z.strictObject({
  sentence: z.string().max(DIFF_ANCHOR_LIMITS.sentenceChars),
  lineId: lineIdSchema,
  state: z.enum(["asking", "sent", "declined", "stale", "unavailable", "expired"]),
});
export type DiffAnchorHeard = z.infer<typeof diffAnchorHeardSchema>;

/** `GET /conversations/:id/diff-anchor`: what the node holds for the diff that is open, if one is. */
export const diffAnchorStateSchema = z.strictObject({
  line: anchoredDiffLineSchema.optional(),
  heard: diffAnchorHeardSchema.optional(),
});
export type DiffAnchorState = z.infer<typeof diffAnchorStateSchema>;
