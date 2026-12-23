import { codingAgentsResponseSchema } from "@clarkcant/contracts";

import { readCodingAgents } from "../coding-agents/host.ts";
import type { NodeServices } from "../services.ts";
import { type GatewayRequest, type GatewayResponse, fail, json } from "./http.ts";

/**
 * `GET /coding-agents`: which coding agents this node found installed, whether each can be handed work, and how much
 * the next run may touch. Looks again on every request, asks each only for its version and whether it is signed in, and
 * starts no session. How much they may touch is changed as the registered preference it is, by the person only.
 */
export async function handleCodingAgentRoutes(deps: {
  services: Pick<NodeServices, "codingAgents">; request: GatewayRequest; segments: string[];
}): Promise<GatewayResponse | undefined> {
  const { services, request, segments } = deps;
  if (segments.length !== 1 || segments[0] !== "coding-agents" || request.method !== "GET") return undefined;
  if (services.codingAgents === undefined) return fail(503, "CODING_AGENTS_UNAVAILABLE", "this node runs no coding agents");
  return json(200, codingAgentsResponseSchema.parse(await readCodingAgents(services.codingAgents, true)));
}
