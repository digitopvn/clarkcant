import { peerReadinessRequestSchema, sceneItemIdSchema, taskIdSchema } from "@clarkcant/contracts";

import { sceneItemStatusFor, taskReportFor } from "../mesh-answers.ts";
import { type MeshReadinessDeps, readinessFor } from "../mesh-readiness.ts";
import { type PairingDeps, authenticatePeer } from "../peers.ts";
import { type GatewayRequest, type GatewayResponse, bearer, fail, json, readJson } from "./http.ts";

/**
 * The questions a paired node may ask before and after it hands work here.
 *
 * Read-only, and answered from the authenticated channel alone: the peer the token names is the one the answer is
 * about, so no peer can ask what another one may do here or what it handed over.
 */
export interface PeerMeshRouteDeps {
  pairing: PairingDeps;
  readiness: () => MeshReadinessDeps;
  request: GatewayRequest;
  segments: string[];
}

const QUESTIONS = new Set(["readiness", "tasks", "scene-items"]);

export function handlePeerMeshRoutes(input: PeerMeshRouteDeps): GatewayResponse | undefined {
  const { pairing, request, segments } = input;
  if (segments[0] !== "peers" || !QUESTIONS.has(segments[1] ?? "")) return undefined;
  const [, question, id] = segments;
  const asks = question === "readiness" ? request.method === "POST" && segments.length === 2 : request.method === "GET" && segments.length === 3;
  if (!asks) return undefined;

  const peer = authenticatePeer(pairing, bearer(request.headers));
  if (peer === undefined) return fail(401, "UNAUTHENTICATED", "a confirmed peer token is required to ask this node anything");
  const deps = { db: pairing.db, nodeId: pairing.identity.nodeId, now: pairing.now };

  if (question === "readiness") {
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const wanted = peerReadinessRequestSchema.safeParse(parsed.value);
    if (!wanted.success) return fail(400, "INVALID_SCHEMA", "that is not a question about a task this node can read");
    return json(200, readinessFor(input.readiness(), peer.peerNodeId, wanted.data));
  }
  if (question === "tasks") {
    const taskId = taskIdSchema.safeParse(decodeURIComponent(id ?? ""));
    if (!taskId.success) return fail(400, "INVALID_SCHEMA", "a task is asked about by its id");
    return json(200, taskReportFor(deps, peer.peerNodeId, taskId.data));
  }
  const itemId = sceneItemIdSchema.safeParse(decodeURIComponent(id ?? ""));
  if (!itemId.success) return fail(400, "INVALID_SCHEMA", "an item is asked about by its id");
  return json(200, sceneItemStatusFor(deps, peer.peerNodeId, itemId.data));
}
