import {
  type ApprovalStanding, approvalStandingSchema, machineSurfaceOf, personOnlyRefusal, standingOffer,
} from "@clarkcant/contracts";

import type { NodeServices } from "../services.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail } from "./http.ts";

/**
 * The standing answer a person may give with their yes (`approval-standing.ts` in the contracts), at the two routes that
 * decide an approval. It outlives the operation it was given on, so it is taken only from the owner's own surface, and
 * only on an approval the host itself wrote the offer into.
 */
export function readStanding(
  request: GatewayRequest,
  value: unknown,
): { ok: true; standing?: ApprovalStanding } | { ok: false; response: GatewayResponse } {
  if (value === undefined) return { ok: true };
  const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
  if (surface !== undefined) {
    const refusal = personOnlyRefusal(surface, request.method, request.path);
    return { ok: false, response: fail(403, refusal.code, refusal.message, { surface }) };
  }
  const standing = approvalStandingSchema.safeParse(value);
  return standing.success
    ? { ok: true, standing: standing.data }
    : { ok: false, response: fail(400, "INVALID_SCHEMA", "standing must be one of the answers the approval offers") };
}

export function mayAnswerForGood(
  services: Pick<NodeServices, "runtime">,
  input: { standing?: ApprovalStanding; decision: "granted" | "denied"; digest: string; principal: { principalId: string } },
): boolean {
  return (
    input.decision === "granted" &&
    input.standing === standingOffer(input.digest) &&
    input.principal.principalId === services.runtime.identity.ownerPrincipalId
  );
}

export const STANDING_NOT_OFFERED = Object.freeze({
  ok: false as const,
  code: "STANDING_NOT_OFFERED",
  message: "this approval does not offer an answer for every later command, so nothing was decided",
});
