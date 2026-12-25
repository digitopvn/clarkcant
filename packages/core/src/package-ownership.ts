import type { Instant, PackageGeneration } from "@clarkcant/contracts";
import {
  allRows,
  type Database,
  deleteKeptPackageConnection,
  deleteKeptPackageSecret,
  getPackageConnection,
  getPackageInstanceSource,
  getPackageSecretSource,
  getSecretMetadata,
  giveKeptPackageSecret,
  inTransaction,
  keepPackageConnection,
  keepPackageSecret,
  keptPackageConnectionSources,
  listKeptPackageSecrets,
  oneRow,
  packageConnectionsOf,
  packagesWithKeptSecret,
  parseJson,
  putPackageInstanceSource,
  putPackageSecretSource,
  restoreKeptPackageConnection,
  secretsNamingConsumer,
  setPackageConnectionSource,
  type StoredConnection,
  storedSecretNames,
  transaction,
} from "@clarkcant/storage";

import {
  installedSourceIdentity,
  installedSourceIdentitySchema,
  knownSource,
  sameLineage,
  type InstalledSourceIdentity,
} from "./package-source-identity.ts";

/**
 * Whose what a package keeps is: its widgets and their state, the secrets stored for it, its account connection.
 *
 * All of these are kept under the package id, and another author can list that id later. So each also says which npm
 * package, git repository or folder it was given to, and only that source is handed it (`sameLineage`). A folder is the
 * person's own choice of files: it is handed whatever is there, what it makes or stores while it continues a published
 * package stays that package's, and what only folder installs have had goes to the first npm package or repository that
 * takes it over, and is that one's alone from then on. Nothing is removed for belonging to another source; it waits for
 * its own to be installed again.
 *
 * A service's private folder follows the same rule in the runtime (`service-data.ts`).
 */

export interface OwnershipDeps {
  db: Database;
  nodeId: string;
}

/** The consumer a package's secret must list for the host to use it on the package's behalf. */
export function packageConsumer(packageId: string): string {
  return `package:${packageId}`;
}

const PACKAGE_CONSUMER_PREFIX = packageConsumer("");

/** Every generation this package ever had on this node, in the order they were first activated. */
export function packageGenerations(deps: OwnershipDeps, packageId: string): PackageGeneration[] {
  return allRows<{ document: string }>(
    deps.db,
    "SELECT document FROM package_generations WHERE package_id = ? AND node_id = ? ORDER BY rowid",
    packageId,
    deps.nodeId,
  ).map((row) => parseJson<PackageGeneration>(row.document, "package_generations.document"));
}

/** The source a generation carries on: its own, or for a folder the published one installed before it, when there is one. */
export function continuedSource(deps: OwnershipDeps, generation: PackageGeneration): InstalledSourceIdentity {
  const own = installedSourceIdentity(deps, generation);
  if (own.kind !== "local") return own;
  const history = packageGenerations(deps, generation.packageId);
  const at = history.findIndex((candidate) => candidate.generationId === generation.generationId);
  for (const earlier of history.slice(0, Math.max(0, at)).reverse()) {
    const identity = installedSourceIdentity(deps, earlier);
    if (identity.kind !== "local") return identity;
  }
  return own;
}

/** The generation running under this id, or else the one retired last. */
function latestGeneration(deps: OwnershipDeps, packageId: string): PackageGeneration | undefined {
  const row = oneRow<{ document: string }>(
    deps.db,
    `SELECT document FROM package_generations WHERE package_id = ? AND node_id = ?
      ORDER BY superseded_at IS NULL DESC, superseded_at DESC, rowid DESC LIMIT 1`,
    packageId,
    deps.nodeId,
  );
  return row === undefined ? undefined : parseJson<PackageGeneration>(row.document, "package_generations.document");
}

/** The source of what runs under this id, or ran last: who would be handed something now. */
export function currentPackageSource(deps: OwnershipDeps, packageId: string): InstalledSourceIdentity | undefined {
  const latest = latestGeneration(deps, packageId);
  return latest === undefined ? undefined : installedSourceIdentity(deps, latest);
}

/** Whose a thing stored for this id now is; undefined when nothing was ever installed under it. */
export function storingSource(deps: OwnershipDeps, packageId: string): InstalledSourceIdentity | undefined {
  const latest = latestGeneration(deps, packageId);
  return latest === undefined ? undefined : continuedSource(deps, latest);
}

/**
 * Whose a thing stored at `at` was, for one stored before that was written down: the source installed then, or the first
 * one installed after it when it was stored ahead of any install. What only folder installs had by then went to the first
 * published source installed after them.
 */
function sourceAt(deps: OwnershipDeps, packageId: string, at: string): InstalledSourceIdentity | undefined {
  const history = packageGenerations(deps, packageId);
  const then = history.filter((generation) => generation.activatedAt <= at).at(-1) ?? history[0];
  if (then === undefined) return undefined;
  const source = continuedSource(deps, then);
  if (source.kind !== "local") return source;
  for (const later of history.slice(history.indexOf(then) + 1)) {
    const identity = installedSourceIdentity(deps, later);
    if (identity.kind !== "local") return identity;
  }
  return source;
}

/** Whether what belongs to `owner` is handed to `source`. An unknown side of either is nothing to hold it back for. */
export function mayReceive(owner: InstalledSourceIdentity | undefined, source: InstalledSourceIdentity | undefined): boolean {
  return owner === undefined || source === undefined || sameLineage(owner, source);
}

/** Whether two recorded owners are one: unlike `sameLineage`, a folder is not the same owner as a published source. */
function sameOwner(a: InstalledSourceIdentity, b: InstalledSourceIdentity): boolean {
  if (a.kind === "local" || b.kind === "local") return a.kind === b.kind;
  return sameLineage(a, b);
}

/** A source as stored. One that cannot be read says nobody knows, so no published source is handed what it names. */
function readSource(deps: OwnershipDeps, text: string): InstalledSourceIdentity {
  try {
    const parsed = installedSourceIdentitySchema.safeParse(JSON.parse(text));
    if (parsed.success) return knownSource(deps, parsed.data);
  } catch {
    // Not JSON: the same as a source of the wrong shape.
  }
  return { kind: "unknown" };
}

/* ---- widgets ------------------------------------------------------ */

/** Whose a widget instance of this package is, as far as it was written down. */
export function instanceOwner(deps: OwnershipDeps, instanceId: string, packageId: string): InstalledSourceIdentity | undefined {
  const row = getPackageInstanceSource(deps.db, instanceId);
  return row === undefined || row.packageId !== packageId ? undefined : readSource(deps, row.source);
}

export function recordInstanceOwner(
  deps: OwnershipDeps,
  input: { instanceId: string; packageId: string; source: InstalledSourceIdentity; at: Instant },
): void {
  putPackageInstanceSource(deps.db, { ...input, source: JSON.stringify(input.source) });
}

/**
 * Write down whose what this generation has is, as it starts or stops running: the widgets named, and, when it carries
 * on a published source, what until now only folder installs had.
 */
export function rememberOwners(
  deps: OwnershipDeps,
  input: { generation: PackageGeneration; instanceIds: readonly string[]; at: Instant },
): void {
  const { packageId } = input.generation;
  const source = continuedSource(deps, input.generation);
  for (const instanceId of input.instanceIds) {
    const owner = instanceOwner(deps, instanceId, packageId);
    if (owner === undefined || (owner.kind === "local" && source.kind !== "local")) {
      recordInstanceOwner(deps, { instanceId, packageId, source, at: input.at });
    }
  }
  if (source.kind === "local") return;
  for (const { principalId, name } of secretsNamingConsumer(deps.db, packageConsumer(packageId))) {
    const metadata = getSecretMetadata(deps.db, principalId, name);
    if (metadata === undefined) continue;
    if (secretOwner(deps, { principalId, name, packageId, updatedAt: metadata.updatedAt })?.kind !== "local") continue;
    putPackageSecretSource(deps.db, { principalId, name, packageId, source: JSON.stringify(source), valueUpdatedAt: metadata.updatedAt });
  }
  // A value set aside while only folder installs had it is taken over too, or every later source would be handed it.
  // It can be under a name that now lists only someone else, so every stored name is looked at.
  for (const { principalId, name } of storedSecretNames(deps.db)) {
    for (const kept of listKeptPackageSecrets(deps.db, principalId, name, packageId)) {
      if (readSource(deps, kept.source).kind !== "local") continue;
      giveKeptPackageSecret(deps.db, { principalId, name, packageId, from: kept.source, to: JSON.stringify(source) });
    }
  }
  for (const connection of packageConnectionsOf(deps.db, packageId)) {
    if (connectionOwner(deps, connection)?.kind !== "local") continue;
    setPackageConnectionSource(deps.db, connection.connectionRef, JSON.stringify(source));
  }
}

/* ---- secrets ------------------------------------------------------ */

/** Whose the value stored under a name now is, for one package that consumes it. */
function secretOwner(
  deps: OwnershipDeps,
  input: { principalId: string; name: string; packageId: string; updatedAt: string },
): InstalledSourceIdentity | undefined {
  const row = getPackageSecretSource(deps.db, input.principalId, input.name, input.packageId);
  if (row !== undefined && row.valueUpdatedAt === input.updatedAt) return readSource(deps, row.source);
  return sourceAt(deps, input.packageId, input.updatedAt);
}

export type PackageSecretChoice =
  /** The value stored under the name is this package source's. */
  | { use: "live" }
  /** Another source's value took the name; this one's was kept and is still its own. `source` names the kept row. */
  | { use: "kept"; source: string; injectionPolicy: string }
  /** `otherSource` when there is a value for this package id, and it belongs to another source. */
  | { use: "none"; otherSource: boolean };

/** Which value of a secret the installed package is handed. Names and records only, never a value. */
export function choosePackageSecret(
  deps: OwnershipDeps,
  input: { principalId: string; packageId: string; name: string },
): PackageSecretChoice {
  const metadata = getSecretMetadata(deps.db, input.principalId, input.name);
  const source = currentPackageSource(deps, input.packageId);
  const live = metadata?.allowedConsumers.includes(packageConsumer(input.packageId)) === true ? metadata : undefined;
  if (live !== undefined && mayReceive(secretOwner(deps, { ...input, updatedAt: live.updatedAt }), source)) return { use: "live" };
  const kept = listKeptPackageSecrets(deps.db, input.principalId, input.name, input.packageId);
  const usable = kept
    .map((entry) => ({ ...entry, owner: readSource(deps, entry.source) }))
    .filter((entry) => mayReceive(entry.owner, source));
  // The publisher's own before one that only folder installs had.
  const found = usable.find((entry) => entry.owner.kind !== "local") ?? usable[0];
  if (found !== undefined) return { use: "kept", source: found.source, injectionPolicy: found.injectionPolicy };
  return { use: "none", otherSource: live !== undefined || kept.length > 0 };
}

/**
 * Who a value being stored under `name` is for. A store that names nobody is the person entering that key again, so it
 * stays the key of each package that uses a value under the name as installed now: the newest value they typed is the one
 * sent. A package whose installed source the earlier value was not for is left out, and is asked for its own. A package
 * with a value set aside, under a name since stored for something else, goes on with its own.
 */
export function storingConsumers(
  deps: OwnershipDeps,
  input: { principalId: string; name: string; consumers: readonly string[] },
): string[] {
  const { principalId, name, consumers } = input;
  if (consumers.length > 0) return [...consumers];
  const before = getSecretMetadata(deps.db, principalId, name)?.allowedConsumers ?? [];
  const others = before.filter((consumer) => !consumer.startsWith(PACKAGE_CONSUMER_PREFIX));
  const named = before
    .filter((consumer) => consumer.startsWith(PACKAGE_CONSUMER_PREFIX))
    .map((consumer) => consumer.slice(PACKAGE_CONSUMER_PREFIX.length));
  const setAside = others.length === 0 ? packagesWithKeptSecret(deps.db, principalId, name) : [];
  const using = [...new Set([...named, ...setAside])].filter(
    (packageId) => choosePackageSecret(deps, { principalId, packageId, name }).use !== "none",
  );
  return using.length === 0 ? [] : [...others, ...using.map(packageConsumer)];
}

/**
 * Before a value is stored under a name: keep what it would replace that belongs to another source of a package, so
 * that source finds it again. A new value from the same source replaces its own, as typing a key again should.
 */
export function keepReplacedPackageSecrets(
  deps: OwnershipDeps,
  input: { principalId: string; name: string; consumers: readonly string[]; at: Instant },
): void {
  const before = getSecretMetadata(deps.db, input.principalId, input.name);
  if (before === undefined || before.backend !== "node-store") return;
  for (const consumer of before.allowedConsumers) {
    if (!consumer.startsWith(PACKAGE_CONSUMER_PREFIX)) continue;
    const packageId = consumer.slice(PACKAGE_CONSUMER_PREFIX.length);
    const { principalId, name } = input;
    const owner = secretOwner(deps, { principalId, name, packageId, updatedAt: before.updatedAt });
    if (owner === undefined) continue;
    const next = input.consumers.includes(consumer) ? storingSource(deps, packageId) : undefined;
    if (next !== undefined && (owner.kind === "local" || sameOwner(owner, next))) continue;
    keepPackageSecret(deps.db, {
      principalId,
      name,
      credentialName: before.backendRef,
      packageId,
      source: JSON.stringify(owner),
      injectionPolicy: before.injectionPolicy,
      at: input.at,
    });
  }
}

/** After a value is stored: write down whose it is, and drop the same source's kept value, which it supersedes. */
export function recordPackageSecrets(deps: OwnershipDeps, input: { principalId: string; name: string }): void {
  const stored = getSecretMetadata(deps.db, input.principalId, input.name);
  if (stored === undefined) return;
  for (const consumer of stored.allowedConsumers) {
    if (!consumer.startsWith(PACKAGE_CONSUMER_PREFIX)) continue;
    const packageId = consumer.slice(PACKAGE_CONSUMER_PREFIX.length);
    const source = storingSource(deps, packageId);
    if (source === undefined) continue;
    putPackageSecretSource(deps.db, { ...input, packageId, source: JSON.stringify(source), valueUpdatedAt: stored.updatedAt });
    for (const kept of listKeptPackageSecrets(deps.db, input.principalId, input.name, packageId)) {
      if (sameOwner(readSource(deps, kept.source), source)) deleteKeptPackageSecret(deps.db, { ...input, packageId, source: kept.source });
    }
  }
}

/* ---- account connections ------------------------------------------ */

function connectionOwner(deps: OwnershipDeps, connection: StoredConnection): InstalledSourceIdentity | undefined {
  return connection.source === undefined
    ? sourceAt(deps, connection.packageId, connection.connectedAt)
    : readSource(deps, connection.source);
}

/** Whether the installed package is handed this stored connection, and so may use, revoke or remove it. */
export function connectionBelongsHere(deps: OwnershipDeps, connection: StoredConnection): boolean {
  return mayReceive(connectionOwner(deps, connection), currentPackageSource(deps, connection.packageId));
}

/**
 * Before a connection is saved for a package: set aside the one it would replace that belongs to another source, so that
 * source finds its account again. The new connection supersedes one the same source had set aside.
 */
export function keepReplacedPackageConnection(
  deps: OwnershipDeps,
  input: { principalId: string; packageId: string; next: InstalledSourceIdentity | undefined },
): void {
  const { principalId, packageId, next } = input;
  if (next !== undefined) {
    for (const source of keptPackageConnectionSources(deps.db, principalId, packageId)) {
      if (sameOwner(readSource(deps, source), next)) deleteKeptPackageConnection(deps.db, { principalId, packageId, source });
    }
  }
  const stored = getPackageConnection(deps.db, principalId, packageId);
  if (stored === undefined) return;
  const owner = connectionOwner(deps, stored);
  // What only folder installs had is taken over by whoever connects next.
  if (owner === undefined || (next !== undefined && (owner.kind === "local" || sameOwner(owner, next)))) return;
  keepPackageConnection(deps.db, { principalId, packageId, source: JSON.stringify(owner) });
}

/**
 * Make the connection set aside for the installed source the package's connection again, when another source's
 * connection, or none, is in its place. The one it displaces is set aside for its own source.
 */
export function takeBackPackageConnection(deps: OwnershipDeps, input: { principalId: string; packageId: string }): void {
  const { principalId, packageId } = input;
  const kept = keptPackageConnectionSources(deps.db, principalId, packageId);
  if (kept.length === 0) return;
  const stored = getPackageConnection(deps.db, principalId, packageId);
  if (stored !== undefined && connectionBelongsHere(deps, stored)) return;
  const source = storingSource(deps, packageId);
  if (source === undefined) return;
  const own = kept.find((candidate) => sameOwner(readSource(deps, candidate), source));
  if (own === undefined) return;
  const swap = (): void => {
    const owner = stored === undefined ? undefined : connectionOwner(deps, stored);
    if (owner !== undefined) keepPackageConnection(deps.db, { principalId, packageId, source: JSON.stringify(owner) });
    restoreKeptPackageConnection(deps.db, { principalId, packageId, source: own });
  };
  if (inTransaction(deps.db)) swap();
  else transaction(deps.db, swap);
}
