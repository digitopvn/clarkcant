import { createHash } from "node:crypto";
import { applyPatch, FILE_HEADERS_ONLY, formatPatch, parsePatch, structuredPatch } from "diff";

import { managedGitBytes } from "./managed-git.ts";

const patchBytes = 32 * 1024;
const fileBytes = 1024 * 1024;
const maxLines = 20_000;

function readPatch(text: string) {
  if (Buffer.byteLength(text) > patchBytes || text.includes("\0") || !text.endsWith("\n")) return;
  const rows = text.split("\n", maxLines + 2);
  if (rows.length > maxLines + 1) return;
  const [header, index, before, after, hunk] = rows;
  const [, base, result] = /^index ([0-9a-f]{40}|[0-9a-f]{64})\.\.([0-9a-f]{40}|[0-9a-f]{64}) 100(?:644|755)$/.exec(index ?? "") ?? [];
  if (!base || !result || base.length !== result.length || !header?.startsWith("diff --git ") ||
    !before?.startsWith("--- ") || !after?.startsWith("+++ ") || !hunk?.startsWith("@@ -")) return;
  const [patch, extra] = parsePatch(text);
  if (extra || !patch?.hunks.length) return;
  return { base, result, patch };
}

function verifyBlob(text: string, id: string) {
  const size = Buffer.byteLength(text);
  const lines = text === "" ? 0 : text.split("\n", maxLines + 2).length - Number(text.endsWith("\n"));
  if (size > fileBytes || lines > maxLines || text.includes("\0") ||
    createHash(id.length === 40 ? "sha1" : "sha256").update("blob " + size + "\0").update(text).digest("hex") !== id) {
    throw new Error("Unsupported Git blob");
  }
  return lines;
}

function reconstruct(base: string, lines: number, input: NonNullable<ReturnType<typeof readPatch>>, changed: Set<string>) {
  let next = 1;
  let delta = 0;
  // Even a tiny patch can request an enormous insertion offset. Bound all ranges before applying it.
  for (const { oldStart, oldLines, newStart, newLines, lines: rows } of input.patch.hunks) {
    if (!Number.isSafeInteger(oldStart) || oldStart < next || oldStart + oldLines > lines + 1 ||
      newStart !== oldStart + delta) throw new Error("Invalid hunk range");
    next = oldStart + oldLines;
    delta += newLines - oldLines;
    for (const row of rows) {
      if (row.startsWith("+") || row.startsWith("-")) changed.add(row.slice(1));
    }
  }
  if (lines + delta > maxLines) throw new Error("Too many lines");
  const result = applyPatch(base, input.patch, {
    autoConvertLineEndings: false, fuzzFactor: 0,
    // Returning false would still let applyPatch scan for another match elsewhere in the file.
    compareLine(_number, line, _operation, expected) {
      if (line !== expected) throw new Error("Unexpected source text");
      return true;
    },
  });
  if (result === false || verifyBlob(result, input.result) !== lines + delta) throw new Error("Invalid patch");
  return result;
}

/** Compare two host-verified selected-file patches. Neither draft need ever have been committed. */
export async function compareReviewedPatches(
  repoPath: string, reviewed: string, current: string | { sha256: string }, signal: AbortSignal,
): Promise<{ status: "available"; patch: string } | { status: "same" } | { status: "unavailable" }> {
  const unavailable = { status: "unavailable" } as const;
  try {
    signal.throwIfAborted();
    const a = readPatch(reviewed);
    const b = typeof current === "string" ? readPatch(current) : undefined;
    if (!a || (typeof current === "string" && (!b || a.base !== b.base))) return unavailable;
    // Only a full object ID reaches Git. Never open a path from either patch or materialize a draft.
    const bytes = await managedGitBytes(repoPath, ["cat-file", "blob", a.base], signal);
    signal.throwIfAborted();
    if (bytes.length > fileBytes) return unavailable;
    const base = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const lines = verifyBlob(base, a.base);
    const changed = new Set<string>();
    const from = reconstruct(base, lines, a, changed);
    if (typeof current !== "string" && createHash("sha256").update(bytes).digest("hex") !== current.sha256) return unavailable;
    const to = b ? reconstruct(base, lines, b, changed) : base;
    if (from === to) return { status: "same" };
    const diff = structuredPatch("reviewed", "current", from, to, undefined, undefined, {
      context: 0, maxEditLength: 1024, timeout: 100,
    });
    // A shortest edit script can move an untouched line instead of the text around it.
    if (!diff?.hunks.length || diff.hunks.some((hunk) => hunk.lines.some((row) =>
      row !== "\\ No newline at end of file" && !changed.has(row.slice(1))))) return unavailable;
    const patch = formatPatch(diff, FILE_HEADERS_ONLY);
    return Buffer.byteLength(patch) <= patchBytes ? { status: "available", patch } : unavailable;
  } catch {
    // Git and patch errors can quote local paths or file contents.
    return unavailable;
  }
}
