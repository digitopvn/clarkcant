import { join } from "node:path";

import {
  ARTIFACT_LIBRARY_LIMITS,
  artifactKindFor,
  nowInstant,
  stripBidiControls,
  type ArtifactCandidate,
  type ArtifactKindDeclaration,
  type ArtifactLibraryItem,
  type ArtifactLibraryKind,
  type ArtifactLibraryQuery,
  type ArtifactLibraryResponse,
  type ArtifactTarget,
  type Instant,
} from "@clarkcant/contracts";
import {
  artifactKindRegistry,
  installedArtifactKinds,
  listInstalledPackages,
  normaliseIntentText,
  readDirectory,
  resolveLocalSource,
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
  const found = readItems(services, registry.kinds);

  const needle = normaliseIntentText(query.q ?? "");
  const matching = needle === "" ? found.items : found.items.filter((item) => normaliseIntentText(item.title).includes(needle));
  const counts = new Map<string, number>();
  for (const item of matching) counts.set(item.kindId, (counts.get(item.kindId) ?? 0) + 1);
  const chosen = (query.kind === undefined ? matching : matching.filter((item) => item.kindId === query.kind)).sort(
    (left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.itemId.localeCompare(right.itemId),
  );

  return {
    kinds: registry.kinds.map((kind) => kindView(services, kind, counts.get(kind.id) ?? 0)),
    items: chosen.slice(0, ARTIFACT_LIBRARY_LIMITS.items),
    total: matching.length,
    truncated: found.truncated || chosen.length > ARTIFACT_LIBRARY_LIMITS.items,
    problems: [...fromPackages.problems, ...registry.problems],
  };
}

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
  problems: { packageId: string; message: string }[];
} {
  const { db, identity, dataDir } = services.runtime;
  const installed = listInstalledPackages({ db, nodeId: identity.nodeId, now: nowInstant, newId: services.conductor.newId });
  const index = installed.length === 0 ? undefined : readDirectory({ env: process.env, dataDir });
  const kinds: PackageArtifactKind[] = [];
  const problems: { packageId: string; message: string }[] = [];
  if (index?.kind !== "configured") return { kinds, problems };

  const cacheRoot = join(dataDir, "package-cache");
  for (const pkg of installed) {
    const listed = entryFor(index.entries, pkg);
    // A package whose files cannot be located or read is already reported by the widget and theme listings.
    if (listed === undefined) continue;
    const read = installedArtifactKinds({ source: resolveLocalSource(listed, cacheRoot, pkg), skippedAtInstall: pkg.skippedFacets });
    if (!read.ok) continue;
    kinds.push(...read.kinds.map((declaration) => ({ packageId: listed.packageId, declaration })));
    problems.push(...read.problems.map((message) => ({ packageId: listed.packageId, message })));
  }
  return { kinds, problems };
}

function readItems(
  services: ArtifactLibraryServices,
  kinds: readonly ArtifactKindDeclaration[],
): { items: ArtifactLibraryItem[]; truncated: boolean } {
  const { db, identity } = services.runtime;
  const owner = identity.ownerPrincipalId;
  const limit = ARTIFACT_LIBRARY_LIMITS.perSource;
  const items: ArtifactLibraryItem[] = [];
  let truncated = false;

  const add = (
    candidate: ArtifactCandidate,
    item: { itemId: string; title: string; updatedAt: string; sizeBytes?: number; version?: number; target: ArtifactTarget },
  ): void => {
    const kind = artifactKindFor(kinds, candidate);
    if (kind === undefined) return;
    const title = stripBidiControls(item.title).trim().slice(0, ARTIFACT_LIBRARY_LIMITS.titleMaxChars);
    items.push({ ...item, kindId: kind.id, title: title === "" ? item.itemId : title, updatedAt: item.updatedAt as Instant });
  };

  const tools = listSavedTools(db, owner);
  if (tools.length > limit) truncated = true;
  const names = new Map(listSavedToolNames(db, owner).map((tool) => [tool.toolId, tool.name]));
  for (const tool of tools.slice(0, limit)) {
    add(
      { source: "saved-tool" },
      {
        itemId: `saved-tool:${tool.toolId}`,
        title: names.get(tool.toolId) ?? tool.toolId,
        updatedAt: tool.updatedAt,
        version: tool.currentVersion,
        target: { source: "saved-tool", toolId: tool.toolId },
      },
    );
  }

  const file = (row: LibraryFileRow, target: ArtifactTarget): void => {
    add(
      { source: "file", mimeType: row.mimeType },
      { itemId: `${target.source}:${row.id}`, title: row.name, updatedAt: row.createdAt, sizeBytes: row.sizeBytes, target },
    );
  };
  // The widgets listed below; the files their saved state holds are their content, not items of their own.
  const definitionIds = [...new Set(kinds.flatMap((kind) => kind.recognise.flatMap((rule) => (rule.type === "widget" ? rule.definitionIds : []))))];
  const artifacts = listFinalizedArtifacts(db, owner, limit + 1, definitionIds);
  if (artifacts.length > limit) truncated = true;
  for (const row of artifacts.slice(0, limit)) {
    file(row, {
      source: "artifact",
      artifactId: row.id,
      mimeType: row.mimeType,
      ...(row.conversationId === undefined ? {} : { conversationId: row.conversationId }),
    });
  }
  const attachments = listSentAttachments(db, owner, limit + 1);
  if (attachments.length > limit) truncated = true;
  for (const row of attachments.slice(0, limit)) {
    if (row.conversationId === undefined) continue;
    file(row, { source: "attachment", attachmentId: row.id, mimeType: row.mimeType, conversationId: row.conversationId });
  }

  // Composed surfaces are read on their own, and only when a kind asks, so they never crowd out placed widgets.
  const composedDefinitions = kinds.some((kind) => kind.recognise.some((rule) => rule.type === "composed"))
    ? CONTAINER_DEFINITION_IDS
    : [];
  const placed = listHeldWidgetInstances(db, owner, definitionIds, limit + 1);
  const composed = listHeldWidgetInstances(db, owner, composedDefinitions, limit + 1);
  if (placed.length > limit || composed.length > limit) truncated = true;
  for (const widget of [...placed.slice(0, limit), ...composed.slice(0, limit)]) {
    const candidate: ArtifactCandidate = composedDefinitions.includes(widget.definitionId)
      ? {
          source: "composed",
          parts: findCompositionByInstance(db, widget.instanceId, owner)?.sections.map((section) => section.definitionRef.id) ?? [],
        }
      : { source: "widget", definitionId: widget.definitionId };
    add(
      candidate,
      {
        itemId: `widget:${widget.instanceId}`,
        title: titleOf(widget.document) ?? widget.definitionId,
        updatedAt: widget.updatedAt,
        target: { source: "widget", conversationId: widget.conversationId, instanceId: widget.instanceId },
      },
    );
  }

  return { items, truncated };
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
