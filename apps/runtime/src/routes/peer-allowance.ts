import { type Instant, type PeerAllowanceAnswer, type PeerAllowanceChoices, WEB_SESSION_ERRORS, isPersonOnlyRoute, machineSurfaceOf, peerAllowanceRequestSchema, personOnlyRefusal } from "@clarkcant/contracts";
import { getPeer, livePeerAllowance } from "@clarkcant/storage";

import { confirmedPeer } from "../delegation.ts";
import { worksHere } from "../pairing-join.ts";
import {
  type PeerWorkDeps, type PeerWorkLeft, allowPeerWork, allowedPaths, conversationForPeerWork, keepingWhatWasNotChanged, offeredPlaces, readPlaces, restorePeerWork, withdrawPeerWork,
} from "../peer-allowance.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail, json, readJson } from "./http.ts";

/**
 * `/peers/{nodeId}/allowance`: what a paired machine may do on this one, read, written and withdrawn by the person.
 *
 * The press beside the sentence they can say to Clark, on the same function. A paired machine holds a token of its own that
 * opens none of this, and a program or an agent carrying the person's is refused by the surface it came through.
 */
export interface PeerAllowanceRouteDeps {
  work: PeerWorkDeps;
  /** Every folder this node works in. A machine is let into nothing else. */
  roots: () => readonly string[];
  now: () => Instant;
  request: GatewayRequest;
  segments: string[];
}

export function handlePeerAllowanceRoutes(deps: PeerAllowanceRouteDeps): GatewayResponse | undefined {
  const { work, request, segments } = deps;
  const { db, identity } = work;
  if (segments.length !== 3 || segments[0] !== "peers" || segments[2] !== "allowance") return undefined;
  const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
  if (surface !== undefined && isPersonOnlyRoute(request.method, request.path)) {
    const { code, message } = personOnlyRefusal(surface, request.method, request.path);
    return fail(403, code, message, { surface });
  }
  const peerNodeId = segments[1] ?? "";
  const peer = getPeer(db, peerNodeId);
  if (!["GET", "PUT", "DELETE"].includes(request.method)) return undefined;
  if (peer === undefined || !confirmedPeer(db, peerNodeId)) return fail(404, "PEER_UNKNOWN", "no trusted peer with that id is paired with this node");
  const answer = (left: PeerWorkLeft): GatewayResponse =>
    json(200, { worksHere: worksHere(db, peer, deps.now()), ...left } satisfies PeerAllowanceAnswer);

  if (request.method === "GET") {
    return json(200, {
      worksHere: worksHere(db, peer, deps.now()), projects: offeredPlaces(db, identity.nodeId, deps.roots(), work.dataDir),
    } satisfies PeerAllowanceChoices);
  }

  if (request.method === "DELETE") {
    const left = withdrawPeerWork(work, peerNodeId);
    return left === undefined ? fail(404, "NOTHING_ALLOWED", "that peer was not allowed to run work here") : answer(left);
  }

  const parsed = readJson(request);
  if (!parsed.ok) return parsed.response;
  const read = peerAllowanceRequestSchema.safeParse(parsed.value);
  if (!read.success) return fail(400, "INVALID_SCHEMA", "send every folder that peer may work in, as places: [{ path, readOnly }], or restore: true right after withdrawing");
  if ("restore" in read.data) {
    const restored = restorePeerWork(work, peerNodeId);
    if (restored === "holds-data") {
      return fail(400, "FOLDER_HOLDS_DATA", "what that peer was allowed before takes in the folder of Clark's own data, so it is not given again");
    }
    return restored === "restored"
      ? answer({ stopped: 0, going: 0 })
      : fail(409, "NOTHING_TO_RESTORE", "nothing that peer was allowed in this pairing was withdrawn, or it has run out since");
  }
  const { places } = read.data;
  if (request.webSession !== undefined) {
    // A folder somebody writes in a browser is one on the device in their hands. From there it is one of this node's
    // projects, or a folder that peer already has.
    const known = new Set([...offeredPlaces(db, identity.nodeId, deps.roots(), work.dataDir).map(({ path }) => path), ...allowedPaths(db, peerNodeId, deps.now())]);
    if (places.some(({ path }) => !known.has(path))) {
      return fail(422, WEB_SESSION_ERRORS.localPath, "from a browser, choose among the projects this node knows; another folder is named on the computer itself");
    }
  }
  // A folder it already had that can no longer be given, gone or now taking in Clark's data, is left out rather than
  // standing in the way of the others: that only takes away.
  const former = new Set(allowedPaths(db, peerNodeId, deps.now()));
  const usable = places.filter((place) => !former.has(place.path) || readPlaces([place], deps.roots(), work.dataDir).ok);
  const chosen = readPlaces(usable.length === 0 ? places : usable, deps.roots(), work.dataDir);
  if (!chosen.ok) {
    const why = {
      FOLDER_MISSING: `there is no folder at ${chosen.path}`,
      FOLDER_NOT_OURS: `${chosen.path} is not inside a folder this node works in`,
      FOLDER_HOLDS_DATA: `${chosen.path} is, or holds, the folder of Clark's own data, which no other machine is let into`,
    }[chosen.code];
    return fail(400, chosen.code, why);
  }
  const allowed = allowPeerWork(work, {
    peerNodeId,
    conversationId: conversationForPeerWork(work, peerNodeId),
    ...keepingWhatWasNotChanged(livePeerAllowance(db, peerNodeId, deps.now())?.grant, chosen),
  });
  return allowed.ok ? answer({ stopped: allowed.stopped, going: allowed.going }) : fail(400, "INVALID_SCHEMA", allowed.message);
}
