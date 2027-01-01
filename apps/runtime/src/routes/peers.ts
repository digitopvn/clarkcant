import {
  type PeerEnvelope,
  type Instant,
  artifactOfferSchema,
  peerEnvelopeSchema,
  checkArtifactAcceptance,
  encodePairingCode,
  grantSchema,
  nodeIdSchema,
  PEER_FEATURES,
  readPeerFeatures,
} from "@clarkcant/contracts";
import { type Database, type JsonValue, activeGrants, getGrant, grantIdsFrom, upsertGrant } from "@clarkcant/storage";
import { type PeerGatewayDeps, receiveEnvelope } from "@clarkcant/node-link";

import { extensionForMimeType, fetchArtifactFromPeer } from "../artifact-transfer.ts";
import { mayServe } from "../delegated-inputs.ts";
import { receiveRevoke, writeGrant } from "../delegation.ts";
import type { Exposure } from "../exposure.ts";
import { pairedMachine, pairingSelf, reachableEndpoint, worksHere } from "../pairing-join.ts";
import { capabilitySummaryFor } from "../peer-capabilities.ts";
import { queuePeerNotice } from "../peer-notices.ts";
import { queuePeerSignal, receivePeerSignal } from "../peer-signals.ts";
import { peerOrigin } from "../peer-transport.ts";
import { blobPathForDigest, readBlob } from "../blobs.ts";
import type { NodeIdentity } from "../node.ts";
import {
  type PairingDeps,
  type PeerOffer,
  authenticatePeer,
  claimInviteFrom,
  confirmPeer,
  createInvite,
  peer as findPeer,
  heldByAnotherKey,
  NODE_ID_TAKEN_MESSAGE,
  peerEndingPairing,
  peerWithdrawingPairing,
  peers as listPeers,
  outboundPeerToken,
  recordAcceptedClaim,
  selfDescription,
} from "../peers.ts";
import { type GatewayRequest, type GatewayResponse, bearer, fail, json, readJson } from "./http.ts";

/**
 * The peer family: what another node calls, and what the owner calls to pair one.
 *
 * The two halves are separated because they sit on opposite sides of the local token check. The uplink
 * routes are answered before it — a peer holds a derived token, never this node's — and the pairing
 * routes are answered after it, because each one is a decision about this machine.
 *
 * Every dependency is a parameter: the pairing seam the caller built, the node fields these routes
 * actually read, the request and the clock. Nothing here reads a module-level value that changes, so a
 * route cannot be handed state it was not given.
 */

/**
 * What the two unauthenticated peer routes need.
 *
 * `runtime` is narrowed to the artifacts directory rather than the whole node, so fetching an artifact
 * cannot read anything this route was not given.
 */
export interface PeerUplinkDeps {
  pairing: PairingDeps;
  runtime: { dataDir: string };
  request: GatewayRequest;
  /** A peer's signal was recorded for the first time: the standing requests can look at it now. */
  onSignal?: () => void;
  /** A peer ended the pairing on its side: end it here too. Whether there was still one to end. */
  onPairingEnded: (peerNodeId: string) => boolean;
  /** Work handed over between paired nodes: absent on a node that takes none, which refuses it. */
  delegation?: DelegationHandlers;
  /** A peer's notice for this node's inbox: absent on a node that records none, which refuses it. */
  notice?: (envelope: PeerEnvelope) => unknown;
  /**
   * A peer's skip over messages it gave up on: absent on a node that takes none, which refuses it unread and does not
   * advertise `skip`, so its cursor never moves past a gap nobody told its owner about.
   */
  skip?: (envelope: PeerEnvelope) => unknown;
}

/** What a hand-over, its answer and a stop mean on this node. Each is answered once and the answer recorded. */
export interface DelegationHandlers {
  delegate: (envelope: PeerEnvelope) => unknown;
  result: (envelope: PeerEnvelope) => unknown;
  cancel: (envelope: PeerEnvelope) => unknown;
  /** The peer's word on a task this node handed it, while it is still open there. */
  status: (envelope: PeerEnvelope) => unknown;
  /** A file the peer's run of a task this node handed it wrote, offered back: decided against this node's own grant. */
  offer: (envelope: PeerEnvelope) => unknown;
  /**
   * Fetch the bytes of such a file once its offer was acknowledged, when it was accepted and has not arrived yet. Called
   * for every delivery of the offer, a replay included; a file already fetched or refused is left alone.
   */
  collect: (envelope: PeerEnvelope) => void;
}

/**
 * What the pairing routes need.
 *
 * These are the owner's side, so they read the node's own database and identity — the grant route
 * checks that a grant names this node as its sender and this node's owner as its owner.
 */
export interface PairingRouteDeps {
  pairing: PairingDeps;
  /** Something was queued for a peer: deliver it now rather than at the next pass. */
  onQueued?: () => void;
  runtime: { db: Database; identity: NodeIdentity };
  /** End the pairing with a peer, and what it was allowed here with it. Answers whether there was one. */
  endPairing: (peerNodeId: string) => boolean;
  /** Where this node is open to other machines, to say which address one could reach it at. */
  exposure: Exposure;
  /** The clock the dispatch resolved, so a route and its caller agree on "now". */
  now: () => string;
  request: GatewayRequest;
  segments: string[];
}


/**
 * Read the identity a peer offers about itself.
 *
 * Every field is checked rather than trusted: this arrives from another machine and its values are
 * written into a peer row, so a claim missing a key, or carrying a token hash that is not a hash,
 * would otherwise become a peer that can never be authenticated and can never be explained either.
 */
function readPeerOffer(fields: Record<string, unknown>): PeerOffer | undefined {
  const read = (key: string): string => (typeof fields[key] === "string" ? (fields[key] as string) : "");
  const peer: PeerOffer = {
    nodeId: read("nodeId"),
    label: read("label"),
    endpoint: read("endpoint"),
    publicKey: read("publicKey"),
    fingerprint: read("fingerprint"),
    tokenHash: read("tokenHash"),
  };
  if (Object.values(peer).some((value) => value === "")) return undefined;
  // The node id becomes a key in this node's tables and a segment of its routes, so it must be one.
  if (!nodeIdSchema.safeParse(peer.nodeId).success) return undefined;
  // Optional, and read through the closed list: a build from before features offers none.
  const features = readPeerFeatures(fields["features"]);
  return features === undefined ? peer : { ...peer, features };
}

/** A claim body: an invitation id plus the identity of the node claiming it. */
function peerOfferFrom(body: Record<string, unknown>): { inviteId: string; peer: PeerOffer } | undefined {
  const inviteId = typeof body["inviteId"] === "string" ? body["inviteId"] : "";
  const node = body["node"];
  if (inviteId === "" || node === null || typeof node !== "object" || Array.isArray(node)) return undefined;
  const peer = readPeerOffer(node as Record<string, unknown>);
  return peer === undefined ? undefined : { inviteId, peer };
}

/**
 * What a valid envelope from a confirmed peer means here.
 *
 * The handler runs only after the envelope has been recorded, so this is at most the second time the
 * node has seen the message. Its answer is stored with the inbox row, which is why a replay gets
 * these exact bytes rather than a second execution.
 */
function peerHandler(
  pairing: PairingDeps,
  onSignal: () => void,
  delegation: DelegationHandlers | undefined,
  notice: ((envelope: PeerEnvelope) => unknown) | undefined,
  skip: ((envelope: PeerEnvelope) => unknown) | undefined,
): (envelope: PeerEnvelope) => unknown {
  return (envelope) => {
    const at = pairing.now();

    if (envelope.kind === "skip") {
      // Refused before it reaches here on a node without a handler; this only keeps the default below from taking it.
      if (skip === undefined) return { accepted: false, code: "SKIPS_OFF", reason: "this node takes no skips from peers" };
      return skip(envelope);
    }

    if (envelope.kind === "notice") {
      // Words for this node's inbox, under the peer's name, taken only when this node's owner chose to work with it.
      if (notice === undefined) return { accepted: false, code: "NOTICES_OFF", reason: "this node records no notices from peers" };
      return notice(envelope);
    }

    if (envelope.kind === "signal") {
      // A fact from a confirmed peer, recorded under the peer's name. It needs no grant because it grants nothing.
      const received = receivePeerSignal(
        { db: pairing.db, nodeId: pairing.identity.nodeId, now: pairing.now, newId: pairing.newId },
        envelope,
      );
      if (received.accepted && !received.duplicate) onSignal();
      return received;
    }

    if (envelope.kind === "pair.confirm") {
      // The grant that establishes a delegation. Validated rather than trusted: it arrives from
      // another machine and becomes the thing every later delegate envelope is checked against.
      const parsed = grantSchema.safeParse(envelope.payload["grant"]);
      if (!parsed.success) return { accepted: false, reason: "the grant is not a grant this node can read" };
      const grant = parsed.data;
      if (grant.senderNodeId !== envelope.senderNodeId || grant.receiverNodeId !== pairing.identity.nodeId) {
        return { accepted: false, reason: "the grant names nodes other than its sender and this node" };
      }
      if (Date.parse(grant.expiresAt) <= Date.parse(at)) {
        return { accepted: false, reason: "the grant has already expired" };
      }
      // A grant id already held for another sender, or one this node's owner wrote, is not this peer's to rewrite: the
      // row would keep its sender and take this peer's scope.
      const held = getGrant(pairing.db, grant.grantId);
      if (grant.ownerPrincipalId === pairing.identity.ownerPrincipalId || (held !== undefined && (held.senderNodeId !== grant.senderNodeId || held.receiverNodeId !== grant.receiverNodeId))) {
        return { accepted: false, reason: "that grant id belongs to another grant here" };
      }
      upsertGrant(pairing.db, grant, at);
      return { accepted: true, grantId: grant.grantId, allowedDataClasses: grant.allowedDataClasses };
    }

    if (envelope.kind === "delegate") {
      // The delegation id is the grant id, and the validator has already refused this envelope unless that sender gave
      // it. Whether it is still live, and what runs, is decided against that grant and this node's owner's allowance.
      if (delegation === undefined) return { accepted: false, reason: "this node takes no work from peers" };
      return delegation.delegate(envelope);
    }

    if (envelope.kind === "result") {
      if (delegation === undefined) return { accepted: false, reason: "this node handed no work to peers" };
      return delegation.result(envelope);
    }

    if (envelope.kind === "cancel.request") {
      if (delegation === undefined) return { accepted: false, reason: "this node takes no work from peers" };
      return delegation.cancel(envelope);
    }

    if (envelope.kind === "artifact.offer") {
      // A file a task this node handed over brought back: decided against the grant this node's owner wrote for that
      // task, never against one the peer gave.
      if (envelope.taskId !== undefined) {
        if (delegation === undefined) return { accepted: false, reason: "this node handed no work to peers" };
        return delegation.offer(envelope);
      }
      // The payload wraps the offer in an `artifact` field and repeats the digest, size and
      // classification at the envelope level; the offer itself is what the acceptance check reads.
      const parsed = artifactOfferSchema.safeParse(envelope.payload["artifact"]);
      if (!parsed.success) return { accepted: false, reason: "the offer is not an artifact offer this node can read" };
      const policy = acceptancePolicy(pairing, envelope.senderNodeId);
      if (policy === undefined) return { accepted: false, reason: "this sender holds no live grant" };
      return checkArtifactAcceptance(parsed.data, policy);
    }

    if (envelope.kind === "status") {
      if (delegation === undefined) return { received: true, at, taskState: envelope.payload["taskState"] ?? null };
      return delegation.status(envelope);
    }

    if (envelope.kind === "revoke") {
      // The grant's own sender withdraws it; nobody else can, and nothing here is decided for this node's owner.
      return receiveRevoke({ db: pairing.db, now: pairing.now }, envelope);
    }

    return { accepted: true, kind: envelope.kind };
  };
}

/**
 * What this node will accept from a peer right now.
 *
 * The intersection of every live grant from that sender, because the contract's own rule is that a
 * grant is narrowed by intersecting it and never widened by holding another. A sender with no live
 * grant can offer nothing, and a grant that sets no artifact budget grants none: the safe reading of
 * a silence is zero rather than unlimited.
 */
function acceptancePolicy(
  pairing: PairingDeps,
  senderNodeId: string,
): { allowedClassifications: ("public" | "internal" | "confidential" | "secret")[]; maxBytes: number; allowedMimePrefixes: string[] } | undefined {
  const grants = activeGrants(pairing.db, senderNodeId, pairing.now());
  if (grants.length === 0) return undefined;
  const classes = ["public", "internal", "confidential", "secret"] as const;
  const budgets = grants
    .map((grant) => grant.budget?.maxArtifactBytes)
    .filter((bytes): bytes is number => bytes !== undefined);
  return {
    allowedClassifications: classes.filter((one) => grants.every((grant) => grant.allowedDataClasses.includes(one))),
    maxBytes: budgets.length === 0 ? 0 : Math.min(...budgets),
    // The contract's own check refuses a mime type it does not know; this list is what this node is
    // willing to receive on top of that.
    allowedMimePrefixes: ["text/", "image/", "application/"],
  };
}

/**
 * The inbound half of the peer gateway, for one peer.
 *
 * `knownDelegationIds` is every grant that sender gave, which is what makes a delegate envelope naming an unknown
 * delegation a refusal rather than a guess; one under a grant no longer live is answered by the hand-over handler.
 */
/**
 * The artifact an accepted offer named, or nothing when this envelope is not one this node took. An offer for a task
 * is not one of these: its bytes are fetched by the hand-over's own intake.
 */
function acceptedArtifactOffer(
  raw: unknown,
  recorded: unknown,
): { digest: string; mimeType: string; sizeBytes: number } | undefined {
  const envelope = peerEnvelopeSchema.safeParse(raw);
  if (!envelope.success || envelope.data.kind !== "artifact.offer" || envelope.data.taskId !== undefined) return undefined;
  if ((recorded as { accepted?: boolean } | null)?.accepted !== true) return undefined;
  const offer = artifactOfferSchema.safeParse(envelope.data.payload["artifact"]);
  return offer.success
    ? { digest: offer.data.digest, mimeType: offer.data.mimeType, sizeBytes: offer.data.sizeBytes }
    : undefined;
}

/**
 * Fetch the bytes an accepted offer named, without holding the sender's acknowledgement open.
 *
 * The ceiling is the size the offer declared, and that is not a shortcut: the acceptance check has
 * already refused anything above the grant's budget, so the declared size is the number this node
 * agreed to. A peer that declares one size and sends another is refused by the transfer itself.
 */
function scheduleArtifactIntake(input: {
  runtime: { dataDir: string };
  pairing: PairingDeps;
  peerNodeId: string;
  intake: { digest: string; mimeType: string; sizeBytes: number };
}): void {
  const record = findPeer(input.pairing, input.peerNodeId);
  if (record === undefined || record.trustedAt === null || record.revokedAt !== null) return;

  void fetchArtifactFromPeer({
    dataDir: input.runtime.dataDir,
    endpoint: record.endpoint,
    token: outboundPeerToken(input.pairing.identity.localToken, input.peerNodeId),
    digest: input.intake.digest,
    extension: extensionForMimeType(input.intake.mimeType),
    maxBytes: input.intake.sizeBytes,
  })
    .then((result) => {
      process.stderr.write(
        result.ok
          ? `artifact: ${String(result.bytes)} byte(s) received from ${input.peerNodeId} as ${result.blobRef}\n`
          : `artifact: not received from ${input.peerNodeId} — ${result.message}\n`,
      );
    })
    .catch((cause: unknown) => {
      process.stderr.write(
        `artifact: not received from ${input.peerNodeId} — ${cause instanceof Error ? cause.message : String(cause)}\n`,
      );
    });
}

function peerGateway(
  pairing: PairingDeps,
  peerNodeId: string,
  onSignal: () => void,
  delegation: DelegationHandlers | undefined,
  notice: ((envelope: PeerEnvelope) => unknown) | undefined,
  skip: ((envelope: PeerEnvelope) => unknown) | undefined,
): PeerGatewayDeps {
  return {
    db: pairing.db,
    nodeId: pairing.identity.nodeId,
    now: () => pairing.now(),
    newId: pairing.newId,
    // The window the contract's own negotiation test uses; a peer outside it is refused rather than
    // silently downgraded (T11).
    supportedVersions: { min: 1, max: 2 },
    // Every grant that peer gave, live or not: the hand-over handler answers one under an expired or revoked grant with
    // why it does not run, so the peer's task ends instead of waiting on a message refused unheard.
    knownDelegationIds: grantIdsFrom(pairing.db, peerNodeId),
    handler: peerHandler(pairing, onSignal, delegation, notice, skip),
  };
}

/**
 * What a replay is answered with.
 *
 * A named shape rather than `unknown`, so the route cannot hand a caller something the contract does
 * not describe: either the outcome that was recorded, or the fact that the bytes on record are not
 * something this build can read.
 */
type RecordedOutcome =
  | { status: "recorded"; outcome: JsonValue }
  | { status: "unreadable"; recorded: string };

/**
 * Read a recorded outcome back.
 *
 * The bytes come out of this node's own inbox, but a row this build cannot read has to surface as an
 * unreadable record rather than as a thrown request: turning a retry into a 500 would lose the one
 * thing the inbox exists to preserve, which is what we already answered.
 */
function parseRecordedOutcome(responseJson: string): RecordedOutcome {
  try {
    return { status: "recorded", outcome: JSON.parse(responseJson) as JsonValue };
  } catch {
    return { status: "unreadable", recorded: responseJson };
  }
}

/**
 * The status a refused claim is answered with.
 *
 * A table rather than a chain of ternaries, because the codes come from the contract and the mapping
 * is the sort of thing that should be readable in one glance: an unknown invitation is not found, a
 * fingerprint that does not name the key offered is a bad request, and a used or expired invitation
 * is a conflict with the state of the world rather than a mistake in the request.
 */
const CLAIM_REFUSAL_STATUS: Record<
  "INVITE_UNKNOWN" | "INVITE_EXPIRED" | "INVITE_ALREADY_CLAIMED" | "FINGERPRINT_MISMATCH" | "NODE_ID_TAKEN",
  number
> = {
  INVITE_UNKNOWN: 404,
  FINGERPRINT_MISMATCH: 400,
  INVITE_EXPIRED: 409,
  INVITE_ALREADY_CLAIMED: 409,
  NODE_ID_TAKEN: 409,
};

/**
 * The routes another node calls, answered before the local token check.
 */
export function handlePeerUplinkRoutes(input: PeerUplinkDeps): GatewayResponse | undefined {
  const pairing = input.pairing;
  const runtime = input.runtime;
  const request = input.request;
  if (request.method === "POST" && request.path === "/peers/claim") {
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const offer = peerOfferFrom(parsed.value);
    if (offer === undefined) {
      return fail(
        400,
        "INVALID_SCHEMA",
        "a claim must carry the invite id and the claimant's node id, label, endpoint, public key, fingerprint and token hash",
      );
    }
    const outcome = claimInviteFrom(pairing, { inviteId: offer.inviteId, offer: offer.peer, compares: parsed.value["compares"] === true,
      ...(typeof parsed.value["signature"] === "string" ? { signature: parsed.value["signature"] } : {}),
    });
    if (!outcome.ok) {
      // A used invite and an expired one are conflicts; an unknown id is not found. Collapsing them
      // would hide a stolen invitation behind an ordinary 404.
      return fail(CLAIM_REFUSAL_STATUS[outcome.code], outcome.code, outcome.message);
    }
    return json(200, {
      // No endpoint here on purpose: the claimant already reached this node, so the address it used
      // is the one that works. Echoing one would invite a node to dial an address nothing verified.
      issuer: selfDescription(pairing, ""),
      // The hash of the token this node will present to the claimant, so nothing replayable crosses
      // the wire while pairing.
      tokenHash: outcome.issuerTokenHash,
      ...(outcome.salt === undefined ? {} : { salt: outcome.salt }),
    });
  }

  if (request.method === "POST" && request.path === "/peers/ended") {
    // The peer ended the pairing on its side. Only the one the token names, and there is nothing in it to read.
    const peer = peerEndingPairing(pairing, bearer(request.headers));
    if (peer === undefined) return fail(401, "UNAUTHENTICATED", "a peer token is required to end a pairing with this node");
    return json(200, { ended: input.onPairingEnded(peer.peerNodeId) });
  }

  if (request.method === "POST" && request.path === "/peers/withdrawn") {
    // The peer ended a pairing it never confirmed, so it was never given a reason to send a token.
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const { nodeId, inviteId, signature } = parsed.value;
    if (typeof nodeId !== "string" || typeof inviteId !== "string" || typeof signature !== "string" || !nodeId || !inviteId || !signature) {
      return fail(400, "INVALID_SCHEMA", "a withdrawal needs nodeId, inviteId and signature");
    }
    const peer = peerWithdrawingPairing(pairing, { nodeId, inviteId, signature });
    // One answer for every refusal of a complete request, so it says nothing about which machines or invitations this node knows.
    return json(200, { ended: peer === undefined ? false : input.onPairingEnded(peer.peerNodeId) });
  }

  if (request.method === "POST" && request.path === "/peers/messages") {
    const peer = authenticatePeer(pairing, bearer(request.headers));
    if (peer === undefined) {
      // A pending peer, a revoked peer and a token that was never issued are one answer, so the
      // outside cannot tell a pairing waiting for a person from a token that never existed.
      return fail(401, "UNAUTHENTICATED", "a confirmed peer token is required to deliver an envelope");
    }
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    // What this node takes and what it calls itself. A kind this node has no handler for is not advertised.
    const advertised = {
      features: PEER_FEATURES.filter(
        (feature) =>
          (feature !== "notice" || input.notice !== undefined) &&
          (feature !== "skip" || input.skip !== undefined) &&
          (feature !== "artifacts" || input.delegation !== undefined),
      ),
      label: pairing.identity.label,
    };
    if (input.skip === undefined && (parsed.value as { kind?: unknown }).kind === "skip") {
      // Refused before anything is recorded: a skip moves the cursor past a gap, which only a node that tells its owner
      // what was lost may do.
      return fail(400, "UNSUPPORTED_KIND", "this node takes no skips from peers");
    }
    const outcome = receiveEnvelope(
      peerGateway(pairing, peer.peerNodeId, input.onSignal ?? (() => undefined), input.delegation, input.notice, input.skip),
      parsed.value,
      { authenticatedSenderNodeId: peer.peerNodeId },
    );
    if (outcome.status === "gap") {
      // The sender's outbox keeps the message pending because nothing acknowledged it, so this is a
      // retry rather than a loss. Accepting it would move the cursor past the hole and make the
      // delayed message unprocessable for good. Where the stream stands and what this node takes go with the refusal,
      // so a sender that gave the missing sequence up learns it can skip it.
      return fail(409, "SEQUENCE_GAP", `expected sequence ${String(outcome.expected)} but received ${String(outcome.received)}`, {
        expected: outcome.expected,
        received: outcome.received,
        ...advertised,
      });
    }
    if (outcome.status === "stale") {
      // Everything the skip covers arrived here: acknowledged so the sender stops sending it, with nothing recorded.
      return json(200, {
        status: "stale",
        response: {
          status: "stale",
          outcome: {
            accepted: false,
            code: "SKIP_STALE",
            reason: `every sequence through ${String(outcome.lastSequence)} was already received here, so nothing is skipped`,
          },
        },
        ...advertised,
      });
    }
    if (outcome.status === "rejected") {
      return fail(400, outcome.code, outcome.message, { issues: outcome.issues });
    }
    const recorded = parseRecordedOutcome(outcome.responseJson);

    /*
     * An accepted offer is followed by the bytes, and the bytes are fetched in the background.
     *
     * Not before the acknowledgement: the sender's outbox is waiting on this response, and making it
     * wait for a file to cross the network would turn a slow artifact into a lost envelope. Not
     * silently either — the outcome goes to the node's own log, because an artifact that was accepted
     * and never arrived is exactly the thing that otherwise looks like it worked.
     */
    const intake = acceptedArtifactOffer(parsed.value, recorded);
    if (intake !== undefined) scheduleArtifactIntake({ runtime, pairing, peerNodeId: peer.peerNodeId, intake });
    const taskOffer = peerEnvelopeSchema.safeParse(parsed.value);
    if (taskOffer.success && taskOffer.data.kind === "artifact.offer" && taskOffer.data.taskId !== undefined) {
      input.delegation?.collect(taskOffer.data);
    }

    return json(200, {
      status: outcome.status,
      // The recorded outcome, handed back verbatim on a replay. That is what makes a delegation whose
      // acknowledgement was lost a retry rather than a second instruction.
      response: recorded,
      // What this node takes and what it calls itself, on every acknowledgement, so a peer paired before either
      // existed learns them from its next delivery.
      ...advertised,
    });
  }

  /*
   * What this node can run for the peer asking, inside what this node's owner allows that peer and nothing more.
   *
   * Read-only and answered from the authenticated channel alone: the peer the token names is the peer asked about, so
   * no peer can ask what another one may run here.
   */
  if (request.method === "GET" && request.path === "/peers/capabilities") {
    const peer = authenticatePeer(pairing, bearer(request.headers));
    if (peer === undefined) {
      return fail(401, "UNAUTHENTICATED", "a confirmed peer token is required to ask what this node runs");
    }
    return json(
      200,
      capabilitySummaryFor({ db: pairing.db, nodeId: pairing.identity.nodeId, now: pairing.now }, peer.peerNodeId),
    );
  }

  /*
   * The bytes an accepted offer named.
   *
   * Serving them needs the same confirmed-peer token the envelope channel does. An artifact is the
   * user's, and a node that could fetch another node's files by knowing a digest would make the
   * acceptance check a formality rather than a boundary.
   */
  if (request.method === "GET" && request.path.startsWith("/peers/artifacts/")) {
    const peer = authenticatePeer(pairing, bearer(request.headers));
    if (peer === undefined) {
      return fail(401, "UNAUTHENTICATED", "a confirmed peer token is required to fetch an artifact");
    }
    const digest = decodeURIComponent(request.path.slice("/peers/artifacts/".length));
    // Only a file this node offered that peer, and only while what it was offered under still stands: holding the bytes
    // is not a reason to hand them to any node that names them.
    const decision = mayServe(pairing.db, peer.peerNodeId, digest, pairing.now());
    if (!decision.ok) return fail(decision.status, decision.code, decision.message);
    const blobPath = blobPathForDigest({ dataDir: runtime.dataDir, digest });
    if (blobPath === undefined) {
      // A digest this node does not hold, one it holds but never offered that peer, and one that was never a digest are
      // the same answer: a peer does not get to learn what this machine has by asking.
      return fail(404, "ARTIFACT_NOT_FOUND", "this node holds no artifact with that digest");
    }
    const blob = readBlob({ dataDir: runtime.dataDir, blobPath });
    if (!blob.ok) return fail(404, blob.code, blob.message);
    // Stored bytes are served as themselves, under the type the receiver will check by digest rather
    // than the one this node was told. The offer's MIME type travelled with the offer.
    return { status: 200, body: null, binary: { bytes: blob.bytes, contentType: "application/octet-stream" } };
  }
  return undefined;
}

/**
 * Pairing, from the side a person drives: issuing an introduction, confirming a peer, revoking one, and
 * writing the grant that a delegation is later checked against.
 */
export function handlePairingRoutes(input: PairingRouteDeps): GatewayResponse | undefined {
  const pairing = input.pairing;
  const runtime = input.runtime;
  const at = input.now;
  const request = input.request;
  const segments = input.segments;
  /*
   * Pairing, from the side a person drives.
   *
   * These need the local token because each one is a decision about this machine: issuing an
   * introduction, confirming that a peer is the machine whose fingerprint somebody compared, and
   * revoking one. None of them is reachable by a peer.
   */
  if (request.method === "POST" && request.path === "/grants") {
    // A grant is the owner's decision, so it is written here and travels to the peer as a
    // `pair.confirm` envelope, queued in the same write: the receiver stores it, and from then on a
    // delegate envelope naming it is admissible while one naming anything else is refused.
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const candidate = grantSchema.safeParse(parsed.value);
    if (!candidate.success) {
      return fail(400, "INVALID_SCHEMA", "a grant must carry its id, both node ids, the data classes it allows and an expiry");
    }
    const grant = candidate.data;
    const written = writeGrant(
      { db: runtime.db, identity: runtime.identity, now: () => at() as Instant, newId: pairing.newId },
      grant,
    );
    if (!written.ok) {
      return fail(written.code === "GRANT_NOT_OURS" ? 400 : written.code === "NOT_THE_OWNER" ? 403 : 404, written.code, written.message);
    }
    input.onQueued?.();
    return json(201, { grantId: grant.grantId, receiverNodeId: grant.receiverNodeId, allowedDataClasses: grant.allowedDataClasses });
  }

  if (request.method === "POST" && request.path === "/peers/invites") {
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const given = parsed.value["endpoint"];
    const endpoint = typeof given === "string" && given.trim() !== "" ? given.trim() : reachableEndpoint(input.exposure, request.headers.host);
    if (endpoint === undefined) {
      return fail(400, "INVALID_SCHEMA", "an invitation must say which endpoint the peer should reach");
    }
    try {
      peerOrigin(endpoint);
    } catch (cause) {
      return fail(400, "INVALID_SCHEMA", cause instanceof Error ? cause.message : String(cause));
    }
    const invite = createInvite(pairing, { endpoint });
    // Shown once, to whoever asked for it, and kept by nothing on the way.
    return { ...json(201, { invite, code: encodePairingCode(invite) }), cache: "no-store" };
  }

  if (request.method === "GET" && request.path === "/peers") {
    return json(200, {
      self: pairingSelf(pairing, reachableEndpoint(input.exposure, request.headers.host)),
      peers: listPeers(pairing).map((peer) => ({ ...pairedMachine(peer), worksHere: worksHere(runtime.db, peer, at() as Instant) })),
    });
  }

  if (request.method === "POST" && request.path === "/peers/record") {
    // The claimant's half of pairing: a peer accepted our claim and told us who it is. Recorded
    // locally and still pending, because confirmation is a person's decision on each side and this
    // call is not that decision.
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const node = parsed.value["node"];
    if (node === null || typeof node !== "object" || Array.isArray(node)) {
      return fail(400, "INVALID_SCHEMA", "recording a peer needs the identity the peer gave us");
    }
    const offer = readPeerOffer(node as Record<string, unknown>);
    if (offer === undefined) {
      return fail(400, "INVALID_SCHEMA", "a peer identity needs a node id, label, endpoint, public key, fingerprint and token hash");
    }
    if (heldByAnotherKey(pairing.db, offer.nodeId, (held) => held.publicKey === offer.publicKey)) {
      return fail(409, "NODE_ID_TAKEN", NODE_ID_TAKEN_MESSAGE);
    }
    const recorded = recordAcceptedClaim(pairing, {
      offer: {
        nodeId: offer.nodeId,
        label: offer.label,
        endpoint: offer.endpoint,
        publicKey: offer.publicKey,
        fingerprint: offer.fingerprint,
        ...(offer.features === undefined ? {} : { features: offer.features }),
      },
      tokenHash: offer.tokenHash,
    });
    return json(201, { nodeId: recorded.peerNodeId, trustedAt: recorded.trustedAt });
  }

  if (segments.length === 3 && segments[0] === "peers" && segments[2] === "signals" && request.method === "POST") {
    // Something that happened here, for a paired node's standing requests. Queued before it is sent, so it is not lost
    // to a peer that is offline right now; the peer records it once however often the outbox retries.
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const id = typeof body["id"] === "string" ? body["id"].trim() : "";
    const topic = typeof body["topic"] === "string" ? body["topic"].trim() : "";
    if (id === "" || topic === "") {
      return fail(400, "INVALID_SCHEMA", "a signal for a peer carries id (its own name for the event) and topic, with payload, subject and occurredAt optional");
    }
    const queued = queuePeerSignal(pairing, segments[1] ?? "", {
      topic,
      dedupeKey: id,
      ...(body["payload"] === undefined ? {} : { payload: body["payload"] as Record<string, unknown> }),
      ...(body["subject"] === undefined ? {} : { subject: body["subject"] as never }),
      ...(typeof body["occurredAt"] === "string" ? { occurredAt: body["occurredAt"] } : {}),
    });
    if (!queued.ok) return fail(queued.code === "PEER_UNKNOWN" ? 404 : 400, queued.code, queued.message);
    input.onQueued?.();
    return json(202, { messageId: queued.messageId, queued: true });
  }

  if (segments.length === 3 && segments[0] === "peers" && segments[2] === "notices" && request.method === "POST") {
    // Something the owner of this node wants their paired node's inbox to show. Queued like a signal, and refused here
    // for a peer that is not confirmed or has not said it takes notices. Whether it is recorded there is the decision
    // of that node's owner, which this node cannot see.
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const id = typeof body["id"] === "string" ? body["id"].trim() : "";
    const title = typeof body["title"] === "string" ? body["title"].trim() : "";
    if (id === "" || title === "") {
      return fail(400, "INVALID_SCHEMA", "a notice for a peer carries id (its own name for the event) and title, with body, category and severity optional");
    }
    const queued = queuePeerNotice(
      { db: runtime.db, identity: runtime.identity, now: () => at() as Instant, newId: pairing.newId },
      segments[1] ?? "",
      {
        key: id,
        title,
        category: body["category"] ?? "message",
        severity: body["severity"] ?? "info",
        ...(body["body"] === undefined ? {} : { body: body["body"] }),
      },
    );
    if (!queued.ok) {
      return fail(queued.code === "PEER_UNKNOWN" ? 404 : queued.code === "NOTICES_UNSUPPORTED" ? 409 : 400, queued.code, queued.message);
    }
    input.onQueued?.();
    return json(202, { messageId: queued.messageId, queued: true });
  }

  if (segments.length === 3 && segments[0] === "peers" && segments[2] === "confirm" && request.method === "POST") {
    const peerNodeId = segments[1] ?? "";
    const parsed = readJson(request);
    if (!parsed.ok) return parsed.response;
    // The fingerprint the person compared, when the caller says which: a machine that took the other's place since then
    // has another one, and is not what they said yes to.
    const compared = parsed.value["fingerprint"];
    const recorded = findPeer(pairing, peerNodeId);
    if (compared !== undefined && recorded !== undefined && compared !== recorded.fingerprint) {
      return fail(409, "FINGERPRINT_MISMATCH", "that is not the fingerprint this node holds for that peer now; compare the two again");
    }
    // The same for the number, where null says that the person was told there was none to compare. Where there is one it
    // has to be sent: only the number shows that nobody stood between the two machines.
    const number = parsed.value["comparison"];
    if (number === undefined && (recorded?.comparison ?? null) !== null) {
      return fail(400, "COMPARISON_NEEDED", "this node shows a number for that peer; compare the two screens and send it as comparison");
    }
    if (number !== undefined && recorded !== undefined && number !== (recorded.comparison ?? null)) {
      return fail(409, "COMPARISON_MISMATCH", "that is not the number this node shows for that peer now; compare the two screens again");
    }
    if (!confirmPeer(pairing, peerNodeId)) {
      return fail(404, "PEER_UNKNOWN", "no live peer with that id was paired by this node");
    }
    return json(200, { nodeId: peerNodeId, trusted: true });
  }

  if (segments.length === 3 && segments[0] === "peers" && segments[2] === "revoke" && request.method === "POST") {
    const peerNodeId = segments[1] ?? "";
    if (!input.endPairing(peerNodeId)) {
      return fail(404, "PEER_UNKNOWN", "no live peer with that id was paired by this node");
    }
    return json(200, { nodeId: peerNodeId, revoked: true });
  }
  return undefined;
}
