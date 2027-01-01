import type { PairingJoinAnswer } from "@clarkcant/contracts";

import type { Exposure } from "../exposure.ts";
import { type JoinRefusalCode, joinWithCode, pairedMachine, pairingSelf, reachableEndpoint } from "../pairing-join.ts";
import type { PairingDeps } from "../peers.ts";
import { type GatewayRequest, type GatewayResponse, fail, json, readJson } from "./http.ts";

/**
 * `POST /peers/join`: use a pairing code from another machine on this one.
 *
 * The person's own act, behind their token like every route that decides something about this machine. What the code
 * said is not repeated in a refusal, so it does not end up wherever refusals are kept.
 */
export interface PairingJoinRouteDeps {
  pairing: PairingDeps;
  exposure: Exposure;
  request: GatewayRequest;
  fetchImpl?: typeof fetch;
}

const STATUS: Record<JoinRefusalCode, number> = {
  CODE_UNREADABLE: 400,
  ENDPOINT_NEEDED: 400,
  OWN_INVITE: 409,
  FINGERPRINT_MISMATCH: 409,
  COMPARISON_MISSING: 409,
  INVITE_UNKNOWN: 409,
  INVITE_EXPIRED: 409,
  INVITE_ALREADY_CLAIMED: 409,
  NODE_ID_TAKEN: 409,
  REFUSED: 502,
  UNREACHABLE: 502,
};

export async function handlePairingJoinRoutes(deps: PairingJoinRouteDeps): Promise<GatewayResponse | undefined> {
  const { pairing, request } = deps;
  if (request.method !== "POST" || request.path !== "/peers/join") return undefined;
  const parsed = readJson(request);
  if (!parsed.ok) return parsed.response;
  const { code, endpoint } = parsed.value;
  if (typeof code !== "string" || (endpoint !== undefined && typeof endpoint !== "string")) {
    return fail(400, "INVALID_SCHEMA", "joining needs the code the other machine shows, and may carry this machine's address");
  }
  const own = endpoint === undefined || endpoint.trim() === "" ? reachableEndpoint(deps.exposure, request.headers.host) : endpoint;
  const joined = await joinWithCode(pairing, { code, endpoint: own }, deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl });
  if (!joined.ok) return fail(STATUS[joined.code], joined.code, joined.message);
  const answer: PairingJoinAnswer = { self: pairingSelf(pairing, own), peer: pairedMachine(joined.peer) };
  return { ...json(201, answer), cache: "no-store" };
}
