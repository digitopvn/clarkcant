import { z } from "zod";

import { dataClassSchema } from "./data-class.ts";
import { capabilityRefSchema } from "./grants.ts";
import {
  type EffectCategory,
  conversationIdSchema,
  effectCategorySchema,
  instantSchema,
  nodeIdSchema,
  sceneItemIdSchema,
  taskIdSchema,
} from "./primitives.ts";
import { taskResourceSchema, taskStateSchema } from "./tasks.ts";

/**
 * Choosing which of the person's paired nodes runs a task, and saying where a task is.
 *
 * The node a person is talking to (the home) decides, from what each node it is paired with says about itself, and
 * keeps the decision with its reason. The node chosen (the executor) checks everything again when the task arrives, and
 * its own answer is the one that counts. Nothing here grants anything: a node is a candidate only when its owner already
 * allowed the home to run work there, and a task is handed over once, to one node, never onward.
 *
 * Every shape that crosses between nodes is strict and carries facts about the question asked and nothing else, so a
 * peer learns no more about a node than that node's owner gave it.
 */

/** The version of every peer answer in this module. */
export const MESH_ROUTING_VERSION = 1;

/** How long a node's answer about what it can run now is worth deciding on. */
export const ROUTE_EVIDENCE_MAX_AGE_MS = 60_000;

/** The envelope versions this build speaks, which a peer has to overlap to be handed a routed task. */
export const NODELINK_VERSIONS = { min: 1, max: 2 } as const;

/**
 * What running a task on a node costs its owner. `none`: the models that would do the work run on that node. `metered`:
 * a hosted model or a paid service is used, so it is charged. `unknown`: that node could not tell.
 */
export const routeCostSchema = z.enum(["none", "metered", "unknown"]);
export type RouteCost = z.infer<typeof routeCostSchema>;

/** Least to most: an unknown cost is treated as more than a charge the person knows about. */
const COST_ORDER: readonly RouteCost[] = ["none", "metered", "unknown"];

export function routeCostRank(cost: RouteCost): number {
  return COST_ORDER.indexOf(cost);
}

/** Whether `offered` asks for more than the person accepted. */
export function costExceeds(offered: RouteCost, accepted: RouteCost): boolean {
  return routeCostRank(offered) > routeCostRank(accepted);
}

/**
 * Why a node was not chosen, or why a hand-over was refused. Each is one thing a person can act on, so none stands for
 * two causes:
 *
 * - `NODE_UNKNOWN`: this node is not paired with it, or it is not confirmed.
 * - `NOT_ALLOWED`: its owner has not allowed this node to run work there.
 * - `GRANT_REVOKED`, `GRANT_EXPIRED`: what allowed it was withdrawn, or ran out.
 * - `PROTOCOL_INCOMPATIBLE`: the ClarkCant there is too old (or too new) to take a routed task.
 * - `CAPABILITY_MISSING`, `CAPABILITY_NOT_READY`: it does not have what the task needs, or cannot use it right now.
 * - `DATA_ELSEWHERE`, `DATA_SPLIT`: the data the task needs is not there, or only some of it is.
 * - `DATA_CLASS`: something the task would send is more sensitive than that node may receive.
 * - `DATA_KEPT_HERE`: the person asked that the data stay on this machine.
 * - `ARTIFACT_CHANGED`: a file to be sent is no longer the revision that was approved, or did not arrive as it.
 * - `SUMMARY_STALE`: what that node said it can do has changed since, or was said too long ago.
 * - `TERMS_CHANGED`: it would now cost more than the person accepted.
 * - `UNREACHABLE`: it did not answer.
 * - `AT_CAPACITY`: it is already running as much as it can.
 * - `ONWARD_ROUTING`: the work was handed to this node by another, and is not handed on.
 * - `EARLIER_RUN_UNSETTLED`: the same work was handed over before and how that ended is not known.
 * - `OTHER_NAMED`: the person named another node.
 * - `NOT_PREFERRED`: it could run the task, and another node suits it better.
 */
export const routeRejectionCodeSchema = z.enum([
  "NODE_UNKNOWN",
  "NOT_ALLOWED",
  "GRANT_REVOKED",
  "GRANT_EXPIRED",
  "PROTOCOL_INCOMPATIBLE",
  "CAPABILITY_MISSING",
  "CAPABILITY_NOT_READY",
  "DATA_ELSEWHERE",
  "DATA_SPLIT",
  "DATA_CLASS",
  "DATA_KEPT_HERE",
  "ARTIFACT_CHANGED",
  "SUMMARY_STALE",
  "TERMS_CHANGED",
  "UNREACHABLE",
  "AT_CAPACITY",
  "ONWARD_ROUTING",
  "EARLIER_RUN_UNSETTLED",
  "OTHER_NAMED",
  "NOT_PREFERRED",
]);
export type RouteRejectionCode = z.infer<typeof routeRejectionCodeSchema>;

/** Why the node that was chosen was. */
export const routeReasonCodeSchema = z.enum([
  /** The person named it. */
  "NAMED",
  /** Only it can do what the task needs. */
  "ONLY_CAPABILITY",
  /** Only it holds the data the task needs. */
  "ONLY_DATA",
  /** The others that could have taken it cannot right now. */
  "ONLY_AVAILABLE",
  /** Nothing sends the task anywhere else, so it stays where it was asked for. */
  "STAYS_HERE",
  /** More than one could, and it costs least. */
  "LOWEST_COST",
]);
export type RouteReasonCode = z.infer<typeof routeReasonCodeSchema>;

/** What a node is called where the person reads it: the name it gave itself, or its id. */
const nodeLabelSchema = z.string().min(1).max(128);

export const routeRejectionSchema = z.strictObject({
  nodeId: z.string().min(1).max(128),
  label: nodeLabelSchema,
  code: routeRejectionCodeSchema,
  /** One plain sentence. */
  why: z.string().min(1).max(500),
});
export type RouteRejection = z.infer<typeof routeRejectionSchema>;

/** A routing decision as the home records it: where the task goes, why, and which nodes were passed over and why. */
export const routeDecisionSchema = z.strictObject({
  /** Absent when no node may run it; `code` then says why. */
  chosen: z.strictObject({ nodeId: nodeIdSchema, label: nodeLabelSchema, here: z.boolean() }).optional(),
  code: z.union([routeReasonCodeSchema, routeRejectionCodeSchema]),
  /** One plain sentence, in the owner's language. */
  reason: z.string().min(1).max(500),
  cost: routeCostSchema,
  rejected: z.array(routeRejectionSchema).max(64),
  decidedAt: instantSchema,
});
export type RouteDecision = z.infer<typeof routeDecisionSchema>;

/* ------------------------------------------------------------------ *
 * What the home asks a paired node before it hands a task over
 * ------------------------------------------------------------------ */

const protocolWindowSchema = z.strictObject({ min: z.int().positive(), max: z.int().positive() });
export type ProtocolWindow = z.infer<typeof protocolWindowSchema>;

/** Whether two nodes share an envelope version. */
export function protocolsOverlap(a: ProtocolWindow, b: ProtocolWindow): boolean {
  return a.min <= b.max && b.min <= a.max;
}

/** The question: could you run this task for me now? It names paths and effects, never the goal or a file's contents. */
export const peerReadinessRequestSchema = z.strictObject({
  v: z.literal(MESH_ROUTING_VERSION),
  protocol: protocolWindowSchema,
  capabilityRef: capabilityRefSchema,
  resources: z.array(taskResourceSchema).min(1).max(8),
  allowedCategories: z.array(effectCategorySchema).max(8),
  /** The most sensitive class anything the task sends would carry. */
  dataClass: dataClassSchema,
});
export type PeerReadinessRequest = z.infer<typeof peerReadinessRequestSchema>;

/** Whether the asking node may run work here at all, and if not, whether it once could. */
export const peerAuthoritySchema = z.enum(["allowed", "not-allowed", "revoked", "expired"]);
export type PeerAuthority = z.infer<typeof peerAuthoritySchema>;

/**
 * The answer: facts about the question asked, inside what this node's owner allows the asking node.
 *
 * `resources` answers each path in the order it was asked, `true` only for one the owner allowed that node to use that
 * way and that exists; a path that does not exist and one that is not allowed are the same answer. When the asking node
 * is not allowed at all, every other fact is the closed one, so it learns nothing by asking.
 *
 * `revision` is an opaque digest of what the owner allows the asking node and what is there for it. The hand-over
 * carries it back, and a node where that is different by then refuses the task instead of running it on terms nobody
 * saw. How busy the node is, whether a capability it has is loaded yet and what running costs are not part of it: they
 * are looked at again when the task arrives.
 */
export const peerReadinessSchema = z.strictObject({
  v: z.literal(MESH_ROUTING_VERSION),
  protocol: protocolWindowSchema,
  authority: peerAuthoritySchema,
  capability: z.enum(["ready", "not-ready", "missing"]),
  resources: z.array(z.boolean()).max(8),
  dataClassAllowed: z.boolean(),
  atCapacity: z.boolean(),
  cost: routeCostSchema,
  revision: z.string().regex(/^[0-9a-f]{32}$/),
  answeredAt: instantSchema,
});
export type PeerReadiness = z.infer<typeof peerReadinessSchema>;

/* ------------------------------------------------------------------ *
 * What a paired node says about a task it was handed, and about a scene item
 * ------------------------------------------------------------------ */

/** What is known of the effects a task had outside its node, as counts: a peer is never told what each one was. */
export const taskEffectCountsSchema = z.strictObject({
  /** Sent, with no confirmation yet. */
  submitted: z.int().nonnegative(),
  confirmed: z.int().nonnegative(),
  /** Sent, and nobody can say whether it happened. */
  unknown: z.int().nonnegative(),
});
export type TaskEffectCounts = z.infer<typeof taskEffectCountsSchema>;

/**
 * What the node that ran a task says about it when the node that handed it over asks by the original id. `known` is
 * false for a task that was never recorded there and for one another node handed over: the same answer for both.
 */
export const peerTaskReportSchema = z.strictObject({
  v: z.literal(MESH_ROUTING_VERSION),
  known: z.boolean(),
  state: taskStateSchema.optional(),
  /** Whether the task did anything there before it reached this state. */
  ran: z.boolean().optional(),
  message: z.string().min(1).max(1000).optional(),
  effects: taskEffectCountsSchema.optional(),
  updatedAt: instantSchema.optional(),
  answeredAt: instantSchema,
});
export type PeerTaskReport = z.infer<typeof peerTaskReportSchema>;

/** Where a scene item's work stands, without what the item shows or where it is. */
export const sceneItemWorkStatusSchema = z.enum(["waiting", "running", "succeeded", "failed", "uncertain", "cancelled"]);
export type SceneItemWorkStatus = z.infer<typeof sceneItemWorkStatusSchema>;

/**
 * What the node a workspace lives on tells a paired node about one item: the status of the work that very node runs for
 * it, and nothing of the scene. `known` is false for every other item, one that does not exist included.
 */
export const peerSceneItemStatusSchema = z.strictObject({
  v: z.literal(MESH_ROUTING_VERSION),
  known: z.boolean(),
  status: sceneItemWorkStatusSchema.optional(),
  /** Set when the item was taken off the scene; the work it stood for is unaffected. */
  onScene: z.boolean().optional(),
  updatedAt: instantSchema.optional(),
  answeredAt: instantSchema,
});
export type PeerSceneItemStatus = z.infer<typeof peerSceneItemStatusSchema>;

/* ------------------------------------------------------------------ *
 * Asking for a task to be placed
 * ------------------------------------------------------------------ */

/** A relative path inside the first place the task may write, with nothing that could lead out of it. */
export const placeInSchema = z
  .string()
  .min(1)
  .max(240)
  .refine(
    (value) =>
      !/[\\:\p{Cc}]/u.test(value) &&
      !value.startsWith("/") &&
      value.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git"),
    { error: "must be a relative path inside the task's folder" },
  );

/** One file to send with a task: the exact revision the person approved, named by its digest. */
export const meshInputSchema = z.strictObject({
  artifactId: z.string().min(1).max(128),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  /** Where to put it in the folder or repository the task changes; absent leaves it beside the task to be read. */
  placeIn: placeInSchema.optional(),
});
export type MeshInput = z.infer<typeof meshInputSchema>;

/** The most files sent with one task, the same bound as the files it brings back. */
export const MESH_INPUTS_MAX = 8;

/** A request to run a task on whichever of the person's nodes suits it, or on the one they named. */
export const meshTaskRequestSchema = z.strictObject({
  conversationId: conversationIdSchema,
  goal: z.string().min(1).max(2000),
  resources: z.array(taskResourceSchema).min(1).max(8),
  /** Absent: reading when nothing is written, reading and writing files otherwise. */
  allowedCategories: z.array(effectCategorySchema).max(8).optional(),
  /** The node the person named, by its id or the name it goes by. */
  node: z.string().min(1).max(128).optional(),
  /** The scene item the request was made from. */
  sceneItemId: sceneItemIdSchema.optional(),
  inputs: z.array(meshInputSchema).max(MESH_INPUTS_MAX).optional(),
  /** Nothing of this machine's leaves it for this task. Only ever narrows. */
  keepHere: z.boolean().optional(),
  /** The most the person accepts it to cost; anything more asks them first. */
  acceptedCost: routeCostSchema.optional(),
  /** The most bytes of files the task may bring back. */
  maxArtifactBytes: z.int().positive().max(16 * 1024 * 1024).optional(),
});
export type MeshTaskRequest = z.infer<typeof meshTaskRequestSchema>;

/** The effects a task gets when its request names none: only what its folders need. */
export function defaultCategoriesFor(resources: MeshTaskRequest["resources"]): EffectCategory[] {
  const writes = resources.some((resource) => resource.kind === "repository" || resource.access === "write");
  return writes ? ["read", "local-write"] : ["read"];
}

/* ------------------------------------------------------------------ *
 * Where a task is
 * ------------------------------------------------------------------ */

const placementNodeSchema = z.strictObject({ nodeId: nodeIdSchema, label: nodeLabelSchema, here: z.boolean() });

export const placementFileSchema = z.strictObject({
  artifactId: z.string().min(1).max(128),
  name: z.string().min(1).max(200),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  sizeBytes: z.int().nonnegative(),
  /** `sent` with the task, or `returned` by it. */
  direction: z.enum(["sent", "returned"]),
  state: z.enum(["offered", "accepted", "refused", "received", "failed"]),
  /** The node the file comes from, whose copy stays the authoritative one. */
  originNodeId: nodeIdSchema,
});
export type PlacementFile = z.infer<typeof placementFileSchema>;

/** What a person may do about a task on a node that is not answering. Never a second run, and never another node. */
export const placementOptionSchema = z.enum(["wait", "reconcile", "stop"]);
export type PlacementOption = z.infer<typeof placementOptionSchema>;

/**
 * Where a task runs and what is known of it, read from what this node recorded. Reading it asks no other node.
 */
export const taskPlacementSchema = z.strictObject({
  taskId: taskIdSchema,
  state: taskStateSchema,
  runsOn: placementNodeSchema,
  /** The node that handed the task here, on the node that runs it. */
  handedOverBy: placementNodeSchema.optional(),
  /** One plain sentence: where it runs, and its last known state with how old that is. */
  sentence: z.string().min(1).max(800),
  decision: routeDecisionSchema.optional(),
  /** What the hand-over went under, and whether it is still in force. */
  grant: z.strictObject({ grantId: z.string().min(1).max(128), state: z.enum(["live", "revoked", "expired"]) }).optional(),
  /** Where the result comes back to. */
  returnTo: z.strictObject({ nodeId: nodeIdSchema, conversationId: conversationIdSchema }).optional(),
  files: z.array(placementFileSchema).max(32),
  /** The last thing the other node said about the task, and when. */
  lastKnown: z
    .strictObject({ state: taskStateSchema, at: instantSchema, ageMs: z.int().nonnegative(), effects: taskEffectCountsSchema.optional() })
    .optional(),
  /** Whether that node is answering, as far as this node knows. Absent for a task that runs here. */
  answering: z.boolean().optional(),
  options: z.array(placementOptionSchema).max(3),
  sceneItemId: sceneItemIdSchema.optional(),
});
export type TaskPlacement = z.infer<typeof taskPlacementSchema>;
