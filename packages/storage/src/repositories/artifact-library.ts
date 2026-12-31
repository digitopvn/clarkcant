import { type Database, allRows, oneRow } from "../db.ts";

/* ------------------------------------------------------------------ *
 * What the library lists
 *
 * Reads over tables other repositories own, scoped to one principal and bounded. Nothing here writes, and nothing
 * returns where bytes are kept.
 * ------------------------------------------------------------------ */

export interface LibraryFileRow {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  conversationId: string | undefined;
  /** The definition of the widget that made it, when a widget did. */
  madeBy: string | undefined;
}

interface FileColumns {
  id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
  conversation_id: string | null;
  made_by: string | null;
}

const fileRow = (row: FileColumns): LibraryFileRow => ({
  id: row.id,
  name: row.name,
  mimeType: row.mime_type,
  sizeBytes: Number(row.size_bytes),
  createdAt: row.created_at,
  conversationId: row.conversation_id ?? undefined,
  madeBy: row.made_by ?? undefined,
});

/**
 * The files widgets finished making, newest first. A working file is not finished, and a picked file was not made here.
 *
 * A file that the saved state of a widget of `contentOf` refers to is that widget's content, such as a document's
 * versions: the widget is what gets listed, so its files are not listed beside it.
 */
export function listFinalizedArtifacts(
  db: Database,
  ownerPrincipalId: string,
  limit: number,
  contentOf: readonly string[] = [],
): LibraryFileRow[] {
  const notContent =
    contentOf.length === 0
      ? ""
      : `AND NOT EXISTS (SELECT 1 FROM widget_instances w JOIN widget_state s ON s.instance_id = w.instance_id
                          WHERE w.owner_principal_id = f.owner_principal_id
                            AND w.definition_id IN (${contentOf.map(() => "?").join(", ")})
                            AND instr(s.document, '"' || f.artifact_id || '"') > 0)`;
  return allRows<FileColumns>(
    db,
    `SELECT f.artifact_id AS id, f.display_name AS name, f.mime_type, f.size_bytes, f.created_at, f.conversation_id,
            p.definition_id AS made_by
       FROM artifacts f
       LEFT JOIN widget_instances p ON p.instance_id = f.instance_id
      WHERE f.owner_principal_id = ? AND f.kind = 'finalized' AND f.state = 'sealed' ${notContent}
      ORDER BY f.created_at DESC, f.rowid DESC LIMIT ?`,
    ownerPrincipalId,
    ...contentOf,
    limit,
  ).map(fileRow);
}

/**
 * The files a message of their conversation carries, newest first.
 *
 * A file still waiting in the composer is a draft and is left out, and so is the attached copy of a finalized artifact,
 * which `listFinalizedArtifacts` already answers with.
 */
export function listSentAttachments(db: Database, principalId: string, limit: number): LibraryFileRow[] {
  return allRows<FileColumns>(
    db,
    `SELECT a.attachment_id AS id, a.filename AS name, a.mime AS mime_type, a.size_bytes, a.created_at, a.conversation_id,
            p.definition_id AS made_by
       FROM attachments a
       LEFT JOIN artifacts source ON source.artifact_id = a.source_artifact_id
       LEFT JOIN widget_instances p ON p.instance_id = source.instance_id
      WHERE a.principal_id = ?
        AND EXISTS (SELECT 1 FROM messages m
                     WHERE m.conversation_id = a.conversation_id AND instr(m.document, a.attachment_id) > 0)
        AND NOT EXISTS (SELECT 1 FROM artifacts f
                         WHERE f.artifact_id = a.source_artifact_id AND f.kind = 'finalized' AND f.state = 'sealed')
      ORDER BY a.created_at DESC, a.rowid DESC LIMIT ?`,
    principalId,
    limit,
  ).map(fileRow);
}

export interface LibraryWidgetRow {
  instanceId: string;
  definitionId: string;
  updatedAt: string;
  /** The conversation that holds it: where its newest message is, else where it is pinned. */
  conversationId: string;
  /** The instance's stored document, for its props. */
  document: string;
}

/** The placed widgets of these definitions that a conversation still holds, most recently changed first. */
export function listHeldWidgetInstances(
  db: Database,
  ownerPrincipalId: string,
  definitionIds: readonly string[],
  limit: number,
): LibraryWidgetRow[] {
  if (definitionIds.length === 0) return [];
  return allRows<{ instance_id: string; definition_id: string; updated_at: string; conversation_id: string; document: string }>(
    db,
    `SELECT w.instance_id, w.definition_id, w.updated_at, w.document, held.conversation_id
       FROM widget_instances w
       JOIN (SELECT instance_id, conversation_id, MAX(at) AS at FROM (
               SELECT s.instance_id AS instance_id, m.conversation_id AS conversation_id, m.rowid AS at
                 FROM widget_snapshots s JOIN messages m ON m.message_id = s.message_id
               UNION ALL
               SELECT instance_id, conversation_id, 0 AS at FROM pins)
              GROUP BY instance_id) held ON held.instance_id = w.instance_id
      WHERE w.owner_principal_id = ? AND w.definition_id IN (${definitionIds.map(() => "?").join(", ")})
      ORDER BY w.updated_at DESC, w.instance_id LIMIT ?`,
    ownerPrincipalId,
    ...definitionIds,
    limit,
  ).map((row) => ({
    instanceId: row.instance_id,
    definitionId: row.definition_id,
    updatedAt: row.updated_at,
    conversationId: row.conversation_id,
    document: row.document,
  }));
}

/* ------------------------------------------------------------------ *
 * What a search looks inside
 * ------------------------------------------------------------------ */

/** Where a listed file's bytes are kept, for a search to read. It never leaves the node. */
export function findLibraryBlobPath(db: Database, source: "artifact" | "attachment", id: string): string | undefined {
  const query =
    source === "artifact"
      ? "SELECT blob_path FROM artifacts WHERE artifact_id = ?"
      : "SELECT blob_path FROM attachments WHERE attachment_id = ?";
  return oneRow<{ blob_path: string | null }>(db, query, id)?.blob_path ?? undefined;
}

/** The state a widget saved. A draft still being typed is not part of it. */
export function findWidgetSavedState(db: Database, instanceId: string): string | undefined {
  return oneRow<{ document: string }>(db, "SELECT document FROM widget_state WHERE instance_id = ?", instanceId)?.document;
}

export interface LibraryHeldFile {
  mimeType: string;
  sizeBytes: number;
  blobPath: string;
}

/** The finished files a widget's saved state refers to, newest first. */
export function listStateHeldFiles(db: Database, ownerPrincipalId: string, instanceId: string): LibraryHeldFile[] {
  return allRows<{ mime_type: string; size_bytes: number; blob_path: string }>(
    db,
    `SELECT f.mime_type, f.size_bytes, f.blob_path
       FROM artifacts f
       JOIN widget_state s ON s.instance_id = ? AND instr(s.document, '"' || f.artifact_id || '"') > 0
      WHERE f.owner_principal_id = ? AND f.kind = 'finalized' AND f.state = 'sealed' AND f.blob_path IS NOT NULL
      ORDER BY f.created_at DESC, f.rowid DESC`,
    instanceId,
    ownerPrincipalId,
  ).map((row) => ({ mimeType: row.mime_type, sizeBytes: Number(row.size_bytes), blobPath: row.blob_path }));
}
