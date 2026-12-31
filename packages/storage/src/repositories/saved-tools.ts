import type { Instant, SavedToolOrigin } from "@clarkcant/contracts";

import { type Database, allRows, oneRow, parseJson, toJson, transaction } from "../db.ts";

/* ------------------------------------------------------------------ *
 * Saved tools
 * ------------------------------------------------------------------ */

/**
 * The tools a person kept, one row each, and their versions, which are only ever added.
 *
 * A version's document is kept as it was written and read back as unknown: a node that went back to an older build still
 * holds what a newer one wrote, and the caller decides whether it can read it. Every query names the owner, as the other
 * private records do.
 */

export interface SavedToolRecord {
  toolId: string;
  currentVersion: number;
  variantOf?: string;
  createdAt: Instant;
  updatedAt: Instant;
  deletedAt?: Instant;
}

export interface SavedToolVersionRecord {
  toolId: string;
  version: number;
  origin: SavedToolOrigin;
  fromVersion?: number;
  name: string;
  schemaVersion: number;
  document: unknown;
  createdAt: Instant;
}

export interface NewSavedToolVersion {
  origin: SavedToolOrigin;
  fromVersion?: number;
  name: string;
  schemaVersion: number;
  document: unknown;
}

interface ToolRow {
  tool_id: string;
  current_version: number;
  variant_of: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface VersionRow {
  tool_id: string;
  version: number;
  origin: string;
  from_version: number | null;
  name: string;
  schema_version: number;
  document: string;
  created_at: string;
}

const toolOf = (row: ToolRow): SavedToolRecord => ({
  toolId: row.tool_id,
  currentVersion: Number(row.current_version),
  ...(row.variant_of === null ? {} : { variantOf: row.variant_of }),
  createdAt: row.created_at as Instant,
  updatedAt: row.updated_at as Instant,
  ...(row.deleted_at === null ? {} : { deletedAt: row.deleted_at as Instant }),
});

const versionOf = (row: VersionRow): SavedToolVersionRecord => ({
  toolId: row.tool_id,
  version: Number(row.version),
  origin: row.origin as SavedToolOrigin,
  ...(row.from_version === null ? {} : { fromVersion: Number(row.from_version) }),
  name: row.name,
  schemaVersion: Number(row.schema_version),
  document: parseJson<unknown>(row.document, "saved_tool_versions.document"),
  createdAt: row.created_at as Instant,
});

function addVersion(db: Database, toolId: string, version: number, entry: NewSavedToolVersion, at: Instant): void {
  db.prepare(
    `INSERT INTO saved_tool_versions (tool_id, version, origin, from_version, name, schema_version, document, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(toolId, version, entry.origin, entry.fromVersion ?? null, entry.name, entry.schemaVersion, toJson(entry.document), at);
}

/** How long a deleted tool can be brought back. After that its versions, and any sample rows in them, are erased. */
export const SAVED_TOOL_UNDELETE_MS = 30 * 24 * 60 * 60_000;

/** Done beside the writes that add and remove tools, so nothing has to wake up for it. */
function eraseLongDeleted(db: Database, ownerPrincipalId: string, at: Instant): void {
  const before = new Date(Date.parse(at) - SAVED_TOOL_UNDELETE_MS).toISOString();
  db.prepare("DELETE FROM saved_tools WHERE owner_principal_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?").run(ownerPrincipalId, before);
}

export function insertSavedTool(
  db: Database,
  input: { toolId: string; ownerPrincipalId: string; variantOf?: string; first: NewSavedToolVersion; at: Instant },
): void {
  transaction(db, () => {
    db.prepare(
      `INSERT INTO saved_tools (tool_id, owner_principal_id, current_version, variant_of, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?, ?)`,
    ).run(input.toolId, input.ownerPrincipalId, input.variantOf ?? null, input.at, input.at);
    addVersion(db, input.toolId, 1, input.first, input.at);
    eraseLongDeleted(db, input.ownerPrincipalId, input.at);
  });
}

/** A person's tools, the most recently changed first. Deleted ones are left out. */
export function listSavedTools(db: Database, ownerPrincipalId: string, limit = -1): SavedToolRecord[] {
  return allRows<ToolRow>(
    db,
    "SELECT * FROM saved_tools WHERE owner_principal_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC, tool_id DESC LIMIT ?",
    ownerPrincipalId,
    limit,
  ).map(toolOf);
}

/** What each of a person's tools is called now, without reading what is in them. */
export function listSavedToolNames(db: Database, ownerPrincipalId: string): { toolId: string; name: string }[] {
  return allRows<{ tool_id: string; name: string }>(
    db,
    `SELECT tool.tool_id, version.name
       FROM saved_tools AS tool
       JOIN saved_tool_versions AS version ON version.tool_id = tool.tool_id AND version.version = tool.current_version
      WHERE tool.owner_principal_id = ? AND tool.deleted_at IS NULL
      ORDER BY tool.updated_at DESC, tool.tool_id DESC`,
    ownerPrincipalId,
  ).map((row) => ({ toolId: row.tool_id, name: row.name }));
}

export function getSavedTool(
  db: Database,
  toolId: string,
  ownerPrincipalId: string,
  options: { deleted?: boolean } = {},
): SavedToolRecord | undefined {
  const row = oneRow<ToolRow>(db, "SELECT * FROM saved_tools WHERE tool_id = ? AND owner_principal_id = ?", toolId, ownerPrincipalId);
  if (row === undefined || (row.deleted_at !== null) !== (options.deleted === true)) return undefined;
  return toolOf(row);
}

export function getSavedToolVersion(db: Database, toolId: string, version: number): SavedToolVersionRecord | undefined {
  const row = oneRow<VersionRow>(db, "SELECT * FROM saved_tool_versions WHERE tool_id = ? AND version = ?", toolId, version);
  return row === undefined ? undefined : versionOf(row);
}

/** Every version, the newest first, without the documents. */
export function listSavedToolVersions(db: Database, toolId: string): Omit<SavedToolVersionRecord, "document">[] {
  return allRows<VersionRow>(
    db,
    `SELECT tool_id, version, origin, from_version, name, schema_version, 'null' AS document, created_at
       FROM saved_tool_versions WHERE tool_id = ? ORDER BY version DESC`,
    toolId,
  ).map((row) => {
    const { document: _document, ...version } = versionOf(row);
    return version;
  });
}

/**
 * Add a version on top of the one the caller read, and make it the current one.
 *
 * Answers the new version's number, or undefined when the tool is gone or somebody added a version in between: writing
 * over a change nobody saw is how two open windows lose one person's work.
 */
export function appendSavedToolVersion(
  db: Database,
  input: { toolId: string; ownerPrincipalId: string; expectedVersion: number; entry: NewSavedToolVersion; at: Instant },
): number | undefined {
  return transaction(db, () => {
    const tool = getSavedTool(db, input.toolId, input.ownerPrincipalId);
    if (tool === undefined || tool.currentVersion !== input.expectedVersion) return undefined;
    const version = tool.currentVersion + 1;
    addVersion(db, input.toolId, version, input.entry, input.at);
    db.prepare("UPDATE saved_tools SET current_version = ?, updated_at = ? WHERE tool_id = ?").run(version, input.at, input.toolId);
    return version;
  });
}

/** Take a tool out of the list, or put it back. Its versions stay for as long as it can be put back. */
export function setSavedToolDeleted(
  db: Database,
  input: { toolId: string; ownerPrincipalId: string; deleted: boolean; at: Instant },
): boolean {
  return transaction(db, () => {
    eraseLongDeleted(db, input.ownerPrincipalId, input.at);
    if (getSavedTool(db, input.toolId, input.ownerPrincipalId, { deleted: !input.deleted }) === undefined) return false;
    db.prepare("UPDATE saved_tools SET deleted_at = ?, updated_at = ? WHERE tool_id = ?").run(
      input.deleted ? input.at : null, input.at, input.toolId,
    );
    return true;
  });
}
