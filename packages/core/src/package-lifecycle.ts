import type { PackageGeneration } from "@clarkcant/contracts";
import { allRows, oneRow, parseJson, toJson, transaction } from "@clarkcant/storage";

import type { InstallDeps } from "./install-lifecycle.ts";
import {
  continuedSource,
  instanceOwner,
  mayReceive,
  recordInstanceOwner,
  rememberOwners,
} from "./package-ownership.ts";
import { installedSourceIdentity, sameLineage } from "./package-source-identity.ts";
import {
  conflictingWidgetClaim,
  widgetClaimMessage,
  widgetIdsHeldElsewhere,
  widgetIdsOfGeneration,
  type WidgetClaimConflict,
} from "./widget-claims.ts";

/**
 * Uninstalling, restoring and rolling back a package, as the person asks for them.
 *
 * All three move which generation is active and nothing else. Generations are never deleted — that is what lets an
 * uninstall be undone without fetching anything, and a rollback land on bytes this node already verified — and a
 * widget's stored state and its snapshots are never touched: an uninstalled widget's instances go offline, their
 * history keeps showing its text alternative, and restoring the package brings the same instances back with the
 * same state. Deleting a widget's data is a different action with its own consequences, and none of these is it.
 *
 * An instance names its definition, not the package that shipped it, so the widget ids tie the two together. They
 * come from two places, and both are used: the caller reads the ids the package declares from its files on disk,
 * which is the runtime's to read, and each generation records the ids the package declared when it was installed,
 * which still answer once those files are gone.
 *
 * One installed package holds each widget id (`widget-claims.ts`): an uninstall leaves the instances of ids another
 * installed package holds alone, and a restore or rollback that would newly claim such an id is refused.
 *
 * A package id can also be listed by another author later. What one source's package made, its widgets and their state,
 * and its earlier versions, stays with that source (`package-ownership.ts`), through a folder install in between too.
 */

export type PackageLifecycleRefusal =
  | "NOT_INSTALLED"
  | "ALREADY_INSTALLED"
  | "NOTHING_TO_RESTORE"
  | "NO_PREVIOUS_VERSION"
  | "VERSION_UNAVAILABLE"
  | "WIDGET_ID_TAKEN";

export type PackageLifecycleOutcome =
  | {
      ok: true;
      packageId: string;
      /** The version now active, or undefined after an uninstall. */
      activeVersion: string | undefined;
      /** The version that was active before, or undefined after a restore. */
      previousVersion: string | undefined;
      instancesOffline: number;
      instancesRestored: number;
      /** Widget instances whose stored state was kept, which after these actions is every one that had state. */
      statesKept: number;
    }
  | { ok: false; code: PackageLifecycleRefusal; message: string; /** For `WIDGET_ID_TAKEN`. */ heldBy?: WidgetClaimConflict };

interface GenerationRow {
  generation_id: string;
  version: string;
  digest: string;
  superseded_at: string | null;
  document: string;
}

/**
 * Whether an instance of one of the package's widget ids is this package's. An id the host also provides (a built-in
 * canvas widget) has instances the host made, which are not the package's to take offline.
 */
export type InstanceOwnership = (instance: { definitionId: string; packageDigest: string }) => boolean;

/** Whether a generation's bytes can still be served: the runtime checks the directory still lists them unchanged. */
export type GenerationAvailable = (generation: Pick<PackageGeneration, "packageId" | "version" | "digest">) => boolean;

function active(deps: InstallDeps, packageId: string): GenerationRow | undefined {
  return oneRow<GenerationRow>(
    deps.db,
    `SELECT generation_id, version, digest, superseded_at, document FROM package_generations
      WHERE package_id = ? AND node_id = ? AND superseded_at IS NULL`,
    packageId,
    deps.nodeId,
  );
}

function newestSuperseded(deps: InstallDeps, packageId: string): GenerationRow | undefined {
  return oneRow<GenerationRow>(
    deps.db,
    `SELECT generation_id, version, digest, superseded_at, document FROM package_generations
      WHERE package_id = ? AND node_id = ? AND superseded_at IS NOT NULL
      ORDER BY superseded_at DESC, activated_at DESC LIMIT 1`,
    packageId,
    deps.nodeId,
  );
}

function generationOf(row: GenerationRow): PackageGeneration {
  return parseJson<PackageGeneration>(row.document, "package_generations.document");
}

function sameSource(deps: InstallDeps, a: PackageGeneration, b: PackageGeneration): boolean {
  return sameLineage(installedSourceIdentity(deps, a), installedSourceIdentity(deps, b));
}

/** The most recently replaced other version of the same source as the active one: what a rollback goes back to. */
function rollbackTarget(deps: InstallDeps, packageId: string, current: GenerationRow): GenerationRow | undefined {
  const running = generationOf(current);
  return allRows<GenerationRow>(
    deps.db,
    `SELECT generation_id, version, digest, superseded_at, document FROM package_generations
      WHERE package_id = ? AND node_id = ? AND superseded_at IS NOT NULL AND version <> ?
      ORDER BY superseded_at DESC, activated_at DESC`,
    packageId,
    deps.nodeId,
    current.version,
  ).find((row) => sameSource(deps, running, generationOf(row)));
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/**
 * Instances of these definitions on this node.
 *
 * Matched on the definition id rather than `package_digest`: an instance records the digest of the definition it was
 * created from, which is not the digest of any package generation, so the id is what ties it to the package.
 */
function instancesOf(
  deps: InstallDeps,
  widgetIds: readonly string[],
  ownsInstance?: InstanceOwnership,
): { instance_id: string; lifecycle: string; document: string }[] {
  if (widgetIds.length === 0) return [];
  const rows = allRows<{ instance_id: string; definition_id: string; package_digest: string; lifecycle: string; document: string }>(
    deps.db,
    `SELECT instance_id, definition_id, package_digest, lifecycle, document FROM widget_instances
      WHERE owner_node_id = ? AND definition_id IN (${placeholders(widgetIds.length)})`,
    deps.nodeId,
    ...widgetIds,
  );
  return ownsInstance === undefined
    ? rows
    : rows.filter((row) => ownsInstance({ definitionId: row.definition_id, packageDigest: row.package_digest }));
}

/**
 * The caller's widget ids, plus every id any generation of this package on this node recorded at install.
 *
 * Every generation rather than the active one, for the same reason the caller reads every listed version: an instance
 * created under 1.0 names what 1.0 declared. A generation installed before the ids were recorded is read from its files
 * (`widgetIdsOfGeneration`).
 */
function widgetIdsFor(deps: InstallDeps, packageId: string, fromFiles: readonly string[]): string[] {
  const ids = new Set(fromFiles);
  const rows = allRows<{ document: string }>(
    deps.db,
    "SELECT document FROM package_generations WHERE package_id = ? AND node_id = ?",
    packageId,
    deps.nodeId,
  );
  for (const row of rows) {
    const generation = parseJson<PackageGeneration>(row.document, "package_generations.document");
    for (const id of widgetIdsOfGeneration(deps, generation)) ids.add(id);
  }
  return [...ids];
}

function writeLifecycle(deps: InstallDeps, row: { instance_id: string; document: string }, lifecycle: string): void {
  const document = parseJson<Record<string, unknown>>(row.document, "widget_instances.document");
  deps.db
    .prepare("UPDATE widget_instances SET lifecycle = ?, document = ?, updated_at = ? WHERE instance_id = ?")
    .run(lifecycle, toJson({ ...document, lifecycle }), deps.now(), row.instance_id);
}

/** Take the package's widgets offline, remembering the lifecycle each one had, and count those that moved. */
function takeOffline(
  deps: InstallDeps,
  packageId: string,
  instances: readonly { instance_id: string; lifecycle: string; document: string }[],
  /** The time the uninstalled generation was retired at, which is how the record names it. */
  at: string,
): number {
  let moved = 0;
  for (const row of instances) {
    if (row.lifecycle === "offline") continue;
    deps.db
      .prepare(
        `INSERT INTO package_uninstall_lifecycles (instance_id, package_id, lifecycle_before, recorded_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(instance_id) DO UPDATE SET package_id = excluded.package_id,
           lifecycle_before = excluded.lifecycle_before, recorded_at = excluded.recorded_at`,
      )
      .run(row.instance_id, packageId, row.lifecycle, at);
    writeLifecycle(deps, row, "offline");
    moved += 1;
  }
  return moved;
}

/** The generation an uninstall recorded at this time retired: the newest one superseded by then. */
function uninstalledGeneration(deps: InstallDeps, packageId: string, recordedAt: string): PackageGeneration | undefined {
  const row = oneRow<GenerationRow>(
    deps.db,
    `SELECT generation_id, version, digest, superseded_at, document FROM package_generations
      WHERE package_id = ? AND node_id = ? AND superseded_at IS NOT NULL AND superseded_at <= ?
      ORDER BY superseded_at DESC, rowid DESC LIMIT 1`,
    packageId,
    deps.nodeId,
    recordedAt,
  );
  return row === undefined ? undefined : generationOf(row);
}

/** The package's widget ids whose instances are its own: those no other installed package holds. */
function ownWidgetIds(deps: InstallDeps, packageId: string, fromFiles: readonly string[]): string[] {
  const owners = widgetIdsHeldElsewhere(deps, [packageId]);
  return widgetIdsFor(deps, packageId, fromFiles).filter((id) => !owners.has(id));
}

/**
 * Write down whose the running widgets of a generation are, as an install or a rollback replaces it, so that a later
 * generation of another source is not handed them. Runs inside the caller's transaction.
 */
export function leaveBehind(
  deps: InstallDeps,
  retired: PackageGeneration,
  fromFiles: readonly string[],
  ownsInstance?: InstanceOwnership,
): void {
  const running = instancesOf(deps, ownWidgetIds(deps, retired.packageId, fromFiles), ownsInstance).filter(
    (row) => row.lifecycle !== "offline",
  );
  rememberOwners(deps, { generation: retired, instanceIds: running.map((row) => row.instance_id), at: deps.now() });
}

/**
 * Give a generation that is becoming active what its source may have: the widgets an uninstall or another source's
 * install took offline come back, each to the lifecycle it had then, and widgets of another source go offline until that
 * source is installed again.
 *
 * An instance that was taken offline some other way has no record and stays as it is: this undoes an uninstall or a
 * change of source, not every reason a widget might be offline. Runs inside the caller's transaction, and for Restore
 * before the generation is revived, while the generations the uninstall records name are still retired.
 */
export function handOver(
  deps: InstallDeps,
  target: PackageGeneration,
  fromFiles: readonly string[],
  ownsInstance?: InstanceOwnership,
): { broughtBack: number; heldBack: number } {
  const source = installedSourceIdentity(deps, target);
  const { packageId } = target;
  const at = deps.now();
  const received: string[] = [];
  let broughtBack = 0;
  let heldBack = 0;
  for (const row of instancesOf(deps, ownWidgetIds(deps, packageId, fromFiles), ownsInstance)) {
    const record = oneRow<{ lifecycle_before: string; recorded_at: string }>(
      deps.db,
      "SELECT lifecycle_before, recorded_at FROM package_uninstall_lifecycles WHERE instance_id = ? AND package_id = ?",
      row.instance_id,
      packageId,
    );
    if (record === undefined && row.lifecycle === "offline") continue;
    let owner = instanceOwner(deps, row.instance_id, packageId);
    if (owner === undefined && record !== undefined) {
      const uninstalled = uninstalledGeneration(deps, packageId, record.recorded_at);
      if (uninstalled === undefined) continue;
      owner = continuedSource(deps, uninstalled);
      recordInstanceOwner(deps, { instanceId: row.instance_id, packageId, source: owner, at });
    }
    if (!mayReceive(owner, source)) {
      heldBack += takeOffline(deps, packageId, [row], at);
      continue;
    }
    received.push(row.instance_id);
    if (record === undefined) continue;
    deps.db.prepare("DELETE FROM package_uninstall_lifecycles WHERE instance_id = ?").run(row.instance_id);
    if (row.lifecycle !== "offline") continue;
    writeLifecycle(deps, row, record.lifecycle_before);
    broughtBack += 1;
  }
  rememberOwners(deps, { generation: target, instanceIds: received, at });
  return { broughtBack, heldBack };
}

function statesKept(deps: InstallDeps, instances: readonly { instance_id: string }[]): number {
  if (instances.length === 0) return 0;
  return (
    oneRow<{ n: number }>(
      deps.db,
      `SELECT COUNT(*) AS n FROM widget_state WHERE instance_id IN (${placeholders(instances.length)})`,
      ...instances.map((row) => row.instance_id),
    )?.n ?? 0
  );
}

/** The refusal for making `target` active when it would claim a widget id another installed package holds. */
function claimOf(
  deps: InstallDeps,
  input: { packageId: string; aliases?: readonly string[] },
  target: GenerationRow,
): Extract<PackageLifecycleOutcome, { ok: false }> | undefined {
  const generation = parseJson<PackageGeneration>(target.document, "package_generations.document");
  const conflict = conflictingWidgetClaim(deps, {
    packageIds: [input.packageId, ...(input.aliases ?? [])],
    claimed: widgetIdsOfGeneration(deps, generation),
  });
  return conflict === undefined
    ? undefined
    : {
        ok: false,
        code: "WIDGET_ID_TAKEN",
        message: widgetClaimMessage(`${input.packageId}@${target.version}`, conflict),
        heldBy: conflict,
      };
}

/**
 * What an uninstall of this package took offline and an install would bring back: the widgets, and how many of them
 * have stored state.
 */
export function offlineByUninstall(deps: InstallDeps, packageId: string): { instances: number; statesKept: number } {
  const instances = allRows<{ instance_id: string }>(
    deps.db,
    "SELECT instance_id FROM package_uninstall_lifecycles WHERE package_id = ?",
    packageId,
  );
  return { instances: instances.length, statesKept: statesKept(deps, instances) };
}

/**
 * Uninstall: retire the active generation and take the package's widgets offline.
 *
 * The generation row stays, superseded, so **Restore** can bring back exactly these bytes.
 */
export function uninstallPackage(
  deps: InstallDeps,
  input: {
    packageId: string;
    widgetIds: readonly string[];
    /** Other ids this package is recorded under; see `activateGeneration`. */
    aliases?: readonly string[];
    ownsInstance?: InstanceOwnership;
  },
): PackageLifecycleOutcome {
  return transaction(deps.db, () => {
    const current = active(deps, input.packageId);
    if (current === undefined) {
      return { ok: false as const, code: "NOT_INSTALLED" as const, message: `${input.packageId} is not installed on this node` };
    }
    // Read while this package is still active: of two installed before one package held each id, the earlier owns it.
    const owners = widgetIdsHeldElsewhere(deps, []);
    const own = [input.packageId, ...(input.aliases ?? [])];
    const at = deps.now();
    deps.db
      .prepare("UPDATE package_generations SET superseded_at = ? WHERE generation_id = ?")
      .run(at, current.generation_id);
    const widgetIds = widgetIdsFor(deps, input.packageId, input.widgetIds).filter((id) => {
      const owner = owners.get(id);
      return owner === undefined || own.includes(owner.packageId);
    });
    const instances = instancesOf(deps, widgetIds, input.ownsInstance);
    rememberOwners(deps, {
      generation: generationOf(current),
      instanceIds: instances.filter((row) => row.lifecycle !== "offline").map((row) => row.instance_id),
      at,
    });
    const offline = takeOffline(deps, input.packageId, instances, at);
    return {
      ok: true as const,
      packageId: input.packageId,
      activeVersion: undefined,
      previousVersion: current.version,
      instancesOffline: offline,
      instancesRestored: 0,
      statesKept: statesKept(deps, instances),
    };
  });
}

/**
 * Restore: reactivate the generation that was uninstalled most recently, and bring its widgets back.
 *
 * Refused when something is already active — restoring over an installed package would be a rollback in disguise —
 * and when the bytes are no longer available, since reactivating a generation nothing can serve would say "installed"
 * about a package that cannot run.
 */
export function restorePackage(
  deps: InstallDeps,
  input: {
    packageId: string;
    widgetIds: readonly string[];
    aliases?: readonly string[];
    available: GenerationAvailable;
    ownsInstance?: InstanceOwnership;
  },
): PackageLifecycleOutcome {
  return transaction(deps.db, () => {
    const current = active(deps, input.packageId);
    if (current !== undefined) {
      return {
        ok: false as const,
        code: "ALREADY_INSTALLED" as const,
        message: `${input.packageId}@${current.version} is installed; there is nothing to restore`,
      };
    }
    const target = newestSuperseded(deps, input.packageId);
    if (target === undefined) {
      return {
        ok: false as const,
        code: "NOTHING_TO_RESTORE" as const,
        message: `${input.packageId} was never installed on this node`,
      };
    }
    if (!input.available({ packageId: input.packageId, version: target.version, digest: target.digest })) {
      return {
        ok: false as const,
        code: "VERSION_UNAVAILABLE" as const,
        message: `${input.packageId}@${target.version} is no longer listed with the digest this node installed, so it cannot be restored from here; install it again from the marketplace`,
      };
    }
    const taken = claimOf(deps, input, target);
    if (taken !== undefined) return taken;
    const widgetIds = widgetIdsFor(deps, input.packageId, input.widgetIds);
    const moved = handOver(deps, generationOf(target), input.widgetIds, input.ownsInstance);
    deps.db.prepare("UPDATE package_generations SET superseded_at = NULL WHERE generation_id = ?").run(target.generation_id);
    return {
      ok: true as const,
      packageId: input.packageId,
      activeVersion: target.version,
      previousVersion: undefined,
      instancesOffline: moved.heldBack,
      instancesRestored: moved.broughtBack,
      statesKept: statesKept(deps, instancesOf(deps, widgetIds)),
    };
  });
}

/**
 * Roll back: make the most recently replaced *other* version of the same source active again.
 *
 * Only code moves. A widget's stored state stays at whatever version it was migrated to; if that is newer than the
 * restored definition understands, the widget opens read-only and says so, because there is no migration down.
 */
export function rollbackPackage(
  deps: InstallDeps,
  input: {
    packageId: string;
    widgetIds?: readonly string[];
    aliases?: readonly string[];
    available: GenerationAvailable;
    ownsInstance?: InstanceOwnership;
  },
): PackageLifecycleOutcome {
  return transaction(deps.db, () => {
    const current = active(deps, input.packageId);
    if (current === undefined) {
      return { ok: false as const, code: "NOT_INSTALLED" as const, message: `${input.packageId} is not installed on this node` };
    }
    const target = rollbackTarget(deps, input.packageId, current);
    if (target === undefined) {
      return {
        ok: false as const,
        code: "NO_PREVIOUS_VERSION" as const,
        message: `no other version of ${input.packageId} was ever active on this node`,
      };
    }
    if (!input.available({ packageId: input.packageId, version: target.version, digest: target.digest })) {
      return {
        ok: false as const,
        code: "VERSION_UNAVAILABLE" as const,
        message: `${input.packageId}@${target.version} is no longer listed with the digest this node installed, so it cannot be rolled back to`,
      };
    }
    const taken = claimOf(deps, input, target);
    if (taken !== undefined) return taken;
    // A folder rolls back to whatever ran before it, so the version revived may be of another source than the widgets.
    leaveBehind(deps, generationOf(current), input.widgetIds ?? [], input.ownsInstance);
    const moved = handOver(deps, generationOf(target), input.widgetIds ?? [], input.ownsInstance);
    // The partial unique index allows one active generation per package and node: retire first, then revive.
    deps.db
      .prepare("UPDATE package_generations SET superseded_at = ? WHERE generation_id = ?")
      .run(deps.now(), current.generation_id);
    deps.db.prepare("UPDATE package_generations SET superseded_at = NULL WHERE generation_id = ?").run(target.generation_id);
    return {
      ok: true as const,
      packageId: input.packageId,
      activeVersion: target.version,
      previousVersion: current.version,
      instancesOffline: moved.heldBack,
      instancesRestored: moved.broughtBack,
      statesKept: 0,
    };
  });
}

/** The version a rollback would make active, if there is one. */
export function previousPackageVersion(deps: InstallDeps, packageId: string): string | undefined {
  const current = active(deps, packageId);
  if (current === undefined) return undefined;
  return rollbackTarget(deps, packageId, current)?.version;
}

export interface RestorablePackageView {
  packageId: string;
  version: string;
  digest: string;
  uninstalledAt: string;
}

/** Packages that were installed here, are not now, and could be restored without fetching anything. */
export function listRestorablePackages(deps: InstallDeps): RestorablePackageView[] {
  const rows = allRows<{ package_id: string; version: string; digest: string; superseded_at: string }>(
    deps.db,
    `SELECT g.package_id, g.version, g.digest, g.superseded_at FROM package_generations g
      WHERE g.node_id = ? AND g.superseded_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM package_generations a
                         WHERE a.package_id = g.package_id AND a.node_id = g.node_id AND a.superseded_at IS NULL)
        AND g.superseded_at = (SELECT MAX(b.superseded_at) FROM package_generations b
                                WHERE b.package_id = g.package_id AND b.node_id = g.node_id)
      ORDER BY g.package_id`,
    deps.nodeId,
  );
  return rows.map((row) => ({
    packageId: row.package_id,
    version: row.version,
    digest: row.digest,
    uninstalledAt: row.superseded_at,
  }));
}

/** The `packageId@version` of every generation active on this node, for preferring the running code over a listing. */
export function activePackageVersions(deps: Pick<InstallDeps, "db" | "nodeId">): ReadonlySet<string> {
  const rows = allRows<{ package_id: string; version: string }>(
    deps.db,
    "SELECT package_id, version FROM package_generations WHERE node_id = ? AND superseded_at IS NULL",
    deps.nodeId,
  );
  return new Set(rows.map((row) => `${row.package_id}@${row.version}`));
}

/** Every active generation on this node, as recorded: what is running now, with what it was granted. */
export function activeGenerations(deps: Pick<InstallDeps, "db" | "nodeId">): PackageGeneration[] {
  return allRows<{ document: string }>(
    deps.db,
    "SELECT document FROM package_generations WHERE node_id = ? AND superseded_at IS NULL ORDER BY package_id",
    deps.nodeId,
  ).map((row) => parseJson<PackageGeneration>(row.document, "package_generations.document"));
}
