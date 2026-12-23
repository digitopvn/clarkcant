import { z } from "zod";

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
 * is asked of the person where the agent hands its questions over, and refused where it does not. `full-access`: the
 * agent runs with the person's own access to this machine, still in a working copy of its own.
 */
export const codingAgentPostureSchema = z.enum(["restricted", "full-access"]);
export type CodingAgentPosture = z.infer<typeof codingAgentPostureSchema>;
export const DEFAULT_CODING_AGENT_POSTURE: CodingAgentPosture = "restricted";

/**
 * What a node found for one agent it knows how to run.
 *
 * `not-signed-in` comes from the agent's own status command, never from reading where it keeps its sign-in. `unknown`
 * is an agent that is installed but did not answer: it is not offered as if it were ready.
 */
export const codingAgentStateSchema = z.enum(["available", "not-installed", "not-signed-in", "unsupported", "unknown"]);
export type CodingAgentState = z.infer<typeof codingAgentStateSchema>;

export const codingAgentStatusSchema = z.strictObject({
  descriptor: runtimeDescriptorSchema,
  state: codingAgentStateSchema,
});
export type CodingAgentStatus = z.infer<typeof codingAgentStatusSchema>;

/** `GET /coding-agents`: the agents this node looked for, and the posture the next run starts in. */
export const codingAgentsResponseSchema = z.strictObject({
  posture: codingAgentPostureSchema,
  agents: z.array(codingAgentStatusSchema).max(16),
});
export type CodingAgentsResponse = z.infer<typeof codingAgentsResponseSchema>;
