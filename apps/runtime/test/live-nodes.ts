import { mkdtempSync } from "node:fs";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect } from "vitest";

import { PEER_FEATURES } from "@clarkcant/contracts";

import { type PeerOffer, outboundPeerToken, peerTokenHash, signClaim } from "../src/peers.ts";
import { createNodeServer } from "../src/server.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * Real nodes for a test: each its own data directory, database and port, with real HTTP between them.
 *
 * Shared by the journeys that need two Clarks — a peer's signal, a delegated task — so each one pairs them the way a
 * person does rather than by writing rows, and a change to pairing breaks them all at once instead of one quietly.
 */

export interface LiveNode {
  base: string;
  services: NodeServices;
  /** The local bearer token: what authorizes commands on this machine, and never what a peer holds. */
  token: string;
  stop: () => Promise<void>;
}

export interface CallResult {
  status: number;
  body: Record<string, unknown>;
}

export function liveNodes(): {
  /** `again` is a node of this set that was started before: it is stopped, and starts on its own data and address. */
  start: (label: string, prepare?: (services: NodeServices) => void, again?: LiveNode) => Promise<LiveNode>;
  stopAll: () => Promise<void>;
} {
  const running: LiveNode[] = [];
  const dirs: string[] = [];
  const end = async (node: LiveNode): Promise<void> => {
    node.services.automation?.stop();
    node.services.peerDelivery?.stop();
    await node.stop();
    node.services.runtime.close();
  };
  return {
    async start(label, prepare, again) {
      let dir = again?.services.runtime.dataDir;
      const before = running.findIndex((node) => node.base === again?.base);
      if (before >= 0) for (const node of running.splice(before, 1)) await end(node);
      if (dir === undefined) {
        dir = mkdtempSync(join(tmpdir(), "clarkcant-live-node-"));
        dirs.push(dir);
      }
      const services = bootNodeServices({ dataDir: dir, label });
      prepare?.(services);
      const server = createNodeServer({ services, origin: "http://127.0.0.1", onWarning: () => undefined });
      const port = again === undefined ? 0 : Number(new URL(again.base).port);
      await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
      const address = server.address() as AddressInfo;
      const node: LiveNode = {
        base: `http://127.0.0.1:${String(address.port)}`,
        services,
        token: services.runtime.identity.localToken,
        // Every connection, not only the ones idle right now: the node keeps an idle one open for a minute, and one that
        // goes idle after `close` would hold the stop (and the test's teardown) open that long.
        stop: () =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      };
      running.push(node);
      return node;
    },
    async stopAll() {
      for (const node of running.splice(0)) await end(node);
      for (const dir of dirs.splice(0)) await removeTestDirectory(dir);
    },
  };
}

export async function call(
  node: LiveNode,
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {},
): Promise<CallResult> {
  const response = await fetch(`${node.base}${path}`, {
    method: init.method ?? "POST",
    headers: {
      "content-type": "application/json",
      ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text === "" ? {} : (JSON.parse(text) as Record<string, unknown>) };
}

export function identityOf(node: LiveNode) {
  return node.services.runtime.identity;
}

/** The token a node presents to a specific peer. Derived, so both sides can compute it without it travelling. */
export function tokenFor(presenter: LiveNode, peer: LiveNode): string {
  return outboundPeerToken(identityOf(presenter).localToken, identityOf(peer).nodeId);
}

export function offerTo(node: LiveNode, peer: LiveNode, advertise: boolean): PeerOffer {
  return {
    nodeId: identityOf(node).nodeId,
    label: identityOf(node).label,
    endpoint: node.base,
    publicKey: identityOf(node).publicKey,
    fingerprint: identityOf(node).fingerprint,
    tokenHash: peerTokenHash(tokenFor(node, peer)),
    ...(advertise ? { features: [...PEER_FEATURES] } : {}),
  };
}

/**
 * Pair two live nodes the way a person would: an invitation, a claim, and a confirmation on each side.
 *
 * `advertise` has each offer say what its node takes, as this build's own pairing does; without it the offers are a
 * build's from before features, and each node learns the other's from the answers to what it delivers.
 */
export async function pair(a: LiveNode, b: LiveNode, options: { advertise?: boolean } = {}): Promise<void> {
  const advertise = options.advertise === true;
  const invite = await call(a, "/peers/invites", { body: { endpoint: a.base }, token: a.token });
  expect(invite.status).toBe(201);
  const inviteId = (invite.body["invite"] as { inviteId: string }).inviteId;
  const offer = offerTo(b, a, advertise);
  const signature = signClaim(identityOf(b), { inviteId, to: identityOf(a).nodeId, offer });
  const claim = await call(a, "/peers/claim", { body: { inviteId, node: offer, signature } });
  expect(claim.status).toBe(200);
  const record = await call(b, "/peers/record", {
    body: { node: { ...offerTo(a, b, advertise), tokenHash: String(claim.body["tokenHash"]) } },
    token: b.token,
  });
  expect(record.status).toBe(201);
  expect((await call(a, `/peers/${identityOf(b).nodeId}/confirm`, { token: a.token })).status).toBe(200);
  expect((await call(b, `/peers/${identityOf(a).nodeId}/confirm`, { token: b.token })).status).toBe(200);
}
