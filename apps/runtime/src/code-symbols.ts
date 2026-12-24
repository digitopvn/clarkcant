import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { codeSymbolSchema, dataClassOfText, maxDataClass, type CodeSymbol, type ResourceReferenceRequest } from "@clarkcant/contracts";
import { managedGitBytes } from "@clarkcant/project-work";
import { getProject } from "@clarkcant/storage";

import { checkProject, insideProject } from "./composer-references.ts";
import type { ProjectFinderDeps } from "./project-finder.ts";
import { referenceLabel, type ResourceReader } from "./resource-readers.ts";

/**
 * A function, a class or another piece of code that an editor points at: a project this node knows, a file in it, and
 * lines. Its version is the text of exactly those lines, so a change elsewhere in the file leaves it what it was, and
 * lines that moved or changed are no longer it.
 *
 * The file is read again every time. It has to be inside its project once links are followed, and the project inside a
 * folder the owner allows, as for any file a message names.
 */

/** Code somebody wrote is smaller than this; what is larger was made by a program and is not read line by line. */
const FILE_MAX_BYTES = 2 * 1024 * 1024;

export interface CodePlace extends CodeSymbol {
  projectId: string;
}

/** The place as one id, for the node's own records. Whoever holds the reference never sees it. */
export const codePlaceId = ({ projectId, path, name, lines }: CodePlace): string => JSON.stringify([projectId, path, name, ...lines]);

export function readCodePlace(id: string): CodePlace | undefined {
  try {
    const [projectId, path, name, from, to] = JSON.parse(id) as unknown[];
    const symbol = codeSymbolSchema.safeParse({ path, name, lines: [from, to] });
    return typeof projectId === "string" && symbol.success ? { projectId, ...symbol.data } : undefined;
  } catch {
    return undefined;
  }
}

/** Those lines without the last line's end, whichever way the file ends its lines, or `undefined` when it has fewer. */
function linesOf(bytes: Uint8Array, [from, to]: CodeSymbol["lines"]): string | undefined {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  const lines = text.split(/\r?\n/u);
  return to > lines.length || text.includes("\0") ? undefined : lines.slice(from - 1, to).join("\n");
}

export const digestOfLines = (lines: string): string => `sha256:${createHash("sha256").update(lines, "utf8").digest("hex")}`;

/** What stands there now, or `undefined` when the project, the file or the lines are not there. */
export function codeAt(projects: ProjectFinderDeps, place: CodePlace): { project: string; text: string } | undefined {
  const project = checkProject(projects, place.projectId);
  if (!project.ok) return undefined;
  const file = insideProject(project.path, place.path);
  if (!file.ok || !file.isFile || file.size > FILE_MAX_BYTES) return undefined;
  try {
    const text = linesOf(readFileSync(file.realPath), place.lines);
    return text === undefined ? undefined : { project: getProject(projects.db, place.projectId)?.name ?? "", text };
  } catch {
    return undefined;
  }
}

export const codeSymbolReader = (projects: ProjectFinderDeps): ResourceReader => ({ resourceId }) => {
  const place = readCodePlace(resourceId);
  const found = place && codeAt(projects, place);
  if (place === undefined || found === undefined) return undefined;
  const [from, to] = place.lines;
  const label = referenceLabel(place.name, "code");
  return {
    label,
    revision: digestOfLines(found.text),
    sensitivity: maxDataClass(["confidential", dataClassOfText(`${place.path}\n${found.text}`)]),
    operations: ["view", "read"],
    copy: { name: `${label}.txt`, text: `${label}\n${found.project}: ${place.path}, ${String(from)}-${String(to)}\n\n${found.text}\n` },
  };
};

/**
 * The same request with the lines' own digest in place of a commit. A commit this repository does not have, or one
 * without that file or those lines, answers `undefined`: nobody can tell then what was seen.
 */
export async function withLinesSeen(projects: ProjectFinderDeps, request: ResourceReferenceRequest, signal?: AbortSignal): Promise<ResourceReferenceRequest | undefined> {
  const commit = /^commit:([0-9a-f]+)$/u.exec(request.revision ?? "")?.[1];
  if (request.symbol === undefined || commit === undefined) return request;
  const project = checkProject(projects, request.resourceId);
  if (!project.ok) return undefined;
  try {
    // From the project's own folder, which can be one folder of a larger repository.
    const bytes = await managedGitBytes(project.path, ["show", "--no-textconv", `${commit}:./${request.symbol.path}`], signal);
    const seen = bytes.length > FILE_MAX_BYTES ? undefined : linesOf(bytes, request.symbol.lines);
    return seen === undefined ? undefined : { ...request, revision: digestOfLines(seen) };
  } catch {
    return undefined;
  }
}
