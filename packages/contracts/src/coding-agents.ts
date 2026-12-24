import { z } from "zod";

import { commandIsolationSchema } from "./execution.ts";
import { instantSchema, taskIdSchema } from "./primitives.ts";
import { runtimeDescriptorSchema } from "./runtime-fabric.ts";

/**
 * Coding agents a person has installed on this node, and how much they may touch when Clark starts one.
 *
 * Nothing here names an agent: which ones exist is what a node found, and a name is data shown beside a run.
 */

/** The setting holding the launch posture. Written only by the person, through the host's own settings route. */
export const CODING_AGENT_POSTURE_PREFERENCE = "execution.codingAgentPosture";

/**
 * How a coding agent is started.
 *
 * `restricted`: the agent's own restricted mode, writing only inside the working copy made for its run; anything more
 * is asked of the person where the agent hands its questions over, and refused where it does not. `own-copy`: the agent
 * runs commands without a question about each, and the operating system keeps its process in that copy; where it cannot,
 * nothing starts. `full-access`: the agent runs with the person's own access to this machine, still in a working copy of
 * its own.
 */
export const codingAgentPostureSchema = z.enum(["restricted", "own-copy", "full-access"]);
export type CodingAgentPosture = z.infer<typeof codingAgentPostureSchema>;
/** What an agent gets on a machine whose owner chose nothing. The owner's execution policy still decides whether it starts. */
export const DEFAULT_CODING_AGENT_POSTURE: CodingAgentPosture = "full-access";

/** What a stored choice means. One this build cannot read was meant to say something, so it gives the least and not the default. */
export const codingAgentPostureOf = (stored: unknown): CodingAgentPosture =>
  stored === undefined ? DEFAULT_CODING_AGENT_POSTURE : codingAgentPostureSchema.safeParse(stored).data ?? "restricted";

/** The one of two that lets an agent touch less. A run never gets more than either. */
export function narrowerCodingAgentPosture(one: CodingAgentPosture, other: CodingAgentPosture): CodingAgentPosture {
  const order = codingAgentPostureSchema.options;
  return order.indexOf(one) <= order.indexOf(other) ? one : other;
}

/**
 * What a node found for one agent it knows how to run.
 *
 * `not-signed-in` comes from the agent's own status command, never from reading where it keeps its sign-in. `unknown`
 * is an agent that is installed but did not answer: it is not offered as if it were ready.
 */
export const codingAgentStateSchema = z.enum(["available", "not-installed", "not-signed-in", "unsupported", "unknown"]);
export type CodingAgentState = z.infer<typeof codingAgentStateSchema>;

/**
 * What the operating system keeps this agent's process to on this machine, as the node found by trying it.
 *
 * `restricted`: it is kept in its copy at the narrowest setting too, besides keeping to its own limits. `ownCopy`: it can
 * be let work freely there. `linkedSettings` names the parts of its settings that are links, which nothing here can keep
 * it from replacing, and which is then why it cannot. `needsHold`: it has no limits of its own, so where it cannot be
 * held only full access starts it.
 */
export const codingAgentHeldSchema = z.strictObject({
  restricted: z.boolean(),
  ownCopy: z.boolean(),
  linkedSettings: z.array(z.string().min(1).max(255)).max(20).optional(),
  needsHold: z.boolean().optional(),
});
export type CodingAgentHeld = z.infer<typeof codingAgentHeldSchema>;

export const codingAgentStatusSchema = z.strictObject({
  descriptor: runtimeDescriptorSchema,
  state: codingAgentStateSchema,
  /** Only for one that is ready: nothing was tried with any other. */
  held: codingAgentHeldSchema.optional(),
});
export type CodingAgentStatus = z.infer<typeof codingAgentStatusSchema>;

/**
 * `GET /coding-agents`: the agents this node looked for, the posture the next run starts in, and whether this machine can
 * keep any process inside a folder at all.
 */
export const codingAgentsResponseSchema = z.strictObject({
  posture: codingAgentPostureSchema,
  isolation: commandIsolationSchema,
  agents: z.array(codingAgentStatusSchema).max(16),
});
export type CodingAgentsResponse = z.infer<typeof codingAgentsResponseSchema>;

/**
 * One separate copy of a project that a coding agent worked in and that is still on this machine.
 *
 * Found on disk, not in the records: it outlives the conversation it was made for, and then nothing says what it was for
 * any more, so `goal` and `agent` are absent. Its own id is that of the task it was made for.
 */
export const codingAgentCopySchema = z.strictObject({
  copyId: taskIdSchema,
  project: z.string().min(1).max(255),
  goal: z.string().min(1).max(300).optional(),
  agent: z.string().min(1).max(120).optional(),
  /** Where it is, on the machine the node runs on. */
  path: z.string().min(1).max(4_096),
  branch: z.string().min(1).max(255).optional(),
  /** An agent works in it, or work that goes on in it waits. It cannot be removed until that is over. */
  inUse: z.boolean(),
  bytes: z.number().int().nonnegative(),
  /** Whether everything was counted. A copy with very many files is at least that large. */
  bytesExact: z.boolean(),
  changedAt: instantSchema.optional(),
  /**
   * What is in it and nowhere in the project: changed files, and commits no other branch has. Those commits stay in the
   * project on `branch`; with no branch they go with the copy. `ignoredWork` are files and folders that Git ignores and no
   * tool makes again, such as a local environment file, with the first of their names; `ignored` says that there are others,
   * such as build output. Absent when Clark could not read what it holds.
   */
  onlyHere: z.strictObject({
    files: z.number().int().nonnegative(), commits: z.number().int().nonnegative(), ignored: z.boolean(),
    ignoredWork: z.strictObject({ count: z.number().int().positive(), names: z.array(z.string().min(1).max(200)).min(1).max(5) }).optional(),
  }).optional(),
  /** What a removal is agreed to: the copy as it was read here. */
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
});
export type CodingAgentCopy = z.infer<typeof codingAgentCopySchema>;

/** `GET /coding-agents/copies`, last changed first. `omitted` counts those left out of a very long list. */
export const codingAgentCopiesResponseSchema = z.strictObject({
  copies: z.array(codingAgentCopySchema).max(200),
  omitted: z.number().int().nonnegative(),
});
export type CodingAgentCopiesResponse = z.infer<typeof codingAgentCopiesResponseSchema>;

/** Whether removing a copy takes something away that is nowhere else, or that nobody could read. */
export function codingAgentCopyHoldsWork({ onlyHere }: Pick<CodingAgentCopy, "onlyHere">): boolean {
  return onlyHere === undefined || onlyHere.files > 0 || onlyHere.commits > 0 || onlyHere.ignoredWork !== undefined;
}

/** `POST /coding-agents/copies/:copyId/remove`. `discard` says that the person was told what is only there, and chose it. */
export const removeCodingAgentCopySchema = z.strictObject({ digest: codingAgentCopySchema.shape.digest, discard: z.boolean() });
