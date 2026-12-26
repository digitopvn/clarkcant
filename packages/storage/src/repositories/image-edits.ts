import {
  type ImageEditCharge,
  type ImageEditDecision,
  type ImageEditReason,
  type ImageEditState,
  type ImageEditView,
  type Instant,
  imageEditDecisionSchema,
  imageEditReasonSchema,
  imageEditStateSchema,
  imageEditViewSchema,
} from "@clarkcant/contracts";

import { type Database, allRows, inTransaction, oneRow, transaction } from "../db.ts";

/**
 * Photo edits sent to an image service, one row per submission.
 *
 * The row exists before the request leaves and is keyed by the id the asking surface made, so a request is submitted at
 * most once however often it is sent or whenever the node stops. The provider's own id is written the moment it answers
 * with one, and is unique per provider: the same id twice cannot stand for two requests.
 *
 * `document` is the part that never changes: which picture, which version of it, which area, and every step that led
 * there. It is read back through the contract, so a row this build cannot read is reported as missing.
 */
const imageEditDocumentSchema = imageEditViewSchema.pick({
  source: true,
  region: true,
  part: true,
  instruction: true,
  transformations: true,
  output: true,
  retryOf: true,
});
export type ImageEditDocument = Pick<ImageEditView, "source" | "region" | "part" | "instruction" | "transformations" | "output" | "retryOf">;

export interface ImageEditRecord {
  requestId: string;
  principalId: string;
  conversationId: string;
  attachmentId: string;
  provider: string;
  state: ImageEditState;
  decision: ImageEditDecision;
  /** The digest of the whole request the id stands for, so the same id cannot be reused for another picture. */
  requestDigest: string;
  inputDigest: string;
  document: ImageEditDocument;
  effectId: string;
  providerRequestId?: string;
  /** Where the provider said to ask about this request. Stays on the node: a view never carries it. */
  pollUrl?: string;
  reason?: ImageEditReason;
  charge?: ImageEditCharge;
  result?: { digest: string; sizeBytes: number; blobPath: string };
  createdAt: Instant;
  updatedAt: Instant;
}

export function insertImageEdit(db: Database, record: ImageEditRecord): void {
  db.prepare(
    `INSERT INTO image_edits
       (request_id, principal_id, conversation_id, attachment_id, provider, state, decision, request_digest, input_digest,
        document, effect_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.requestId,
    record.principalId,
    record.conversationId,
    record.attachmentId,
    record.provider,
    record.state,
    record.decision,
    record.requestDigest,
    record.inputDigest,
    JSON.stringify(record.document),
    record.effectId,
    record.createdAt,
    record.updatedAt,
  );
}

/**
 * Move a request on, but only from one of the states the caller says it is in, so a slower check cannot take back what
 * another one already settled. A field left out keeps its value; `reason` is the exception, because it belongs to the
 * state it explains. Answers whether the row moved.
 */
export function updateImageEdit(
  db: Database,
  input: {
    requestId: string;
    from: readonly ImageEditState[];
    state: ImageEditState;
    reason?: ImageEditReason;
    providerRequestId?: string;
    pollUrl?: string;
    charge?: ImageEditCharge;
    result?: { digest: string; sizeBytes: number; blobPath: string };
    at: Instant;
  },
): boolean {
  const changed = db.prepare(
    `UPDATE image_edits
        SET state = ?, reason = ?,
            provider_request_id = COALESCE(?, provider_request_id),
            poll_url = COALESCE(?, poll_url),
            charge = COALESCE(?, charge),
            result_digest = COALESCE(?, result_digest),
            result_size = COALESCE(?, result_size),
            blob_path = COALESCE(?, blob_path),
            updated_at = ?
      WHERE request_id = ? AND state IN (${input.from.map(() => "?").join(", ")})`,
  ).run(
    input.state,
    input.reason ?? null,
    input.providerRequestId ?? null,
    input.pollUrl ?? null,
    input.charge === undefined ? null : JSON.stringify(input.charge),
    input.result?.digest ?? null,
    input.result?.sizeBytes ?? null,
    input.result?.blobPath ?? null,
    input.at,
    input.requestId,
    ...input.from,
  );
  return Number(changed.changes) === 1;
}

/** Whether a provider's id already stands for another request on this node. */
export function providerRequestIdTaken(db: Database, input: { provider: string; providerRequestId: string; requestId: string }): boolean {
  return oneRow<{ present: number }>(
    db,
    "SELECT 1 AS present FROM image_edits WHERE provider = ? AND provider_request_id = ? AND request_id <> ?",
    input.provider,
    input.providerRequestId,
    input.requestId,
  ) !== undefined;
}

/**
 * Record what the person did with an outcome. A discarded result gives up its bytes: the path is returned for the caller
 * to remove, and the row keeps the digest, which is the lineage. Every other decision keeps them, because a later
 * version may be built on this one.
 */
export function decideImageEdit(
  db: Database,
  input: { requestId: string; decision: ImageEditDecision; at: Instant },
): { blobPath?: string } {
  const row = oneRow<{ blob_path: string | null }>(db, "SELECT blob_path FROM image_edits WHERE request_id = ?", input.requestId);
  const released = input.decision === "discarded" ? (row?.blob_path ?? undefined) : undefined;
  db.prepare(
    `UPDATE image_edits SET decision = ?, blob_path = CASE WHEN ? THEN NULL ELSE blob_path END, updated_at = ? WHERE request_id = ?`,
  ).run(input.decision, input.decision === "discarded" ? 1 : 0, input.at, input.requestId);
  return released === undefined ? {} : { blobPath: released };
}

export function getImageEdit(db: Database, requestId: string): ImageEditRecord | undefined {
  const row = oneRow<Record<string, unknown>>(db, "SELECT * FROM image_edits WHERE request_id = ?", requestId);
  return row === undefined ? undefined : fromRow(row);
}

/** Submission checks cover the whole picture's history, independently of the page shown to the person. */
export function imageEditConflict(
  db: Database,
  input: Pick<ImageEditRecord, "principalId" | "attachmentId" | "inputDigest"> & Pick<ImageEditDocument, "region" | "retryOf">,
): "busy" | "repeated" | "unknown" | undefined {
  const { principalId, attachmentId, inputDigest, retryOf, region } = input;
  const exists = (where: string, ...args: (string | number)[]) => oneRow(
    db, `SELECT 1 FROM image_edits WHERE principal_id = ? AND attachment_id = ? AND ${where} LIMIT 1`,
    principalId, attachmentId, ...args,
  ) !== undefined;
  if (exists("decision = 'open' AND state IN ('submitting', 'running')")) return "busy";
  if (retryOf !== undefined && exists("json_extract(document, '$.retryOf') = ?", retryOf)) return "repeated";
  if (exists(
    `decision = 'open' AND state = 'unknown' AND input_digest = ? AND request_id <> ?
     AND json_extract(document, '$.region.x') = ? AND json_extract(document, '$.region.y') = ?
     AND json_extract(document, '$.region.width') = ? AND json_extract(document, '$.region.height') = ?`,
    inputDigest, retryOf ?? "", region.x, region.y, region.width, region.height,
  )) return "unknown";
  return undefined;
}

/** A result must keep its bytes for every later edit built on it, however old that edit now is. */
export function imageEditInUse(db: Database, record: Pick<ImageEditRecord, "principalId" | "attachmentId" | "requestId">): boolean {
  return oneRow(
    db,
    `SELECT 1 FROM image_edits e, json_each(e.document, '$.transformations') step
      WHERE e.principal_id = ? AND e.attachment_id = ? AND e.decision <> 'discarded'
        AND json_extract(step.value, '$.kind') = 'provider-edit' AND json_extract(step.value, '$.requestId') = ?
      LIMIT 1`,
    record.principalId, record.attachmentId, record.requestId,
  ) !== undefined;
}

/** A person's requests in one conversation, or about one attached picture, newest first. */
export function listImageEdits(
  db: Database,
  input: { principalId: string; conversationId?: string; attachmentId?: string; limit?: number },
): ImageEditRecord[] {
  return allRows<Record<string, unknown>>(
    db,
    `SELECT * FROM image_edits
      WHERE principal_id = ? AND (? IS NULL OR conversation_id = ?) AND (? IS NULL OR attachment_id = ?)
      ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    input.principalId,
    input.conversationId ?? null,
    input.conversationId ?? null,
    input.attachmentId ?? null,
    input.attachmentId ?? null,
    input.limit ?? 50,
  ).flatMap((row) => fromRow(row) ?? []);
}

/** Requests whose outcome is not known yet, oldest first. Recovery must consider the entire backlog. */
export function unsettledImageEdits(db: Database, limit: number | "all" = 100): ImageEditRecord[] {
  return allRows<Record<string, unknown>>(
    db,
    "SELECT * FROM image_edits WHERE state IN ('submitting', 'running', 'unknown') ORDER BY created_at, rowid LIMIT ?",
    limit === "all" ? -1 : limit,
  ).flatMap((row) => fromRow(row) ?? []);
}

/** The edit a task is the sending of, when it is one. Its row says what became of it, and its place is above the composer. */
export function imageEditOfTask(db: Database, taskId: string): ImageEditRecord | undefined {
  const row = oneRow<Record<string, unknown>>(
    db,
    "SELECT image_edits.* FROM effects JOIN image_edits USING (effect_id) WHERE effects.task_id = ? LIMIT 1",
    taskId,
  );
  return row === undefined ? undefined : fromRow(row);
}

/** Bytes a principal holds in results, counted with attachments and artifacts. */
export function imageEditUsageForPrincipal(db: Database, principalId: string): number {
  const row = oneRow<{ used: number | null }>(
    db,
    "SELECT COALESCE(SUM(result_size), 0) AS used FROM image_edits WHERE principal_id = ? AND blob_path IS NOT NULL",
    principalId,
  );
  return Number(row?.used ?? 0);
}

/** Remove a conversation's requests and report where their results were. Rows first, bytes after, as for attachments. */
export function deleteImageEditsForConversation(db: Database, conversationId: string): { removed: number; blobPaths: string[] } {
  const remove = () => {
    const blobPaths = allRows<{ blob_path: string }>(
      db,
      "SELECT blob_path FROM image_edits WHERE conversation_id = ? AND blob_path IS NOT NULL",
      conversationId,
    ).map((row) => row.blob_path);
    const result = db.prepare("DELETE FROM image_edits WHERE conversation_id = ?").run(conversationId);
    return { removed: Number(result.changes), blobPaths };
  };
  return inTransaction(db) ? remove() : transaction(db, remove);
}

function parseJson(value: unknown): unknown {
  try {
    return typeof value === "string" ? JSON.parse(value) : undefined;
  } catch {
    return undefined;
  }
}

function fromRow(row: Record<string, unknown>): ImageEditRecord | undefined {
  const document = imageEditDocumentSchema.safeParse(parseJson(row.document));
  const state = imageEditStateSchema.safeParse(row.state);
  const decision = imageEditDecisionSchema.safeParse(row.decision);
  const reason = imageEditReasonSchema.safeParse(row.reason);
  if (!document.success || !state.success || !decision.success) return undefined;
  return {
    requestId: String(row.request_id),
    principalId: String(row.principal_id),
    conversationId: String(row.conversation_id),
    attachmentId: String(row.attachment_id),
    provider: String(row.provider),
    state: state.data,
    decision: decision.data,
    requestDigest: String(row.request_digest),
    inputDigest: String(row.input_digest),
    document: document.data,
    effectId: String(row.effect_id),
    ...(typeof row.provider_request_id === "string" ? { providerRequestId: row.provider_request_id } : {}),
    ...(typeof row.poll_url === "string" ? { pollUrl: row.poll_url } : {}),
    ...(reason.success ? { reason: reason.data } : {}),
    ...(typeof row.charge === "string" ? { charge: parseJson(row.charge) as ImageEditCharge } : {}),
    ...(typeof row.blob_path === "string"
      ? { result: { digest: String(row.result_digest), sizeBytes: Number(row.result_size), blobPath: row.blob_path } }
      : {}),
    createdAt: String(row.created_at) as Instant,
    updatedAt: String(row.updated_at) as Instant,
  };
}
