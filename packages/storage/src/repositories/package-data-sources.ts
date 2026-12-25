import type { Instant } from "@clarkcant/contracts";

import { allRows, oneRow, type Database } from "../db.ts";

/**
 * The records of which source each thing kept under a package id belongs to. What a source is, and who may have what, is
 * `@clarkcant/core`'s (`package-ownership.ts`); here a source is the text it stores.
 */

export function getPackageInstanceSource(db: Database, instanceId: string): { packageId: string; source: string } | undefined {
  const row = oneRow<{ package_id: string; source: string }>(
    db,
    "SELECT package_id, source FROM package_instance_sources WHERE instance_id = ?",
    instanceId,
  );
  return row === undefined ? undefined : { packageId: row.package_id, source: row.source };
}

export function putPackageInstanceSource(
  db: Database,
  input: { instanceId: string; packageId: string; source: string; at: Instant },
): void {
  db.prepare(
    `INSERT INTO package_instance_sources (instance_id, package_id, source, recorded_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(instance_id) DO UPDATE SET package_id = excluded.package_id, source = excluded.source,
       recorded_at = excluded.recorded_at`,
  ).run(input.instanceId, input.packageId, input.source, input.at);
}

export function getPackageSecretSource(
  db: Database,
  principalId: string,
  name: string,
  packageId: string,
): { source: string; valueUpdatedAt: string } | undefined {
  const row = oneRow<{ source: string; value_updated_at: string }>(
    db,
    "SELECT source, value_updated_at FROM package_secret_sources WHERE principal_id = ? AND name = ? AND package_id = ?",
    principalId,
    name,
    packageId,
  );
  return row === undefined ? undefined : { source: row.source, valueUpdatedAt: row.value_updated_at };
}

export function putPackageSecretSource(
  db: Database,
  input: { principalId: string; name: string; packageId: string; source: string; valueUpdatedAt: string },
): void {
  db.prepare(
    `INSERT INTO package_secret_sources (principal_id, name, package_id, source, value_updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(principal_id, name, package_id) DO UPDATE SET source = excluded.source,
       value_updated_at = excluded.value_updated_at`,
  ).run(input.principalId, input.name, input.packageId, input.source, input.valueUpdatedAt);
}

/** Every secret whose consumers name this consumer, whoever it belongs to. Names and times, never a value. */
export function secretsNamingConsumer(
  db: Database,
  consumer: string,
): { principalId: string; name: string }[] {
  return allRows<{ principal_id: string; name: string; allowed_consumers: string }>(
    db,
    "SELECT principal_id, name, allowed_consumers FROM secrets WHERE instr(allowed_consumers, ?) > 0",
    JSON.stringify(consumer),
  ).map((row) => ({ principalId: row.principal_id, name: row.name }));
}

export interface KeptPackageSecret {
  source: string;
  injectionPolicy: string;
  keptAt: Instant;
}

/** The values kept under a name for a package's sources, newest first. Never the values. */
export function listKeptPackageSecrets(db: Database, principalId: string, name: string, packageId: string): KeptPackageSecret[] {
  return allRows<{ source: string; injection_policy: string; kept_at: string }>(
    db,
    `SELECT source, injection_policy, kept_at FROM package_kept_secrets
      WHERE principal_id = ? AND name = ? AND package_id = ? ORDER BY kept_at DESC, rowid DESC`,
    principalId,
    name,
    packageId,
  ).map((row) => ({ source: row.source, injectionPolicy: row.injection_policy, keptAt: row.kept_at as Instant }));
}

/** One kept value. Read only by the secret broker, at the moment of use. */
export function keptPackageSecretValue(
  db: Database,
  input: { principalId: string; name: string; packageId: string; source: string },
): string | undefined {
  return oneRow<{ value: string }>(
    db,
    "SELECT value FROM package_kept_secrets WHERE principal_id = ? AND name = ? AND package_id = ? AND source = ?",
    input.principalId,
    input.name,
    input.packageId,
    input.source,
  )?.value;
}

/** Keep the value `credentials` holds under `credentialName` now, before another source's value takes its place. */
export function keepPackageSecret(
  db: Database,
  input: {
    principalId: string;
    name: string;
    credentialName: string;
    packageId: string;
    source: string;
    injectionPolicy: string;
    at: Instant;
  },
): void {
  db.prepare(
    `INSERT INTO package_kept_secrets (principal_id, name, package_id, source, value, injection_policy, kept_at)
     SELECT principal_id, ?, ?, ?, value, ?, ? FROM credentials WHERE principal_id = ? AND name = ?
     ON CONFLICT(principal_id, name, package_id, source) DO UPDATE SET value = excluded.value,
       injection_policy = excluded.injection_policy, kept_at = excluded.kept_at`,
  ).run(input.name, input.packageId, input.source, input.injectionPolicy, input.at, input.principalId, input.credentialName);
}

export function deleteKeptPackageSecret(
  db: Database,
  input: { principalId: string; name: string; packageId: string; source: string },
): void {
  db.prepare("DELETE FROM package_kept_secrets WHERE principal_id = ? AND name = ? AND package_id = ? AND source = ?").run(
    input.principalId,
    input.name,
    input.packageId,
    input.source,
  );
}

/** The address, without credentials, of the git repository whose fetched copies are in folders starting `copyPrefix`. */
export function getPackageGitAddress(db: Database, copyPrefix: string): string | undefined {
  return oneRow<{ url: string }>(db, "SELECT url FROM package_git_addresses WHERE copy_prefix = ?", copyPrefix)?.url;
}

export function putPackageGitAddress(db: Database, input: { copyPrefix: string; url: string }): void {
  db.prepare(
    "INSERT INTO package_git_addresses (copy_prefix, url) VALUES (?, ?) ON CONFLICT(copy_prefix) DO UPDATE SET url = excluded.url",
  ).run(input.copyPrefix, input.url);
}

/** Every name a secret is stored under, whoever's. A value kept for a package is always under one of these. */
export function storedSecretNames(db: Database): { principalId: string; name: string }[] {
  return allRows<{ principal_id: string; name: string }>(db, "SELECT principal_id, name FROM secrets").map((row) => ({
    principalId: row.principal_id,
    name: row.name,
  }));
}

/** The packages that have a value kept under this name. */
export function packagesWithKeptSecret(db: Database, principalId: string, name: string): string[] {
  return allRows<{ package_id: string }>(
    db,
    "SELECT DISTINCT package_id FROM package_kept_secrets WHERE principal_id = ? AND name = ?",
    principalId,
    name,
  ).map((row) => row.package_id);
}

/**
 * Give a kept value another source to belong to. When that source already has a value kept under the name, its own
 * stands and this one, which it supersedes, is dropped, so a value is never kept for two.
 */
export function giveKeptPackageSecret(
  db: Database,
  input: { principalId: string; name: string; packageId: string; from: string; to: string },
): void {
  db.prepare(
    "UPDATE OR IGNORE package_kept_secrets SET source = ? WHERE principal_id = ? AND name = ? AND package_id = ? AND source = ?",
  ).run(input.to, input.principalId, input.name, input.packageId, input.from);
  if (input.from !== input.to) deleteKeptPackageSecret(db, { ...input, source: input.from });
}
