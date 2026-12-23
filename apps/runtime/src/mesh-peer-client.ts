import {
  type PeerReadiness,
  type PeerReadinessRequest,
  type PeerSceneItemStatus,
  type PeerTaskReport,
  peerReadinessSchema,
  peerSceneItemStatusSchema,
  peerTaskReportSchema,
} from "@clarkcant/contracts";
import { type Database, type PeerRecord, getPeer, recordPeerAdvertisement } from "@clarkcant/storage";
import type { z } from "zod";

import type { NodeIdentity } from "./node.ts";
import { peerReadinessUrl, peerSceneItemUrl, peerTaskUrl, readAnswer, sanitizeDeliveryError } from "./peer-transport.ts";
import { outboundPeerToken } from "./peers.ts";

/**
 * Asking a paired node something it answers at once: whether it could run a task, what became of one, how an item of
 * its workspace stands.
 *
 * Read-only questions to a node this one is paired with, under the token that names this one. An answer is read no
 * further than the transport's bound and used only when it is exactly the shape this build knows. Nothing here retries:
 * a question that got no answer is asked again by whoever still wants to know.
 */

/** How long an answer is waited for: a person is waiting on it. */
export const PEER_QUESTION_TIMEOUT_MS = 5_000;

export interface PeerClientDeps {
  db: Database;
  identity: Pick<NodeIdentity, "localToken">;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export type PeerAnswer<T> =
  | { ok: true; answer: T }
  /**
   * `UNREACHABLE`: nothing answered, or it answered that it is in trouble. `PROTOCOL_INCOMPATIBLE`: it answered, and
   * not in a way this build reads. `NODE_UNKNOWN`: this node is not paired with it, or its owner has not confirmed the
   * pairing or ended it.
   */
  | { ok: false; code: "NODE_UNKNOWN" | "UNREACHABLE" | "PROTOCOL_INCOMPATIBLE"; message: string };

async function ask<T>(
  deps: PeerClientDeps,
  peerNodeId: string,
  question: { url: (endpoint: string) => string; body?: unknown },
  shape: z.ZodType<T>,
): Promise<PeerAnswer<T>> {
  const peer = getPeer(deps.db, peerNodeId);
  if (peer === undefined || peer.trustedAt === null || peer.revokedAt !== null) {
    return { ok: false, code: "NODE_UNKNOWN", message: `${peerNodeId} is not a paired node` };
  }
  const deadline = AbortSignal.timeout(deps.timeoutMs ?? PEER_QUESTION_TIMEOUT_MS);
  let response: Response;
  try {
    response = await (deps.fetchImpl ?? fetch)(question.url(peer.endpoint), {
      method: question.body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${outboundPeerToken(deps.identity.localToken, peerNodeId)}`,
        ...(question.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(question.body === undefined ? {} : { body: JSON.stringify(question.body) }),
      // A redirect would send this node's token wherever the peer pointed.
      redirect: "error",
      signal: deadline,
    });
  } catch (cause) {
    const detail = sanitizeDeliveryError(cause instanceof Error ? cause.message : String(cause));
    return { ok: false, code: "UNREACHABLE", message: `it did not answer (${detail})` };
  }
  const text = await readAnswer(response, deadline);
  // A build that takes these questions turns away only a node it is not paired with; an older one knows none of them.
  if (response.status === 401 && peer.features?.includes("routing") === true) {
    return { ok: false, code: "NODE_UNKNOWN", message: "it is not paired with this node" };
  }
  if (!response.ok) {
    // An error of its own may pass; anything else says it does not know the question, or this node.
    return { ok: false, code: response.status >= 500 ? "UNREACHABLE" : "PROTOCOL_INCOMPATIBLE", message: `it answered ${String(response.status)}` };
  }
  let body: unknown;
  try {
    body = text === undefined ? undefined : JSON.parse(text);
  } catch {
    body = undefined;
  }
  const answer = shape.safeParse(body);
  if (!answer.success) return { ok: false, code: "PROTOCOL_INCOMPATIBLE", message: "its answer is not one this node can read" };
  noteRouting(deps.db, peer);
  return { ok: true, answer: answer.data };
}

/**
 * A node that answered one of these questions takes routed tasks, whatever it advertised when the two were paired: a
 * pairing made before both were updated learns that here rather than at the next message it happens to deliver.
 */
function noteRouting(db: Database, peer: PeerRecord): void {
  const features = peer.features ?? [];
  if (!features.includes("routing")) recordPeerAdvertisement(db, peer.peerNodeId, { features: [...features, "routing"] });
}

/** Whether a peer could run a task for this node now. */
export function askPeerReadiness(deps: PeerClientDeps, peerNodeId: string, request: PeerReadinessRequest): Promise<PeerAnswer<PeerReadiness>> {
  return ask(deps, peerNodeId, { url: peerReadinessUrl, body: request }, peerReadinessSchema);
}

/** What became of a task this node handed a peer, asked by the id it was handed over under. */
export function askPeerTask(deps: PeerClientDeps, peerNodeId: string, taskId: string): Promise<PeerAnswer<PeerTaskReport>> {
  return ask(deps, peerNodeId, { url: (endpoint) => peerTaskUrl(endpoint, taskId) }, peerTaskReportSchema);
}

/** How the work this node runs for one item of a peer's workspace stands there. */
export function askPeerSceneItem(deps: PeerClientDeps, peerNodeId: string, itemId: string): Promise<PeerAnswer<PeerSceneItemStatus>> {
  return ask(deps, peerNodeId, { url: (endpoint) => peerSceneItemUrl(endpoint, itemId) }, peerSceneItemStatusSchema);
}
