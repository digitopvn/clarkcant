import type { Instant } from "@clarkcant/contracts";
import { getPeer, latestInviteBetween } from "@clarkcant/storage";

import { ownerHostText, ownerLocale } from "./host-text.ts";
import { peerName } from "./machine-names.ts";
import { noticeText } from "./notice-text.ts";
import { tryRecordNodeNotice } from "./notices.ts";
import { endPairing } from "./pairing-end.ts";
import { PEER_QUESTION_TIMEOUT_MS } from "./mesh-peer-client.ts";
import { peerEndedUrl, peerWithdrawnUrl, readAnswer } from "./peer-transport.ts";
import { outboundPeerToken, signWithdrawal } from "./peers.ts";
import type { NodeServices } from "./services.ts";

/**
 * Telling the other machine that a pairing ended.
 *
 * Ending one takes effect here at once and does not wait for this. Without it the other machine goes on showing a
 * pairing that is gone, and its owner learns of it only when work there is refused.
 *
 * Asked directly rather than through the outbox: what waits there for a peer is no longer sent once its pairing ended,
 * and a letter behind undelivered ones would be refused as out of order.
 */

/**
 * When it is said again to a machine that does not answer, after the first time. Held in memory: a machine that was off
 * for longer, or for as long as this one has been restarted, finds out when it next asks something here.
 */
const SAY_AGAIN_MS: readonly number[] = [30_000, 5 * 60_000, 60 * 60_000, 6 * 60 * 60_000];

type FarewellServices = Pick<NodeServices, "runtime">;

/** Say it, and again later while nothing answers. Stops at any answer, and when the two are paired again meanwhile. */
export function tellPairingEnded(
  services: FarewellServices,
  peerNodeId: string,
  options: { fetchImpl?: typeof fetch; sayAgainMs?: readonly number[] } = {},
): void {
  const { db, identity } = services.runtime;
  const ended = getPeer(db, peerNodeId);
  if (ended === undefined || ended.revokedAt === null) return;
  // One the owner never confirmed may be a stranger under a known machine's name, and this node's token would open that
  // machine to it. That one is sent a signature instead, which opens nothing.
  const invite = ended.trustedAt === null ? latestInviteBetween(db, identity.nodeId, peerNodeId) : undefined;
  const signature = invite === undefined ? undefined : signWithdrawal(identity, { inviteId: invite.inviteId, to: peerNodeId });
  if (ended.trustedAt === null && signature === undefined) return;
  const endedAt = ended.revokedAt;
  const message = (endpoint: string): { url: string; headers: Record<string, string>; body?: string } =>
    invite === undefined
      ? { url: peerEndedUrl(endpoint), headers: { authorization: `Bearer ${outboundPeerToken(identity.localToken, peerNodeId)}` } }
      : {
          url: peerWithdrawnUrl(endpoint),
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ nodeId: identity.nodeId, inviteId: invite.inviteId, signature }),
        };
  const waits = [...(options.sayAgainMs ?? SAY_AGAIN_MS)];
  const say = async (): Promise<void> => {
    // The token names the pair of machines, not one pairing: said after they were paired again, it would end that one.
    const peer = db.isOpen ? getPeer(db, peerNodeId) : undefined;
    if (peer === undefined || peer.revokedAt !== endedAt) return;
    if (await answers(message(peer.endpoint), options.fetchImpl ?? fetch, invite !== undefined)) return;
    const wait = waits.shift();
    if (wait !== undefined) setTimeout(() => void say(), wait).unref();
  };
  void say();
}

/** Whether the machine answered. A refusal is an answer: it is not paired any more, or its version is not told this. */
async function answers(
  { url, headers, body }: { url: string; headers: Record<string, string>; body?: string },
  fetchImpl: typeof fetch,
  withdrawal: boolean,
): Promise<boolean> {
  const deadline = AbortSignal.timeout(PEER_QUESTION_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers,
      ...(body === undefined ? {} : { body }),
      // A redirect would send this node's token wherever the peer pointed.
      redirect: "error",
      signal: deadline,
    });
    // Nothing ended there can mean it has not written the pairing down yet: the claimant does so only when its claim is
    // answered. That is not heard, and is said again.
    if (withdrawal && response.ok) return !/"ended":\s*false/.test((await readAnswer(response, deadline)) ?? "");
    await response.body?.cancel();
    return response.status < 500;
  } catch {
    return false;
  }
}

/** A peer says it ended the pairing: it ends here too, and the owner is told once. Nothing is said back. */
export function pairingEndedThere(services: NodeServices, now: () => Instant, peerNodeId: string): boolean {
  const { db } = services.runtime;
  if (!endPairing(services, now, peerNodeId)) return false;
  const say = noticeText(ownerLocale(services.runtime)).pairingEnded;
  const name = peerName(db, peerNodeId, ownerHostText(services.runtime));
  tryRecordNodeNotice(services, {
    sourceKind: "system",
    category: "alert",
    severity: "info",
    title: say.title,
    body: say.body(name),
    subject: { kind: "peer", nodeId: peerNodeId },
    // By when it ended: the row of a machine paired again keeps the day it was first paired.
    dedupKey: `pairing-ended:${peerNodeId}:${getPeer(db, peerNodeId)?.revokedAt ?? ""}`,
    at: now(),
  });
  return true;
}
