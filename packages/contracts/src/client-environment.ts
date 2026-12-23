import { z } from "zod";

import { workspaceScopeIdSchema } from "./web-session.ts";

/**
 * What is where.
 *
 * A page connected to a home server sees three different machines at once: the browser it runs in, the server that does
 * the work, and any computer paired with that server. Each offers different things, and an interface that merged them
 * would offer a microphone the server does not have or a project folder the laptop cannot see. So the node reports only
 * itself and its paired nodes here, the page works out what its own browser offers, and neither speaks for the other.
 */

/** Raised when a field changes meaning. A page reads fields it does not know as absent, and says so. */
export const NODE_ENVIRONMENT_VERSION = 1;

const resourceStateSchema = z.object({
  available: z.boolean(),
  /** Why not, in the node's words. Absent when it is available. */
  reason: z.string().max(400).optional(),
});

export const nodeEnvironmentSchema = z.object({
  version: z.number().int().min(1),
  node: z.object({ nodeId: z.string(), label: z.string(), platform: z.string(), clarkVersion: z.string().optional() }),
  workspaceId: workspaceScopeIdSchema,
  /** Whether this process has a screen or an audio device of its own. A server has neither, and works without them. */
  headless: z.boolean(),
  resources: z.object({
    projects: resourceStateSchema.extend({ count: z.number().int().min(0) }),
    /** Runs commands and background work on the node's own disk. */
    commands: resourceStateSchema,
    terminals: resourceStateSchema,
    model: resourceStateSchema,
    voice: resourceStateSchema,
  }),
  /** Other computers paired with this one. What each can do is asked of it, not assumed from its being paired. */
  pairedNodes: z
    .array(z.object({ nodeId: z.string(), label: z.string(), reachable: z.boolean().optional() }))
    .max(200),
});
export type NodeEnvironment = z.infer<typeof nodeEnvironmentSchema>;

/** The things a browser may offer. Reported by the page to the person, never to the node. */
export const BROWSER_CAPABILITIES = [
  "microphone",
  "camera",
  "clipboard",
  "file-picker",
  "screen-capture",
  "notifications",
] as const;
export type BrowserCapability = (typeof BROWSER_CAPABILITIES)[number];

/**
 * `ask` is supported and will prompt on first use. `insecure` is a browser that has it but withholds it from a page
 * opened over plain http from another machine, which is the usual reason a microphone is missing on a home server.
 */
export type BrowserCapabilityState = "available" | "ask" | "denied" | "insecure" | "unsupported";

/** Whether a node speaks an environment version this page understands. */
export function environmentVersionFit(reported: number): "ok" | "node-newer" {
  return reported <= NODE_ENVIRONMENT_VERSION ? "ok" : "node-newer";
}
