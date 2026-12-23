import { z } from "zod";

import { dataClassSchema } from "./data-class.ts";
import {
  type Instant,
  type NodeId,
  conversationIdSchema,
  instantSchema,
  nodeIdSchema,
  resourceHandleIdSchema,
  workspaceClientIdSchema,
} from "./primitives.ts";
import { hiddenCharacterProblem } from "./text-rules.ts";

/**
 * A reference to something a person pointed at.
 *
 * `ResourceRef` in `primitives.ts` addresses a resource for execution: which node, which id, which version. This says
 * more about one particular pointing: who pointed, from where, when it was seen, how long that stays meaningful, and
 * what may be asked of it. It carries an opaque handle in place of the resource's own id, so a client, a model or
 * another node can hold it and learn neither a path nor a name it could try elsewhere.
 *
 * A reference is not permission. The node that issued it looks everything up again, from its own records, each time it
 * is used (`apps/runtime/src/resource-references.ts`), and answers with one of the reasons below when it will not do.
 */

export const RESOURCE_REFERENCE_LIMITS = {
  defaultTtlMs: 10 * 60_000,
  maxTtlMs: 24 * 60 * 60_000,
  labelMaxChars: 200,
} as const;

/**
 * What sort of thing it is. Open rather than a list: a node answers for the kinds it has a reader for, and says so for
 * any other, so a new kind is a new reader and not a new version of this contract.
 */
export const resourceReferenceKindSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$/, { error: "must be a lower-case kind such as widget-instance" })
  .max(60);

/** `view` shows it, `read` hands over its content, `edit` changes it, `act` presses something in it, `transfer` copies it to another node. */
export const resourceOperationSchema = z.enum(["view", "read", "edit", "act", "transfer"]);
export type ResourceOperation = z.infer<typeof resourceOperationSchema>;

/** Where a file lives on one machine means nothing on another and says more than a name should. */
const LOCATION = /^\s*(?:[/~\\]|[A-Za-z]:[\\/]|file:)/i;
/** Words shown to a person and, through a lens, to a model. One line, nothing hidden in it, and never a location. */
export const resourceLabelSchema = z
  .string()
  .min(1)
  .max(RESOURCE_REFERENCE_LIMITS.labelMaxChars)
  .superRefine((value, ctx) => {
    const problem = hiddenCharacterProblem(value) ?? (LOCATION.test(value) ? "must be a name, not a location on a machine" : undefined);
    if (problem !== undefined) ctx.addIssue({ code: "custom", message: problem });
  });

export const resourceReferenceSchema = z.strictObject({
  v: z.literal(1),
  /** Opaque, unguessable, and known only to the node that issued it. */
  handle: resourceHandleIdSchema,
  /** The node that holds the resource and issued the handle. No other node can resolve it. */
  nodeId: nodeIdSchema,
  /** The screen the person pointed on. */
  clientId: workspaceClientIdSchema,
  kind: resourceReferenceKindSchema,
  label: resourceLabelSchema,
  /** Where the person found it: the surface, and what it was part of. */
  source: z.strictObject({
    surface: z.enum(["canvas", "chat", "voice", "capture", "package", "other"]),
    conversationId: conversationIdSchema.optional(),
    label: resourceLabelSchema.optional(),
  }),
  /** The version that was seen. The resource having moved on refuses the reference rather than pointing at something else. */
  revision: z.string().min(1).max(200),
  observedAt: instantSchema,
  /** Milliseconds after `observedAt`. `null` for a reference the person chose to keep. */
  ttlMs: z.int().min(1).max(RESOURCE_REFERENCE_LIMITS.maxTtlMs).nullable(),
  sensitivity: dataClassSchema,
  /** The most that may be asked of it. What is allowed is decided again at each use, and can only be less. */
  operations: z.array(resourceOperationSchema).min(1).max(resourceOperationSchema.options.length),
});
export type ResourceReference = z.infer<typeof resourceReferenceSchema>;

/** When it stops being usable, or `null` when it was kept. */
export function referenceExpiresAt(reference: Pick<ResourceReference, "observedAt" | "ttlMs">): Instant | null {
  if (reference.ttlMs === null) return null;
  return instantSchema.parse(new Date(Date.parse(reference.observedAt) + reference.ttlMs).toISOString());
}

/** Why a reference cannot be used. Each is a different thing to tell a person. */
export const resourceRefusalCodeSchema = z.enum([
  /** Another node issued it. Nothing here was looked up, whatever this node holds by the same name. */
  "REFERENCE_WRONG_NODE",
  /** This node does not know the handle: never issued here, or forgotten since a restart. */
  "REFERENCE_UNKNOWN",
  "REFERENCE_REVOKED",
  "REFERENCE_EXPIRED",
  /** The person or the policy does not allow that operation on it now, whatever was allowed when it was issued. */
  "REFERENCE_NOT_ALLOWED",
  /** The resource itself is no longer there. */
  "REFERENCE_GONE",
  /** The resource changed since it was pointed at. */
  "REFERENCE_STALE",
  /** This node has no reader for that kind. */
  "REFERENCE_KIND_UNSUPPORTED",
]);
export type ResourceRefusalCode = z.infer<typeof resourceRefusalCodeSchema>;

/** `POST /workspace/references` */
export const resourceReferenceRequestSchema = z.strictObject({
  v: z.literal(1),
  clientId: workspaceClientIdSchema,
  kind: resourceReferenceKindSchema,
  /** The resource's own id on this node. It is not in the reference that comes back. */
  resourceId: z.string().min(1).max(200),
  /** The version the person saw, when the client knows it: refused if the resource has moved on. */
  revision: z.string().min(1).max(200).optional(),
  /** Absent: the resource's own name. */
  label: resourceLabelSchema.optional(),
  source: resourceReferenceSchema.shape.source,
  /** Absent: `view` and `read`, or whichever of them the resource allows. */
  operations: resourceReferenceSchema.shape.operations.optional(),
  ttlMs: z.int().min(1).max(RESOURCE_REFERENCE_LIMITS.maxTtlMs).optional(),
});
export type ResourceReferenceRequest = z.infer<typeof resourceReferenceRequestSchema>;

/** `POST /workspace/references/check`: what a holder presents. Only what identifies the pointing, never what it allows. */
export const resourceReferenceUseSchema = z.strictObject({
  v: z.literal(1),
  nodeId: nodeIdSchema,
  handle: resourceHandleIdSchema,
  revision: z.string().min(1).max(200),
  operation: resourceOperationSchema,
});
export type ResourceReferenceUse = z.infer<typeof resourceReferenceUseSchema>;

export function useOfReference(
  reference: Pick<ResourceReference, "nodeId" | "handle" | "revision">,
  operation: ResourceOperation,
): ResourceReferenceUse {
  return { v: 1, nodeId: reference.nodeId, handle: reference.handle, revision: reference.revision, operation };
}

/** What each reference route answers with. `kept` says whether it survives a restart. */
export const resourceReferenceResponseSchema = z.strictObject({ reference: resourceReferenceSchema, kept: z.boolean() });
export type ResourceReferenceResponse = z.infer<typeof resourceReferenceResponseSchema>;

/**
 * Whether two references point at the same pointing: the same handle on the same node. Two nodes that hold something
 * by the same name never match, because neither the label nor the kind is compared.
 */
export function sameReference(
  left: { nodeId: NodeId; handle: string },
  right: { nodeId: NodeId; handle: string },
): boolean {
  return left.nodeId === right.nodeId && left.handle === right.handle;
}
