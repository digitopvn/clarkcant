/**
 * `/conversations/:id/diff-anchor`: the diff the person has open and the line they point at (`diff-anchor/pointer.ts`).
 *
 * The person's own hand only (`isPersonOnlyRoute`): what "this line" means is not for an agent or a relay to set.
 */
import { diffAnchorRequestSchema, machineSurfaceOf, MACHINE_SURFACE_HEADER, personOnlyRefusal } from "@clarkcant/contracts";
import { getConversation } from "@clarkcant/storage";

import type { GatewayRequest, GatewayResponse } from "../gateway.ts";
import { dropPointer, pointAtLine, pointerState, type PointerHost } from "../diff-anchor/pointer.ts";
import { fail, readJson } from "./http.ts";

const uncached = (body: unknown): GatewayResponse => ({ status: 200, cache: "no-store", body });

export async function handleDiffAnchorRoutes(input: {
  services: PointerHost;
  request: GatewayRequest;
  segments: readonly string[];
}): Promise<GatewayResponse | undefined> {
  const { services, request, segments } = input;
  if (segments.length !== 3 || segments[0] !== "conversations" || segments[2] !== "diff-anchor") return undefined;
  const surface = machineSurfaceOf(request.headers[MACHINE_SURFACE_HEADER]);
  if (surface !== undefined) {
    const refusal = personOnlyRefusal(surface, request.method, request.path);
    return fail(403, refusal.code, refusal.message, { surface });
  }
  const conversationId = segments[1] ?? "";
  const conversation = getConversation(services.runtime.db, conversationId);
  if (!conversation || conversation.homeNodeId !== services.runtime.identity.nodeId) {
    return fail(404, "RESOURCE_NOT_FOUND", "this conversation is not here");
  }
  if (request.method === "GET") return uncached(pointerState(services, conversationId));
  if (request.method === "DELETE") {
    dropPointer(services, conversationId);
    return uncached({});
  }
  if (request.method !== "POST") return fail(405, "METHOD_NOT_ALLOWED", `${request.method} is not supported here`);
  const body = readJson(request);
  if (!body.ok) return body.response;
  const asked = diffAnchorRequestSchema.safeParse(body.value);
  if (!asked.success || asked.data.binding.conversationId !== conversationId) {
    return fail(400, "INVALID_SCHEMA", "Name the line by the revision of the diff that was shown in this conversation.");
  }
  return uncached(await pointAtLine(services, conversationId, asked.data));
}
