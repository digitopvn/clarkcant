import { z } from "zod";

import { commandIsolationSchema } from "./execution.ts";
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
export const DEFAULT_CODING_AGENT_POSTURE: CodingAgentPosture = "restricted";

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
 * it from replacing, and which is then why it cannot.
 */
export const codingAgentHeldSchema = z.strictObject({
  restricted: z.boolean(),
  ownCopy: z.boolean(),
  linkedSettings: z.array(z.string().min(1).max(255)).max(20).optional(),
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
