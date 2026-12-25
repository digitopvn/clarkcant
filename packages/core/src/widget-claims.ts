import type { PackageGeneration } from "@clarkcant/contracts";
import { allRows, parseJson, type Database } from "@clarkcant/storage";

/**
 * Which installed package a widget id belongs to.
 *
 * A widget instance names its definition by id only, and a frame, an uninstall and a restore all find instances and code
 * by that id. So one installed package holds each id: installing, restoring or rolling back a package is refused while
 * another installed package holds an id it would newly claim. Packages installed before that rule may still share an id;
 * the one installed first owns it.
 */

/** The widget ids of a generation installed before they were recorded on it, read from its files. */
export type LegacyWidgetIds = (generation: PackageGeneration) => readonly string[];

export interface WidgetClaimDeps {
  db: Database;
  nodeId: string;
  legacyWidgetIds?: LegacyWidgetIds;
}

export interface WidgetClaimConflict {
  widgetId: string;
  packageId: string;
  version: string;
}

export function widgetIdsOfGeneration(deps: Pick<WidgetClaimDeps, "legacyWidgetIds">, generation: PackageGeneration): readonly string[] {
  return generation.widgetIds ?? deps.legacyWidgetIds?.(generation) ?? [];
}

/** The active generations on a node, the package installed first ahead of the rest. */
function activeInstallOrder(deps: WidgetClaimDeps, nodeId: string): PackageGeneration[] {
  return allRows<{ document: string }>(
    deps.db,
    `SELECT g.document FROM package_generations g
      WHERE g.node_id = ? AND g.superseded_at IS NULL
      ORDER BY (SELECT MIN(a.activated_at) FROM package_generations a
                 WHERE a.package_id = g.package_id AND a.node_id = g.node_id),
               (SELECT MIN(b.rowid) FROM package_generations b
                 WHERE b.package_id = g.package_id AND b.node_id = g.node_id)`,
    nodeId,
  ).map((row) => parseJson<PackageGeneration>(row.document, "package_generations.document"));
}

/**
 * The widget ids held by installed packages other than these ids, each with its owner.
 *
 * `packageIds` names one package: its id and, for a local package once recorded under its path, that path.
 */
export function widgetIdsHeldElsewhere(
  deps: WidgetClaimDeps,
  packageIds: readonly string[],
  nodeId: string = deps.nodeId,
): ReadonlyMap<string, PackageGeneration> {
  const held = new Map<string, PackageGeneration>();
  for (const generation of activeInstallOrder(deps, nodeId)) {
    if (packageIds.includes(generation.packageId)) continue;
    for (const id of widgetIdsOfGeneration(deps, generation)) if (!held.has(id)) held.set(id, generation);
  }
  return held;
}

/**
 * The first id in `claimed` that another installed package holds and this package's own installed version does not
 * already hold. Ids it already holds are kept: a package installed before the rule can still be updated.
 */
export function conflictingWidgetClaim(
  deps: WidgetClaimDeps,
  input: { packageIds: readonly string[]; claimed: readonly string[]; nodeId?: string },
): WidgetClaimConflict | undefined {
  if (input.claimed.length === 0) return undefined;
  const nodeId = input.nodeId ?? deps.nodeId;
  const own = new Set(
    activeInstallOrder(deps, nodeId)
      .filter((generation) => input.packageIds.includes(generation.packageId))
      .flatMap((generation) => widgetIdsOfGeneration(deps, generation)),
  );
  const elsewhere = widgetIdsHeldElsewhere(deps, input.packageIds, nodeId);
  for (const widgetId of input.claimed) {
    const holder = own.has(widgetId) ? undefined : elsewhere.get(widgetId);
    if (holder !== undefined) return { widgetId, packageId: holder.packageId, version: holder.version };
  }
  return undefined;
}

/** The installed package that owns a widget id, if any installed package declares it. */
export function widgetOwner(deps: WidgetClaimDeps, widgetId: string): PackageGeneration | undefined {
  return widgetIdsHeldElsewhere(deps, []).get(widgetId);
}

/** Why a change was refused for a widget id another installed package holds, and the way forward. */
export function widgetClaimMessage(subject: string, conflict: WidgetClaimConflict): string {
  return `${subject} declares the widget id ${conflict.widgetId}, which ${conflict.packageId}@${conflict.version} already holds; only one installed package can hold a widget id, so uninstall ${conflict.packageId} first`;
}
