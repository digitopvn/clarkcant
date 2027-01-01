import { type GrantScope, type Instant, type PermissionGrant, grantScopeSchema, machineSurfaceOf, personOnlyRefusal } from "@clarkcant/contracts";
import { createGrantFromOffer, readGrantOffer } from "@clarkcant/core";
import { appendAuditEvent } from "@clarkcant/storage";

import type { NodeServices } from "../services.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail } from "./http.ts";

/**
 * "Remember this", given with a yes on a card that offers it.
 *
 * It outlives the operation it was given on, so it is taken only from the owner's own surface. The request names a
 * length of time and nothing else: what is remembered is the offer the node stored when it wrote the card.
 */
export function readRemember(
  request: GatewayRequest,
  value: unknown,
): { ok: true; remember?: GrantScope } | { ok: false; response: GatewayResponse } {
  if (value === undefined) return { ok: true };
  const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
  if (surface !== undefined) {
    const refusal = personOnlyRefusal(surface, request.method, request.path);
    return { ok: false, response: fail(403, refusal.code, refusal.message, { surface }) };
  }
  const scope = grantScopeSchema.safeParse(value);
  return scope.success
    ? { ok: true, remember: scope.data }
    : { ok: false, response: fail(400, "INVALID_SCHEMA", "remember must be one of the lengths the approval offers") };
}

export function mayRemember(
  services: Pick<NodeServices, "runtime">,
  input: { approvalId: string; decision: "granted" | "denied"; remember?: GrantScope; principal: { principalId: string } },
): boolean {
  const owner = services.runtime.identity.ownerPrincipalId;
  return (
    input.decision === "granted" &&
    input.remember !== undefined &&
    input.principal.principalId === owner &&
    readGrantOffer(services.runtime.db, input.approvalId, owner)?.scopes.includes(input.remember) === true
  );
}

export function rememberApproval(
  services: Pick<NodeServices, "runtime" | "conductor">,
  input: { approvalId: string; conversationId: string; scope: GrantScope; at: Instant },
): PermissionGrant | undefined {
  const { db, identity } = services.runtime;
  const grant = createGrantFromOffer(
    { db, newId: services.conductor.newId, now: () => input.at },
    { approvalId: input.approvalId, principalId: identity.ownerPrincipalId, scope: input.scope, conversationId: input.conversationId },
  );
  if (grant === undefined) return undefined;
  appendAuditEvent(db, {
    auditId: services.conductor.newId("audit"),
    principalId: identity.ownerPrincipalId,
    nodeId: identity.nodeId,
    kind: "approval",
    summary: `saved permission ${grant.grantId} (${grant.scope}, ${grant.effectCategory})`,
    outcome: "done",
    ref: grant.grantId,
    at: input.at,
  });
  return grant;
}

export const REMEMBER_NOT_OFFERED = Object.freeze({
  ok: false as const,
  code: "REMEMBER_NOT_OFFERED",
  message: "this approval does not offer to remember the answer, so nothing was decided",
});
