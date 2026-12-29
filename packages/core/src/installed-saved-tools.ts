import { readSavedToolFile, MAX_SAVED_TOOL_FILE_BYTES, type PackageSource, type SavedToolFileRead, type SavedToolRecipe, type SkippedFacetsRecord } from "@clarkcant/contracts";
import { payloadDigest, type JsonValue } from "@clarkcant/storage";

import { readPackageFile } from "./package-files.ts";
import { parseManifest } from "./widget-package.ts";

/**
 * The saved tools an installed package carries, read and checked by the host.
 *
 * A tool is a `saved-tools` facet on the package's one manifest, whose `entry` is the file a node writes when a person
 * exports a tool. It is read like any file a person brings: from this node's own bytes, and held to the same rules, so a
 * package can carry nothing a file could not. Reading one adds nothing; the person chooses whether to keep it.
 */

/** The digest a tool file carries: of the tool as it is written, so any change to the text is a change to it. */
export const savedToolDigest = (tool: unknown): string => payloadDigest(tool as JsonValue);

/** A tool file's text, read by the rules an import reads it by. */
export const readSavedToolText = (text: string): SavedToolFileRead => readSavedToolFile(text, savedToolDigest);

export interface InstalledSavedTool {
  facetId: string;
  entry: string;
  recipe: SavedToolRecipe;
  digest: string;
}

export interface SavedToolFacetProblem {
  facetId: string;
  entry: string;
  message: string;
  /** `newer-format` is fixed by updating ClarkCant, anything else by the package's publisher. */
  reason: "newer-format" | "unreadable";
}

export type InstalledSavedToolsOutcome =
  | { ok: true; displayName: string; tools: InstalledSavedTool[]; problems: SavedToolFacetProblem[] }
  | { ok: false; code: "NOT_LOCAL" | "UNREADABLE"; message: string };

export function installedSavedTools(input: {
  source: PackageSource;
  /** The facets the generation's install skipped, kept inert. */
  skippedAtInstall?: SkippedFacetsRecord | undefined;
}): InstalledSavedToolsOutcome {
  if (input.source.kind !== "local") {
    return { ok: false, code: "NOT_LOCAL", message: `this node has no bytes for a ${input.source.kind} package` };
  }
  const entry = { source: input.source };
  const manifestFile = readPackageFile({ entry, relativePath: "clarkcant.json" });
  if (!manifestFile.ok) return { ok: false, code: "UNREADABLE", message: `clarkcant.json: ${manifestFile.message}` };
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(manifestFile.bytes.toString("utf8"));
  } catch {
    return { ok: false, code: "UNREADABLE", message: "clarkcant.json: is not valid JSON" };
  }
  const parsed = parseManifest(manifestJson, { skippedAtInstall: input.skippedAtInstall });
  if (!parsed.ok) return { ok: false, code: "UNREADABLE", message: `clarkcant.json: ${parsed.problems.join("; ")}` };
  const manifest = parsed.manifest;

  const tools: InstalledSavedTool[] = [];
  const problems: SavedToolFacetProblem[] = [];
  for (const facet of manifest.facets) {
    if (facet.kind !== "saved-tools") continue;
    const problem = (message: string, reason: SavedToolFacetProblem["reason"] = "unreadable"): void => {
      problems.push({ facetId: facet.id, entry: facet.entry, message, reason });
    };
    const file = readPackageFile({ entry, relativePath: facet.entry });
    if (!file.ok) {
      problem(file.message);
      continue;
    }
    if (file.bytes.length > MAX_SAVED_TOOL_FILE_BYTES) {
      problem(`the file is ${String(file.bytes.length)} bytes, over the ${String(MAX_SAVED_TOOL_FILE_BYTES)}-byte limit`);
      continue;
    }
    const read = readSavedToolText(file.bytes.toString("utf8"));
    if (!read.ok) {
      problem(savedToolFileProblem(read.answer), read.answer.status === "newer-version" ? "newer-format" : "unreadable");
      continue;
    }
    tools.push({ facetId: facet.id, entry: facet.entry, recipe: read.recipe, digest: read.digest });
  }
  return { ok: true, displayName: manifest.displayName, tools, problems };
}

/** Why a tool file is not read, in words for an author. Values from the file are never repeated. */
export function savedToolFileProblem(answer: Extract<SavedToolFileRead, { ok: false }>["answer"]): string {
  if (answer.status === "newer-version") return `the file is in tool format ${String(answer.schemaVersion)}, newer than this build reads`;
  if (answer.status === "unsafe") {
    return `the file holds something a tool file must not carry: ${answer.blockers.map((blocker) => `${blocker.kind} in ${blocker.where}`).join("; ")}`;
  }
  return {
    "too-large": "the file is too large",
    "too-deep": "the file nests too deeply",
    "not-json": "the file is not valid JSON",
    "not-a-tool": "the file is not an exported tool",
    "unknown-fields": `the file holds fields a tool does not have${answer.fields === undefined ? "" : `: ${answer.fields.join(", ")}`}`,
    changed: "the file was changed after it was exported; export the tool again",
    invalid: "the file does not describe a tool that can be opened",
  }[answer.code];
}
