import { existsSync } from "node:fs";
import { join } from "node:path";

import { nowInstant, type TurnOrigin } from "@clarkcant/contracts";
import {
  BUNDLED_DIRECTORY_SOURCE,
  BUNDLED_PACKAGES,
  activeGeneration,
  bundledPackagesRoot,
  cachedLocalSnapshotPath,
  listRestorablePackages,
  offlineByUninstall,
  originOf,
  packageGenerations,
  readDirectory,
  type InstallDeps,
} from "@clarkcant/core";
import { oneRow } from "@clarkcant/storage";

import { INSTALL_APPROVAL_STREAM, installPackage, type PackageInstallDeps } from "./package-install.ts";
import type { PackageChangeOutcome } from "./package-lifecycle.ts";

/**
 * The packages that ship with the app, on this node.
 *
 * A node installs each one once, through the same install path and execution policy as any other listing, and keeps it
 * at the app's copy afterwards. What the person did with it stands: a package they removed is never installed again on
 * its own, and one they installed from another source is left alone. Nothing here grants anything: a shipped package
 * that asks for anything beyond its own frame is not listed at all (`beyondItsSandbox`).
 */

export type BundledOutcome =
  | "installed"
  | "updated"
  | "current"
  /** The person removed it, so it stays removed. */
  | "removed"
  /** What runs was installed from another source, which is the person's choice. */
  | "another-source"
  /** The app's copy is not what the directory lists for this id: another source owns it, or the folder was refused. */
  | "not-listed"
  /** The policy asks, and the question is in the inbox. */
  | "asked"
  /** The person said no to the question. */
  | "declined"
  | "refused";

export interface BundledReport {
  packageId: string;
  outcome: BundledOutcome;
  message?: string;
}

function installDeps(deps: PackageInstallDeps): InstallDeps {
  return { db: deps.runtime.db, nodeId: deps.runtime.identity.nodeId, now: nowInstant, newId: deps.conductor.newId };
}

/** The app's listing of `packageId`, when the directory's listing for that id is the app's. */
function bundledListing(deps: PackageInstallDeps, packageId: string) {
  const index = readDirectory({ env: process.env, dataDir: deps.runtime.dataDir });
  if (index.kind !== "configured") return undefined;
  return index.entries.find(
    (entry) => entry.packageId === packageId && originOf(index, entry)?.id === BUNDLED_DIRECTORY_SOURCE.id,
  );
}

/**
 * Whether the person answered no to installing a built-in: at all, when none of it is installed; or to these files, when
 * the question was about an update.
 */
function declined(deps: PackageInstallDeps, packageId: string, updateDigest: string | undefined): boolean {
  return (
    oneRow<{ one: number }>(
      deps.runtime.db,
      `SELECT 1 AS one FROM events asked
         JOIN events answered ON answered.source_node_id = asked.source_node_id AND answered.stream = asked.stream
          AND json_extract(answered.document, '$.approvalId') = json_extract(asked.document, '$.approvalId')
        WHERE asked.source_node_id = ? AND asked.stream = ?
          AND json_extract(asked.document, '$.result') = 'asked'
          AND json_extract(asked.document, '$.sourceId') = ?
          AND json_extract(asked.document, '$.packageId') = ?
          AND (? IS NULL OR json_extract(asked.document, '$.digest') = ?)
          AND json_extract(answered.document, '$.result') = 'denied'
        LIMIT 1`,
      deps.runtime.identity.nodeId,
      INSTALL_APPROVAL_STREAM,
      BUNDLED_DIRECTORY_SOURCE.id,
      packageId,
      updateDigest ?? null,
      updateDigest ?? null,
    ) !== undefined
  );
}

async function syncOne(deps: PackageInstallDeps, packageId: string): Promise<BundledReport> {
  const listed = bundledListing(deps, packageId);
  if (listed === undefined) return { packageId, outcome: "not-listed" };

  const core = installDeps(deps);
  const active = activeGeneration(core, packageId, core.nodeId);
  if (active === undefined) {
    // Generations are never deleted, so one with none active is a package somebody removed.
    if (packageGenerations(core, packageId).length > 0) return { packageId, outcome: "removed" };
  } else {
    if (active.directorySource?.id !== BUNDLED_DIRECTORY_SOURCE.id) return { packageId, outcome: "another-source" };
    const copy =
      active.snapshotDigest === undefined
        ? undefined
        : cachedLocalSnapshotPath(join(deps.runtime.dataDir, "package-cache"), active.snapshotDigest);
    // The same files, and the node's copy of them is still there.
    if (active.digest === listed.digest && active.version === listed.version && copy !== undefined && existsSync(copy)) {
      return { packageId, outcome: "current" };
    }
  }
  if (declined(deps, packageId, active === undefined ? undefined : listed.digest)) return { packageId, outcome: "declined" };

  const outcome = await installPackage(
    deps,
    { packageId, version: listed.version, sourceId: BUNDLED_DIRECTORY_SOURCE.id, contentDigest: listed.digest },
    // Nobody asked for this one by name, so it is the app's own step, and a mode that asks about every effect asks.
    { intent: { kind: "system" } },
  );
  if (outcome.kind === "installed") return { packageId, outcome: active === undefined ? "installed" : "updated" };
  if (outcome.kind === "approval-required") return { packageId, outcome: "asked" };
  return { packageId, outcome: "refused", message: outcome.message };
}

/**
 * Install what the app ships and this node has never had, and bring what it installed up to the app's copy. Widget
 * instances and their state are not touched by either. Never throws: one package's failure does not stop the others.
 */
export async function syncBundledPackages(deps: PackageInstallDeps): Promise<BundledReport[]> {
  if (bundledPackagesRoot(process.env) === undefined) return [];
  const reports: BundledReport[] = [];
  for (const { packageId } of BUNDLED_PACKAGES) {
    try {
      reports.push(await syncOne(deps, packageId));
    } catch (cause) {
      reports.push({ packageId, outcome: "refused", message: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  return reports;
}

/** What a sync changed or could not do, as log lines. Nothing to say when everything was already as it should be. */
export function bundledReportLines(reports: readonly BundledReport[]): string[] {
  const said: Partial<Record<BundledOutcome, string>> = {
    installed: "installed",
    updated: "updated to the copy this version ships",
    asked: "waiting for your approval in the inbox",
    refused: "not installed",
  };
  return reports.flatMap(({ packageId, outcome, message }) => {
    const words = said[outcome];
    return words === undefined ? [] : [`built-in ${packageId}: ${words}${message === undefined ? "" : ` — ${message}`}`];
  });
}

/**
 * Restore for a built-in whose app copy changed since it was removed. Its old files are not listed any more, so restoring
 * it means installing the copy the app ships now; its widgets come back with their state, as after any reinstall.
 *
 * Undefined when the removed package is not a built-in the app still ships.
 */
export async function restoreBundledCopy(
  deps: PackageInstallDeps,
  input: { packageId: string; origin?: TurnOrigin },
): Promise<PackageChangeOutcome | undefined> {
  const { packageId } = input;
  const core = installDeps(deps);
  const removed = listRestorablePackages(core).find((entry) => entry.packageId === packageId);
  if (removed === undefined) return undefined;
  const fromTheApp = packageGenerations(core, packageId).some(
    (generation) => generation.digest === removed.digest && generation.directorySource?.id === BUNDLED_DIRECTORY_SOURCE.id,
  );
  const listed = fromTheApp ? bundledListing(deps, packageId) : undefined;
  if (listed === undefined) return undefined;

  const before = offlineByUninstall(core, packageId);
  const outcome = await installPackage(
    deps,
    { packageId, version: listed.version, sourceId: BUNDLED_DIRECTORY_SOURCE.id, contentDigest: listed.digest },
    // The person asked to have it back.
    { intent: input.origin === undefined ? { kind: "interactive" } : { kind: "interactive", origin: input.origin } },
  );
  if (outcome.kind === "approval-required") {
    return {
      kind: "refused",
      status: 409,
      code: "CONFIRMATION_REQUIRED",
      message: `${outcome.message}; approve installing ${packageId} in the inbox to have it back`,
    };
  }
  if (outcome.kind === "refused") {
    return {
      kind: "refused",
      status: outcome.status,
      code: outcome.code === "POLICY_REFUSED" ? "POLICY_REFUSED" : "VERSION_UNAVAILABLE",
      message: outcome.message,
    };
  }
  return {
    kind: "changed",
    action: "restore",
    packageId,
    activeVersion: listed.version,
    previousVersion: undefined,
    instancesOffline: 0,
    instancesRestored: before.instances - offlineByUninstall(core, packageId).instances,
    statesKept: before.statesKept,
    restartNeeded: false,
  };
}
