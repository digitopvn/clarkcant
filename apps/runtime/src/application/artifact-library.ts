import { join } from "node:path";

import {
  ARTIFACT_LIBRARY_LIMITS,
  artifactKindFor,
  nowInstant,
  stripBidiControls,
  type ArtifactCandidate,
  type ArtifactKindDeclaration,
  type ArtifactKindProblem,
  type ArtifactLibraryItem,
  type ArtifactLibraryKind,
  type ArtifactLibraryQuery,
  type ArtifactLibraryResponse,
  type ArtifactLibrarySort,
  type ArtifactTarget,
  type Instant,
} from "@clarkcant/contracts";
import {
  artifactKindForFile,
  artifactKindRegistry,
  installedArtifactKinds,
  listInstalledPackages,
  normaliseIntentText,
  readDirectory,
  installedSource,
  type ArtifactKindRegistry,
  type PackageArtifactKind,
  withInstalledBuiltIns,
} from "@clarkcant/core";
import {
  findCompositionByInstance,
  findLibraryBlobPath,
  findWidgetSavedState,
  getSavedToolVersion,
  listFinalizedArtifacts,
  listHeldWidgetInstances,
  listSavedToolNames,
  listSavedTools,
  listSentAttachments,
  listStateHeldFiles,
  type LibraryFileRow,
} from "@clarkcant/storage";

import { CONTAINER_DEFINITION_IDS } from "@clarkcant/widget-catalog";

import { locateIsolatedFrame } from "../routes/conversations.ts";
import type { NodeServices } from "../services.ts";
import { type ContentSearch, contentSearch } from "./library-content.ts";
import { entryFor } from "./themes.ts";

/**
 * The library's list: what this node holds that the person and Clark made or brought, sorted into kinds.
 *
 * Read on demand from the records that already exist, so there is no index of its own to fall out of step, and nothing
 * leaves the node. Every read is scoped to the owner principal, the same check the routes that open each thing make.
 * The kinds are the host's own and those the running packages declare.
 */

export type ArtifactLibraryServices = Pick<NodeServices, "runtime" | "conductor">;

export function readArtifactLibrary(services: ArtifactLibraryServices, query: ArtifactLibraryQuery): ArtifactLibraryResponse {
  const fromPackages = readPackageKinds(services);
  const registry = artifactKindRegistry(fromPackages.kinds);
  const needle = normaliseIntentText(query.q ?? "");
  const sort = query.sort ?? "recent";
  const search = needle === "" ? undefined : contentSearch(services.runtime.dataDir, needle);
  const found = readItems(services, registry, needle, search, sort);

  const matching = found.items;
  const counts = new Map<string, number>();
  for (const item of matching) counts.set(item.kindId, (counts.get(item.kindId) ?? 0) + 1);
  const chosen = (query.kind === undefined ? matching : matching.filter((item) => item.kindId === query.kind)).sort(ORDER[sort]);

  return {
    kinds: registry.kinds.map((kind) => kindView(services, kind, counts.get(kind.id) ?? 0)),
    items: chosen.slice(0, ARTIFACT_LIBRARY_LIMITS.items),
    total: matching.length,
    truncated: found.truncated || chosen.length > ARTIFACT_LIBRARY_LIMITS.items,
    contentPartial: search?.partial ?? false,
    problems: [...fromPackages.problems, ...registry.problems],
  };
}

/** Vietnamese collation, which also orders English, with numbers read as numbers. */
const TITLES = new Intl.Collator("vi", { sensitivity: "base", numeric: true });

const newestFirst = (left: ArtifactLibraryItem, right: ArtifactLibraryItem): number =>
  right.updatedAt.localeCompare(left.updatedAt) || left.itemId.localeCompare(right.itemId);

const ORDER: Record<ArtifactLibrarySort, (left: ArtifactLibraryItem, right: ArtifactLibraryItem) => number> = {
  recent: newestFirst,
  name: (left, right) => TITLES.compare(left.title, right.title) || newestFirst(left, right),
};

/** A kind as shown. A create tile is offered only when what it needs is installed and running here now. */
function kindView(services: ArtifactLibraryServices, kind: ArtifactKindDeclaration, count: number): ArtifactLibraryKind {
  const creatable = kind.create !== undefined && (kind.create.widget === undefined || isPlaceable(services, kind.create.widget));
  return {
    id: kind.id,
    names: kind.names,
    ...(kind.description === undefined ? {} : { description: kind.description }),
    icon: kind.icon,
    open: kind.open,
    ...(creatable && kind.create !== undefined ? { create: { prompt: kind.create.prompt } } : {}),
    count,
  };
}

/** The same conditions `place_widget` needs: the package's generation is active and the widget runs in its own frame. */
function isPlaceable(services: ArtifactLibraryServices, widgetId: string): boolean {
  const found = locateIsolatedFrame(services.runtime, widgetId);
  return found.ok && found.active && found.generationId !== undefined && found.definition.renderer === "isolated-app";
}

/** The kinds the installed packages declare, read from the bytes each running generation was installed from. */
function readPackageKinds(services: ArtifactLibraryServices): {
  kinds: PackageArtifactKind[];
  problems: ArtifactKindProblem[];
} {
  const { db, identity, dataDir } = services.runtime;
  const installed = listInstalledPackages({ db, nodeId: identity.nodeId, now: nowInstant, newId: services.conductor.newId });
  const cacheRoot = join(dataDir, "package-cache");
  const index =
    installed.length === 0 ? undefined : withInstalledBuiltIns(readDirectory({ env: process.env, dataDir }), installed, cacheRoot);
  const kinds: PackageArtifactKind[] = [];
  const problems: ArtifactKindProblem[] = [];
  if (index?.kind !== "configured") return { kinds, problems };

  for (const pkg of installed) {
    const listed = entryFor(index.entries, pkg);
    // A package whose files cannot be located or read is already reported by the widget and theme listings.
    if (listed === undefined) continue;
    const source = installedSource(listed, cacheRoot, pkg);
    if (source === undefined) continue;
    const read = installedArtifactKinds({ source, skippedAtInstall: pkg.skippedFacets });
    if (!read.ok) continue;
    kinds.push(...read.kinds.map((declaration) => ({ packageId: listed.packageId, widgets: read.widgets, declaration })));
    problems.push(...read.problems.map((problem) => ({ packageId: listed.packageId, ...problem })));
  }
  return { kinds, problems };
}

/**
 * What the node keeps, sorted into kinds. Listed newest first without search words, each source gives its newest ones
 * only. With words, or ordered by name, up to `searchRows` of each are looked at first, so an old thing is still found and
 * still in place, and one request stays bounded however much the node keeps.
 */
function readItems(
  services: ArtifactLibraryServices,
  registry: ArtifactKindRegistry,
  needle: string,
  search: ContentSearch | undefined,
  sort: ArtifactLibrarySort,
): { items: ArtifactLibraryItem[]; truncated: boolean } {
  const { db, identity } = services.runtime;
  const owner = identity.ownerPrincipalId;
  const limit = needle !== "" || sort === "name" ? ARTIFACT_LIBRARY_LIMITS.searchRows : ARTIFACT_LIBRARY_LIMITS.perSource;
  /** One row more than is kept, to know whether any were left out. */
  const read = limit + 1;
  const items: ArtifactLibraryItem[] = [];
  let truncated = false;

  /** The newest of a source's rows, noting when some were left out. */
  const newest = <T>(rows: readonly T[]): readonly T[] => {
    if (rows.length > limit) truncated = true;
    return rows.slice(0, limit);
  };

  const add = (
    kind: ArtifactKindDeclaration | undefined,
    item: { itemId: string; title: string; updatedAt: string; sizeBytes?: number; version?: number; target: ArtifactTarget },
    inside: (within: ContentSearch) => boolean,
  ): void => {
    if (kind === undefined) return;
    const cleaned = stripBidiControls(item.title).trim().slice(0, ARTIFACT_LIBRARY_LIMITS.titleMaxChars);
    const title = cleaned === "" ? item.itemId : cleaned;
    const byContent = search !== undefined && !normaliseIntentText(title).includes(needle);
    if (byContent && !inside(search)) return;
    items.push({
      ...item,
      kindId: kind.id,
      title,
      updatedAt: item.updatedAt as Instant,
      ...(byContent ? { matched: "content" as const } : {}),
    });
  };
  const kindOf = (candidate: ArtifactCandidate): ArtifactKindDeclaration | undefined => artifactKindFor(registry.kinds, candidate);

  const names = new Map(listSavedToolNames(db, owner).map((tool) => [tool.toolId, tool.name]));
  for (const tool of newest(listSavedTools(db, owner, read))) {
    add(kindOf({ source: "saved-tool" }), {
      itemId: `saved-tool:${tool.toolId}`,
      title: names.get(tool.toolId) ?? tool.toolId,
      updatedAt: tool.updatedAt,
      version: tool.currentVersion,
      target: { source: "saved-tool", toolId: tool.toolId },
    }, (within) => !within.spent() && within.shows([getSavedToolVersion(db, tool.toolId, tool.currentVersion)?.document]));
  }

  const file = (row: LibraryFileRow, target: Extract<ArtifactTarget, { source: "artifact" | "attachment" }>): void => {
    add(artifactKindForFile(registry, { mimeType: row.mimeType, madeBy: row.madeBy }), {
      itemId: `${target.source}:${row.id}`,
      title: row.name,
      updatedAt: row.createdAt,
      sizeBytes: row.sizeBytes,
      target,
    }, (within) => {
      const blobPath = findLibraryBlobPath(db, target.source, row.id);
      return blobPath !== undefined && within.file({ mimeType: row.mimeType, sizeBytes: row.sizeBytes, blobPath });
    });
  };
  // The widgets listed below; the files their saved state holds are their content, not items of their own.
  const definitionIds = [
    ...new Set(registry.kinds.flatMap((kind) => kind.recognise.flatMap((rule) => (rule.type === "widget" ? rule.definitionIds : [])))),
  ];
  for (const row of newest(listFinalizedArtifacts(db, owner, read, definitionIds))) {
    file(row, {
      source: "artifact",
      artifactId: row.id,
      mimeType: row.mimeType,
      ...(row.conversationId === undefined ? {} : { conversationId: row.conversationId }),
    });
  }
  for (const row of newest(listSentAttachments(db, owner, read))) {
    if (row.conversationId === undefined) continue;
    file(row, { source: "attachment", attachmentId: row.id, mimeType: row.mimeType, conversationId: row.conversationId });
  }

  // Composed surfaces are read on their own, and only when a kind asks, so they never crowd out placed widgets.
  const composedDefinitions = registry.kinds.some((kind) => kind.recognise.some((rule) => rule.type === "composed"))
    ? CONTAINER_DEFINITION_IDS
    : [];
  const placed = newest(listHeldWidgetInstances(db, owner, definitionIds, read));
  const composed = newest(listHeldWidgetInstances(db, owner, composedDefinitions, read));
  for (const widget of [...placed, ...composed]) {
    const sections = composedDefinitions.includes(widget.definitionId)
      ? (findCompositionByInstance(db, widget.instanceId, owner)?.sections ?? [])
      : undefined;
    const candidate: ArtifactCandidate = sections !== undefined
      ? { source: "composed", parts: sections.map((section) => section.definitionRef.id) }
      : { source: "widget", definitionId: widget.definitionId };
    add(kindOf(candidate), {
      itemId: `widget:${widget.instanceId}`,
      title: titleOf(widget.document) ?? widget.definitionId,
      updatedAt: widget.updatedAt,
      target: { source: "widget", conversationId: widget.conversationId, instanceId: widget.instanceId },
    }, (within) => {
      if (within.spent()) return false;
      const state = findWidgetSavedState(db, widget.instanceId);
      // The newest file the state holds is taken as the current one, such as a document's latest version.
      const held = listStateHeldFiles(db, owner, widget.instanceId)[0];
      return (
        within.shows([parsedDocument(widget.document), sections]) ||
        (state !== undefined && within.saved(state)) ||
        (held !== undefined && within.file(held))
      );
    });
  }

  return { items, truncated };
}

function parsedDocument(document: string): unknown {
  try {
    return JSON.parse(document) as unknown;
  } catch {
    return undefined;
  }
}

/** The title a placed widget was given, when its props carry one. */
function titleOf(document: string): string | undefined {
  try {
    const title = (JSON.parse(document) as { props?: { title?: unknown } }).props?.title;
    return typeof title === "string" && title.trim() !== "" ? title : undefined;
  } catch {
    return undefined;
  }
}
