import { z } from "zod";

import { dataClassSchema } from "./data-class.ts";
import { capabilityRefSchema } from "./grants.ts";
import { MESH_INPUTS_MAX, placeInSchema, routeCostSchema, routeRejectionCodeSchema } from "./mesh-routing.ts";
import { effectCategorySchema, instantSchema, sceneItemIdSchema } from "./primitives.ts";
import { signalTopicSchema } from "./signals.ts";
import { taskResourceSchema } from "./tasks.ts";

/**
 * What travels in a NodeLink `delegate` and the `result` that answers it.
 *
 * A brief is what the sender's owner asked for, in the terms the receiver checks: a goal, the folders on the receiver it
 * names, and the effects the sender allows. None of it widens anything. The receiver runs it only inside its own
 * owner's allowance for that peer, and it rebuilds the worker's picture of what started the task from the structured
 * trigger, never from a payload's free text.
 *
 * A `delegate` payload is `{ grant, taskBrief, dataClass }`, the fields NodeLink requires of every hand-over. The grant
 * in it is only what the sender believes it holds: the receiver checks the one it stored when that grant arrived.
 *
 * The task id is the envelope's own `taskId`, chosen by the sender when its run was recorded, so the same work handed
 * over twice is one task on the receiver and one answer back.
 */

/** The most files one handed-over task's result offers back, and the most sent along with one. */
export const DELEGATED_ARTIFACTS_MAX = 8;
/** The largest file a handed-over task offers back, in bytes. */
export const DELEGATED_ARTIFACT_MAX_BYTES = 4 * 1024 * 1024;
/** The most bytes of files one handed-over task offers back, together. */
export const DELEGATED_ARTIFACTS_MAX_TOTAL_BYTES = 16 * 1024 * 1024;

/** The shape of a digest the offering node computed over a file's bytes. */
export const artifactDigestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

/**
 * A file a handed-over task wrote, as its result names it: the same id, digest and size the `artifact.offer` for it
 * carries, and the name it has in the folder it was written in. Each is also offered in its own `artifact.offer`,
 * queued before the result, so the node that handed the task over has decided about every one by the time it reads this.
 */
export const delegatedArtifactSchema = z.strictObject({
  artifactId: z.string().min(1).max(128),
  digest: artifactDigestSchema,
  name: z.string().min(1).max(200),
  sizeBytes: z.int().nonnegative().max(DELEGATED_ARTIFACT_MAX_BYTES),
  mimeType: z.string().min(1).max(200),
});
export type DelegatedArtifact = z.infer<typeof delegatedArtifactSchema>;

/**
 * A file sent along with a task: the exact revision the sender's owner approved, by digest. The sending node stays its
 * source; the receiver fetches the bytes, checks them against the digest and keeps its own copy with where it came from.
 */
export const delegatedInputSchema = z.strictObject({
  ...delegatedArtifactSchema.shape,
  classification: dataClassSchema,
  /** Where the receiver puts it in the first place the task may write. */
  placeIn: placeInSchema.optional(),
});
export type DelegatedInput = z.infer<typeof delegatedInputSchema>;

/**
 * What the home decided when it chose this node, said back to it. `revision` and `acceptedCost` are what its answer was
 * then: a node that would answer differently now refuses the task rather than run it on other terms.
 */
export const delegationRoutingSchema = z
  .strictObject({
    revision: z.string().regex(/^[0-9a-f]{32}$/),
    acceptedCost: routeCostSchema,
    /** The conversation on the home the result goes back to. */
    returnTo: z.string().min(1).max(128),
    /** The item on the home's workspace the task was started from: what this node may ask the status of. */
    sceneItemId: sceneItemIdSchema.optional(),
    inputs: z.array(delegatedInputSchema).min(1).max(MESH_INPUTS_MAX).optional(),
    /** How long the sending node serves the files. */
    inputsUntil: instantSchema.optional(),
  })
  .refine((routing) => (routing.inputs === undefined) === (routing.inputsUntil === undefined), {
    error: "files sent along name how long they are served",
    path: ["inputsUntil"],
  });
export type DelegationRouting = z.infer<typeof delegationRoutingSchema>;

export const delegationBriefSchema = z.strictObject({
  goal: z.string().min(1).max(2000),
  /** In the sender's owner's words, for the receiver's owner to recognise the work by. */
  summary: z.string().min(1).max(300),
  /** Paths on the receiver. */
  resources: z.array(taskResourceSchema).min(1).max(8),
  allowedCategories: z.array(effectCategorySchema).max(8),
  /** The fields a program set on the signal that started it, when one did. */
  trigger: z
    .strictObject({
      provider: z.string().min(1).max(80).optional(),
      topic: signalTopicSchema,
      subject: z
        .strictObject({
          type: z.string().min(1).max(80).optional(),
          id: z.string().min(1).max(200).optional(),
          refs: z.record(z.string().min(1).max(80), z.string().max(500)).optional(),
        })
        .optional(),
    })
    .optional(),
  /** What a task somebody asked for now adds, only to a node that advertises `routing`. */
  routing: delegationRoutingSchema.optional(),
});
export type DelegationBrief = z.infer<typeof delegationBriefSchema>;

/** A `result` envelope's payload: the outcome, and what the receiver says it saw. */
export const delegationResultSchema = z.strictObject({
  outcome: z.enum(["succeeded", "failed", "uncertain", "cancelled"]),
  evidence: z.strictObject({
    /** What happened, in the receiver's words; for a refusal, why it did not run. */
    message: z.string().min(1).max(1000),
    /** Whether the task ever ran on the receiver, which is the difference between a refusal and a failure. */
    ran: z.boolean(),
    /**
     * The files the run wrote and offered back, only to a node that advertises `artifacts`. Absent when there were
     * none, and from an older build.
     */
    artifacts: z.array(delegatedArtifactSchema).max(DELEGATED_ARTIFACTS_MAX).optional(),
    /** Why a hand-over was refused, for a node that advertises `routing`; `message` says the same in words. */
    code: routeRejectionCodeSchema.optional(),
  }),
});
export type DelegationResult = z.infer<typeof delegationResultSchema>;

/** The version of the capability summary a node answers `GET /peers/capabilities` with. */
export const PEER_CAPABILITY_SUMMARY_VERSION = 1;
/** The most capability refs one summary lists. An allowance names a handful; anything past this is not a summary. */
export const PEER_CAPABILITY_SUMMARY_MAX = 32;

/**
 * What a paired node says it can run for the peer asking, right now.
 *
 * Only inside what its owner allows that peer: `allowed` says whether there is a live allowance at all, and
 * `capabilities` lists the capability refs that allowance covers, each with whether this node can run it now. `waits`
 * says whether a task the asking peer hands over, which this node cannot run yet, waits here until it can (`true`) or is
 * refused at once (`false`, because this node has not yet heard that the peer reads such a wait). Nothing else — no
 * folders, no other capability, no reason text — so a peer learns no more about the node than its owner gave it.
 * Strict, so a node that adds anything is refused whole rather than read in part. A snapshot: the node checks again
 * when a task is handed over, and that check is the one that decides.
 */
export const peerCapabilitySummarySchema = z.strictObject({
  version: z.literal(PEER_CAPABILITY_SUMMARY_VERSION),
  allowed: z.boolean(),
  waits: z.boolean(),
  capabilities: z
    .array(z.strictObject({ ref: capabilityRefSchema, ready: z.boolean() }))
    .max(PEER_CAPABILITY_SUMMARY_MAX),
});
export type PeerCapabilitySummary = z.infer<typeof peerCapabilitySummarySchema>;
