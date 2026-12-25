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
  resolveLocalSource,
  type ArtifactKindRegistry,
  type PackageArtifactKind,
} from "@clarkcant/core";
import {
  findCompositionByInstance,
  listFinalizedArtifacts,
  listHeldWidgetInstances,
  listSavedToolNames,
  listSavedTools,
  listSentAttachments,
  type LibraryFileRow,
} from "@clarkcant/storage";

import { CONTAINER_DEFINITION_IDS } from "@clarkcant/widget-catalog";

import { locateIsolatedFrame } from "../routes/conversations.ts";
import type { NodeServices } from "../services.ts";
import { contentSearch } from "./library-content.ts";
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
  // Any order but the newest first is taken over every row, or the first of them would only be the first of the newest.
  const found = readItems(services, registry, needle, sort !== "recent");

  const matching = found.items;
  const counts = new Map<string, number>();
  for (const item of matching) counts.set(item.kindId, (counts.get(item.kindId) ?? 0) + 1);
  const chosen = (query.kind === undefined ? matching : matching.filter((item) => item.kindId === query.kind)).sort(ORDERS[sort]);

  return {
    kinds: registry.kinds.map((kind) => kindView(services, kind, counts.get(kind.id) ?? 0)),
    items: chosen.slice(0, ARTIFACT_LIBRARY_LIMITS.items),
    total: matching.length,
    truncated: found.truncated || chosen.length > ARTIFACT_LIBRARY_LIMITS.items,
    problems: [...fromPackages.problems, ...registry.problems],
    ...(found.contentPartial ? { contentPartial: true } : {}),
  };
}

/** Names as a person reads them: Vietnamese letters in their own places, and "2" before "10". */
const byName = new Intl.Collator(["vi", "en"], { numeric: true, sensitivity: "base" });

const ORDERS: Record<ArtifactLibrarySort, (left: ArtifactLibraryItem, right: ArtifactLibraryItem) => number> = {
  recent: (left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.itemId.localeCompare(right.itemId),
  oldest: (left, right) => left.updatedAt.localeCompare(right.updatedAt) || left.itemId.localeCompare(right.itemId),
  name: (left, right) => byName.compare(left.title, right.title) || left.itemId.localeCompare(right.itemId),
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
  const index = installed.length === 0 ? undefined : readDirectory({ env: process.env, dataDir });
  const kinds: PackageArtifactKind[] = [];
  const problems: ArtifactKindProblem[] = [];
  if (index?.kind !== "configured") return { kinds, problems };

  const cacheRoot = join(dataDir, "package-cache");
  for (const pkg of installed) {
    const listed = entryFor(index.entries, pkg);
    // A package whose files cannot be located or read is already reported by the widget and theme listings.
    if (listed === undefined) continue;
    const read = installedArtifactKinds({ source: resolveLocalSource(listed, cacheRoot, pkg), skippedAtInstall: pkg.skippedFacets });
    if (!read.ok) continue;
    kinds.push(...read.kinds.map((declaration) => ({ packageId: listed.packageId, widgets: read.widgets, declaration })));
    problems.push(...read.problems.map((problem) => ({ packageId: listed.packageId, ...problem })));
  }
  return { kinds, problems };
}

/** No limit, as SQLite reads it. */
const EVERY_ROW = -1;

/**
 * What the node keeps, sorted into kinds. Without search words each source gives its newest ones only. With them, or
 * when `every` row is asked for, every one is looked at, so an old thing is found by searching or ordering for it.
 */
function readItems(
  services: ArtifactLibraryServices,
  registry: ArtifactKindRegistry,
  needle: string,
  every: boolean,
): { items: ArtifactLibraryItem[]; truncated: boolean; contentPartial: boolean } {
  const { db, identity } = services.runtime;
  const owner = identity.ownerPrincipalId;
  const limit = ARTIFACT_LIBRARY_LIMITS.perSource;
  const searching = needle !== "";
  const all = searching || every;
  /** One row more than is kept, to know whether any were left out. */
  const read = all ? EVERY_ROW : limit + 1;
  const items: ArtifactLibraryItem[] = [];
  let truncated = false;
  const content = contentSearch({ db, dataDir: services.runtime.dataDir, owner, needle });

  /** The newest of a source's rows, or all of them when every one is looked at. */
  const newest = <T>(rows: readonly T[]): readonly T[] => {
    if (all) return rows;
    if (rows.length > limit) truncated = true;
    return rows.slice(0, limit);
  };

  /** `inside` is asked only when the title does not hold the search words, so nothing is read that need not be. */
  const add = (
    kind: ArtifactKindDeclaration | undefined,
    item: { itemId: string; title: string; updatedAt: string; sizeBytes?: number; version?: number; target: ArtifactTarget },
    inside: () => boolean,
  ): void => {
    if (kind === undefined) return;
    const cleaned = stripBidiControls(item.title).trim().slice(0, ARTIFACT_LIBRARY_LIMITS.titleMaxChars);
    const title = cleaned === "" ? item.itemId : cleaned;
    const inTitle = !searching || normaliseIntentText(title).includes(needle);
    if (!inTitle && !inside()) return;
    items.push({ ...item, kindId: kind.id, title, updatedAt: item.updatedAt as Instant, ...(inTitle ? {} : { matched: "content" as const }) });
  };
  const kindOf = (candidate: ArtifactCandidate): ArtifactKindDeclaration | undefined => artifactKindFor(registry.kinds, candidate);

  const names = new Map(listSavedToolNames(db, owner).map((tool) => [tool.toolId, tool.name]));
  for (const tool of newest(listSavedTools(db, owner))) {
    add(
      kindOf({ source: "saved-tool" }),
      {
        itemId: `saved-tool:${tool.toolId}`,
        title: names.get(tool.toolId) ?? tool.toolId,
        updatedAt: tool.updatedAt,
        version: tool.currentVersion,
        target: { source: "saved-tool", toolId: tool.toolId },
      },
      () => content.savedTool(tool.toolId, tool.currentVersion),
    );
  }

  const file = (row: LibraryFileRow, target: ArtifactTarget & { source: "artifact" | "attachment" }): void => {
    add(
      artifactKindForFile(registry, { mimeType: row.mimeType, madeBy: row.madeBy }),
      { itemId: `${target.source}:${row.id}`, title: row.name, updatedAt: row.createdAt, sizeBytes: row.sizeBytes, target },
      () => content.file(target.source, row.id),
    );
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
    const composition = composedDefinitions.includes(widget.definitionId) ? findCompositionByInstance(db, widget.instanceId, owner) : undefined;
    const candidate: ArtifactCandidate = composedDefinitions.includes(widget.definitionId)
      ? { source: "composed", parts: composition?.sections.map((section) => section.definitionRef.id) ?? [] }
      : { source: "widget", definitionId: widget.definitionId };
    add(
      kindOf(candidate),
      {
        itemId: `widget:${widget.instanceId}`,
        title: titleOf(widget.document) ?? widget.definitionId,
        updatedAt: widget.updatedAt,
        target: { source: "widget", conversationId: widget.conversationId, instanceId: widget.instanceId },
      },
      () => content.widget(widget.instanceId, widget.document, composition?.sections),
    );
  }

  return { items, truncated, contentPartial: content.partial() };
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
