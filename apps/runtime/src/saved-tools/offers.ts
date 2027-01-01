import { join } from "node:path";

import { nowInstant, type SavedToolOffer, type SavedToolOfferProblem, type SavedToolOfferRequest, type SavedToolOffers, type SavedToolSummary } from "@clarkcant/contracts";
import { installedSavedTools, installedSource, listInstalledPackages, readDirectory, withInstalledBuiltIns, type InstalledSavedTool } from "@clarkcant/core";
import { getSavedTool, payloadDigest, type Database } from "@clarkcant/storage";

import { entryFor } from "../application/themes.ts";
import { checkTool } from "./compatibility.ts";
import { deleteTool, keepImported, savedToolSummary, type SavedToolDeps, type SavedToolResult } from "./service.ts";

/**
 * The tools installed packages carry, offered to the person.
 *
 * Installing a package adds nothing to the person's tools. Each tool it carries is offered until the person adds it, and
 * what is added is a copy of their own, kept like a tool imported from a file: it can be changed, and it stays when the
 * package is removed. A changed release is another tool, so it is offered again and the copy already kept is left alone.
 */

export interface PackageToolReading {
  tools: (InstalledSavedTool & { packageId: string; packageName: string })[];
  problems: SavedToolOfferProblem[];
}

/** What the running generations hold, read from this node's own bytes. */
export function readPackageTools(input: {
  db: Database;
  nodeId: string;
  dataDir: string;
  newId: (prefix: string) => string;
}): PackageToolReading {
  const installed = listInstalledPackages({ db: input.db, nodeId: input.nodeId, now: nowInstant, newId: input.newId });
  const tools: PackageToolReading["tools"] = [];
  const problems: SavedToolOfferProblem[] = [];
  const cacheRoot = join(input.dataDir, "package-cache");
  const index =
    installed.length === 0 ? undefined : withInstalledBuiltIns(readDirectory({ env: process.env, dataDir: input.dataDir }), installed, cacheRoot);
  if (index?.kind !== "configured") return { tools, problems };

  for (const pkg of installed) {
    const listed = entryFor(index.entries, pkg);
    // A package whose files cannot be located or read is already reported by the widget and theme listings.
    if (listed === undefined) continue;
    const source = installedSource(listed, cacheRoot, pkg);
    if (source === undefined) continue;
    const read = installedSavedTools({ source, skippedAtInstall: pkg.skippedFacets });
    if (!read.ok) continue;
    const from = { packageId: listed.packageId, packageName: read.displayName };
    tools.push(...read.tools.map((tool) => ({ ...tool, ...from })));
    problems.push(...read.problems.map(({ facetId, reason }) => ({ ...from, facetId, reason })));
  }
  return { tools, problems };
}

/** The same package, facet and tool always name the same copy, so adding twice keeps one. */
function copyIdFor(principalId: string, tool: { packageId: string; facetId: string; digest: string }): string {
  return `stool_${payloadDigest([principalId, tool.packageId, tool.facetId, tool.digest]).slice("sha256:".length, "sha256:".length + 32)}`;
}

export function toolOffers(deps: SavedToolDeps, reading: PackageToolReading): SavedToolOffers {
  const offers = reading.tools.flatMap((tool): SavedToolOffer[] => {
    if (getSavedTool(deps.compose.db, copyIdFor(deps.principalId, tool), deps.principalId) !== undefined) return [];
    const { recipe } = tool;
    return [{
      packageId: tool.packageId,
      packageName: tool.packageName,
      facetId: tool.facetId,
      digest: tool.digest,
      name: recipe.name,
      ...(recipe.description === undefined || recipe.description === "" ? {} : { description: recipe.description }),
      inputs: recipe.inputs.map((input) => ({ label: input.label, fields: input.fields.map((field) => field.label) })),
      needs: recipe.needs.map((need) => need.kind),
      state: checkTool(recipe, deps.compose.registry).status,
      textFallback: recipe.textFallback,
    }];
  });
  return { offers, problems: reading.problems };
}

export function addOfferedTool(deps: SavedToolDeps, reading: PackageToolReading, request: SavedToolOfferRequest): SavedToolResult<SavedToolSummary> {
  const tool = reading.tools.find((candidate) => candidate.packageId === request.packageId && candidate.facetId === request.facetId);
  if (tool === undefined) return { ok: false, status: 404, code: "SAVED_TOOL_OFFER_UNKNOWN", message: "no installed package offers that tool" };
  if (tool.digest !== request.digest) {
    return { ok: false, status: 409, code: "SAVED_TOOL_OFFER_CHANGED", message: "the package now holds another version of the tool; nothing was added" };
  }
  const toolId = copyIdFor(deps.principalId, tool);
  const kept = getSavedTool(deps.compose.db, toolId, deps.principalId);
  if (kept !== undefined) return { ok: true, value: savedToolSummary(deps, kept) };
  // Added, deleted and added again: the person's own copy comes back with what they changed in it.
  // Past the days a deleted tool is kept, the undelete erases it instead, and it is added afresh.
  if (getSavedTool(deps.compose.db, toolId, deps.principalId, { deleted: true }) !== undefined && deleteTool(deps, toolId, false).ok) {
    const restored = getSavedTool(deps.compose.db, toolId, deps.principalId);
    if (restored !== undefined) return { ok: true, value: savedToolSummary(deps, restored) };
  }
  return keepImported(deps, tool.recipe, toolId);
}
