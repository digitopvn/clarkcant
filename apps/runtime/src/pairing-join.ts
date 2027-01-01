import {
  type Instant,
  type PairedMachine,
  type PairingSelf,
  decodePairingCode,
  nodeIdSchema,
  readPeerFeatures,
} from "@clarkcant/contracts";
import { type Database, type PeerRecord, livePeerAllowance, rememberUsedInvite, transaction } from "@clarkcant/storage";

import { type Exposure, isLoopbackName, pageAddress } from "./exposure.ts";
import { fingerprintOf } from "./node.ts";
import { invitesToCompare, pairingComparison, readPairingSalt } from "./pairing-comparison.ts";
import { peerClaimUrl, peerOrigin, readAnswer, sanitizeDeliveryError } from "./peer-transport.ts";
import { type PairingDeps, peer as findPeer, recordAcceptedClaim, selfOfferFor, NODE_ID_TAKEN_MESSAGE, heldByAnotherKey, signClaim } from "./peers.ts";

/**
 * Joining a machine whose pairing code a person brought here.
 *
 * This node introduces itself to the one that made the code and writes down who answered. Neither trusts the other for
 * it: both now show one number made from all they sent each other, and nothing passes between them until a person has seen
 * the same number on both and said so on each machine.
 */

/** How long the other machine has to answer: a person is waiting on it. */
const JOIN_TIMEOUT_MS = 10_000;

export type JoinRefusalCode =
  /** What was pasted is not a pairing code. */
  | "CODE_UNREADABLE"
  /** The code was made by this very machine. */
  | "OWN_INVITE"
  /** This machine's address, as the other one would have to reach it, is missing or is not one. */
  | "ENDPOINT_NEEDED"
  /** Something answered at that address, and it is not the machine that made the code. */
  | "FINGERPRINT_MISMATCH"
  /** The code says that machine shows a number to compare, and the answer came without what it is made from. */
  | "COMPARISON_MISSING"
  | "UNREACHABLE"
  | "INVITE_UNKNOWN"
  | "INVITE_EXPIRED"
  | "INVITE_ALREADY_CLAIMED"
  /** A trusted machine with another key already has the id the code names, on this side or on the other. */
  | "NODE_ID_TAKEN"
  /** The other machine refused for a reason this build has no word for. */
  | "REFUSED";

export type JoinOutcome = { ok: true; peer: PeerRecord } | { ok: false; code: JoinRefusalCode; message: string };

/** How far ahead of the other machine's clock this one's may be before a code that is still good is refused here. */
const CLOCKS_APART_MS = 60 * 60_000;

const ISSUER_REFUSALS: ReadonlySet<string> = new Set(["INVITE_UNKNOWN", "INVITE_EXPIRED", "INVITE_ALREADY_CLAIMED", "NODE_ID_TAKEN"]);

export async function joinWithCode(
  deps: PairingDeps,
  input: { code: string; endpoint: string | undefined },
  client: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<JoinOutcome> {
  const refuse = (code: JoinRefusalCode, message: string): JoinOutcome => ({ ok: false, code, message });
  const invite = decodePairingCode(input.code);
  if (invite === undefined || !nodeIdSchema.safeParse(invite.issuerNodeId).success) {
    return refuse("CODE_UNREADABLE", "that is not a pairing code; copy the whole code the other machine shows");
  }
  if (invite.issuerNodeId === deps.identity.nodeId) return refuse("OWN_INVITE", "this machine made that code; use it on the other one");
  // The machine that made it refuses it too, but what answers may be somebody in between, who took the code in time and
  // goes on looking for an answer that makes the two numbers equal. That search has to end here as well.
  if (Date.parse(deps.now()) >= Date.parse(invite.expiresAt) + CLOCKS_APART_MS) return refuse("INVITE_EXPIRED", ISSUER_MESSAGES["INVITE_EXPIRED"] ?? "");

  let theirs: URL;
  try {
    theirs = peerOrigin(invite.endpoint);
  } catch {
    return refuse("CODE_UNREADABLE", "the address in that code is not one a machine can be reached at");
  }
  // A code proves no key, so under the id of a machine still trusted none is taken, whatever fingerprint it names.
  if (heldByAnotherKey(deps.db, invite.issuerNodeId, () => false)) {
    return refuse("NODE_ID_TAKEN", NODE_ID_TAKEN_MESSAGE);
  }
  const own = readOwnEndpoint(input.endpoint, theirs);
  if (!own.ok) return refuse("ENDPOINT_NEEDED", own.message);

  const deadline = AbortSignal.timeout(client.timeoutMs ?? JOIN_TIMEOUT_MS);
  const self = selfOfferFor(deps, own.endpoint, invite.issuerNodeId);
  const signature = signClaim(deps.identity, { inviteId: invite.inviteId, to: invite.issuerNodeId, offer: self });
  let response: Response;
  let text: string | undefined;
  try {
    response = await (client.fetchImpl ?? fetch)(peerClaimUrl(invite.endpoint), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inviteId: invite.inviteId, node: self, compares: true, ...(signature === undefined ? {} : { signature }) }),
      // The code names one address. Anywhere it is sent on to is not the machine the person is looking at.
      redirect: "error",
      signal: deadline,
    });
    text = await readAnswer(response, deadline);
  } catch (cause) {
    return refuse("UNREACHABLE", `the other machine did not answer at ${theirs.origin} (${sanitizeDeliveryError(cause instanceof Error ? cause.message : String(cause))})`);
  }

  const answer = objectFrom(text);
  if (!response.ok) {
    const code = typeof answer?.["code"] === "string" ? answer["code"] : "";
    if (ISSUER_REFUSALS.has(code)) return refuse(code as JoinRefusalCode, ISSUER_MESSAGES[code] ?? "the other machine refused that code");
    return refuse("REFUSED", `the other machine answered ${String(response.status)} and did not take the code`);
  }
  const issuer = objectOf(answer?.["issuer"]);
  const read = (key: string): string => (typeof issuer?.[key] === "string" ? (issuer[key] as string) : "");
  const tokenHash = answer?.["tokenHash"];
  if (typeof tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(tokenHash) || read("publicKey") === "") {
    return refuse("REFUSED", "what answered at that address is not a ClarkCant this one can pair with");
  }
  // The key that answered has to be the one the code was made with: the address alone proves nothing.
  if (read("nodeId") !== invite.issuerNodeId || fingerprintOf(read("publicKey")) !== invite.fingerprint) {
    return refuse("FINGERPRINT_MISMATCH", "a different machine answered than the one that made the code; nothing was paired");
  }
  const features = readPeerFeatures(issuer?.["features"]);
  // A build from before the number sends none back. Then there is nothing to compare, and the person is told so.
  const salt = readPairingSalt(answer?.["salt"]);
  if (salt === undefined && invitesToCompare(invite.inviteId)) {
    return refuse("COMPARISON_MISSING", "the machine that made the code shows a number to compare, and the answer came without it, so something in between changed it; nothing was paired here, and that machine must not be told to trust this one");
  }
  // One write: the pairing, and the introduction that ending it before it is confirmed names to the other machine.
  transaction(deps.db, () => {
    recordAcceptedClaim(deps, {
      offer: {
        nodeId: invite.issuerNodeId,
        label: read("label"),
        endpoint: theirs.origin,
        publicKey: read("publicKey"),
        fingerprint: invite.fingerprint,
        ...(features === undefined ? {} : { features }),
      },
      tokenHash,
      ...(salt === undefined ? {} : {
        comparison: pairingComparison({
          inviteId: invite.inviteId, salt, joiner: self,
          issuer: { nodeId: invite.issuerNodeId, publicKey: read("publicKey"), endpoint: invite.endpoint, tokenHash },
        }),
      }),
    });
    rememberUsedInvite(deps.db, { ...invite, createdAt: deps.now() }, deps.identity.nodeId, deps.now());
  });
  // Read back, so what is shown went through the same cleaning as everything a peer says of itself.
  const peer = findPeer(deps, invite.issuerNodeId);
  return peer === undefined ? refuse("REFUSED", "the pairing could not be written down here") : { ok: true, peer };
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function objectFrom(text: string | undefined): Record<string, unknown> | undefined {
  try {
    return objectOf(JSON.parse(text ?? ""));
  } catch {
    return undefined;
  }
}

const ISSUER_MESSAGES: Readonly<Record<string, string>> = {
  INVITE_UNKNOWN: "the other machine does not know that code; make a new one there",
  INVITE_EXPIRED: "that code has run out; make a new one on the other machine",
  INVITE_ALREADY_CLAIMED: "that code was already used; make a new one on the other machine",
  NODE_ID_TAKEN: "the other machine already trusts one under this id and could not tell that this is it; end that pairing there first",
};

/**
 * This machine's own address, as the person gave it. The loopback name means "this computer" on every computer, so it is
 * taken only when the other machine is reached the same way, which is two nodes on one computer.
 */
function readOwnEndpoint(given: string | undefined, theirs: URL): { ok: true; endpoint: string } | { ok: false; message: string } {
  const text = given?.trim() ?? "";
  if (text === "") return { ok: false, message: "say which address the other machine can reach this one at" };
  let own: URL;
  try {
    own = peerOrigin(text);
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : String(cause) };
  }
  if (isLoopbackName(own.hostname) && !isLoopbackName(theirs.hostname)) {
    return { ok: false, message: `${own.hostname} only means this computer to itself; give an address the other machine can reach` };
  }
  return { ok: true, endpoint: own.origin };
}

/** Where another machine can reach this one, as far as this one can tell: the address it was opened to others at. */
export function reachableEndpoint(exposure: Exposure, host: string | string[] | undefined): string | undefined {
  if (exposure.publicOrigin !== undefined && !isLoopbackName(new URL(exposure.publicOrigin).hostname)) return exposure.publicOrigin;
  const here = pageAddress(exposure, { host });
  return here.ok && !isLoopbackName(new URL(here.origin).hostname) ? here.origin : undefined;
}

export function pairingSelf(deps: PairingDeps, endpoint: string | undefined): PairingSelf {
  const { nodeId, label, fingerprint } = deps.identity;
  return { nodeId, label, fingerprint, ...(endpoint === undefined ? {} : { endpoint }) };
}

/** What its owner lets a machine run work in here. One that is not confirmed, or whose pairing ended, may run nothing. */
export function worksHere(db: Database, peer: PeerRecord, at: Instant): NonNullable<PairedMachine["worksHere"]> | null {
  const allowed = peer.trustedAt === null || peer.revokedAt !== null ? undefined : livePeerAllowance(db, peer.peerNodeId, at);
  if (allowed === undefined) return null;
  // A project can be given both as a folder and as a repository: one place to the person, and one they may change if either is.
  const places = new Map<string, boolean>();
  for (const { resourceId, kind, access } of allowed.grant.resources) {
    places.set(resourceId, (places.get(resourceId) ?? true) && kind !== "repository" && access === "read");
  }
  const effects = allowed.grant.allowedEffectCategories ?? [];
  return {
    places: [...places].map(([name, readOnly]) => ({ name, readOnly })),
    ...(effects.some((effect) => effect === "external-write" || effect === "communication") ? { actsOutside: true } : {}),
    ...((allowed.grant.budget?.maxArtifactBytes ?? 0) > 0 ? { returnsFiles: true } : {}),
    until: allowed.grant.expiresAt,
  };
}

/** A paired machine as the person's own app shows it. The token hash and the key stay here. */
export function pairedMachine(peer: PeerRecord): PairedMachine {
  return {
    nodeId: peer.peerNodeId,
    label: peer.label ?? null,
    endpoint: peer.endpoint,
    fingerprint: peer.fingerprint,
    comparison: peer.comparison ?? null,
    pairedAt: peer.pairedAt,
    trustedAt: peer.trustedAt,
    revokedAt: peer.revokedAt,
  };
}
