import { createHash } from "node:crypto";

import { digestSchema, effectIdSchema, runIdSchema, taskIdSchema, type Digest, type EffectRecord } from "@clarkcant/contracts";
import { getEffect, inTransaction, oneRow, README_RECOVERY_PREFIX, type Database } from "@clarkcant/storage";
import { z } from "zod";

const original = z.string().refine((text) => Buffer.byteLength(text) <= 1024 * 1024 && !text.includes("\0") && !/\p{Cs}/u.test(text));
const checkpoint = z.strictObject({
  version: z.literal(1),
  taskId: taskIdSchema,
  effectId: effectIdSchema,
  runId: runIdSchema,
  operationDigest: digestSchema,
  recoveryDigest: digestSchema,
  before: original,
  /** The originals of the further READMEs of the same draft, in its order. */
  rest: z.array(original).min(1).max(1).optional(),
});

const checksum = (body: string) => createHash("sha256").update(body).digest("hex");

/** Insert once with the Apply effect. A conflict must abort submission, never overwrite an earlier original. */
export function recordReadmeRecovery(db: Database, effect: EffectRecord, draft: {
  before: string; recoveryDigest: Digest; documents?: readonly { before: string }[];
}) {
  if (!inTransaction(db) || effect.state !== "submitted") throw new Error("Recovery requires the Apply transaction.");
  const rest = draft.documents?.slice(1).map(({ before }) => before) ?? [];
  const record = checkpoint.safeParse({
    version: 1, taskId: effect.taskId, effectId: effect.effectId, runId: effect.runId,
    operationDigest: effect.operationDigest, before: draft.before, recoveryDigest: draft.recoveryDigest, ...(rest.length ? { rest } : {}),
  });
  if (!record.success) throw new Error("The original README could not be saved.");
  const body = JSON.stringify(record.data);
  db.prepare("INSERT INTO conditional_documents (document_id, etag, revision, body) VALUES (?, ?, 1, ?)")
    .run(README_RECOVERY_PREFIX + effect.taskId, checksum(body), body);
}

/** Host-only input to gallery reconciliation. The caller still checks the effect outcome, lease and policy. */
export function readReadmeRecovery(db: Database, taskId: string) {
  const row = oneRow<{ body: string; etag: string }>(db,
    "SELECT body, etag FROM conditional_documents WHERE document_id = ? AND revision = 1 AND draft IS NULL",
    README_RECOVERY_PREFIX + taskId);
  if (!row || typeof row.body !== "string" || checksum(row.body) !== row.etag) return;
  let stored: unknown;
  try {
    stored = JSON.parse(row.body);
  } catch {
    return;
  }
  const record = checkpoint.safeParse(stored);
  if (!record.success || record.data.taskId !== taskId) return;
  const { before, rest, recoveryDigest, runId, effectId, operationDigest } = record.data;
  const effect = getEffect(db, effectId);
  if (effect?.taskId !== taskId || effect.runId !== runId || effect.operationDigest !== operationDigest) return;
  return { before, ...(rest && { rest }), recoveryDigest, runId, effectId, operationDigest };
}
