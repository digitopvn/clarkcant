import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { nowInstant } from "@clarkcant/contracts";
import { revokePeer, upsertPeer } from "@clarkcant/storage";

import { bootRuntime, fingerprintOf } from "../src/node.ts";

/**
 * The node's device key.
 *
 * Pairing is a comparison of keys, not of names, so the key has to exist before any of that can be
 * honest: an invite carries a fingerprint, and a fingerprint has to name something. These cover the
 * three properties the rest of the pairing flow assumes - a fresh node has one, a reboot keeps it,
 * and a node installed before keys existed gains one without becoming a different node.
 */

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "cc-identity-"));
}

const FINGERPRINT = /^([0-9a-f]{4}:){7}[0-9a-f]{4}$/;

describe("a node's device key", () => {
  it("is created with the node and reported as a fingerprint a person can read aloud", () => {
    const dir = tempDir();
    const runtime = bootRuntime({ dataDir: dir, label: "test node" });
    try {
      expect(runtime.identity.publicKey).toContain("BEGIN PUBLIC KEY");
      expect(runtime.identity.fingerprint).toBe(fingerprintOf(runtime.identity.publicKey));
      expect(runtime.identity.fingerprint).toMatch(FINGERPRINT);
    } finally {
      runtime.close();
    }
  });

  it("survives a reboot unchanged", () => {
    const dir = tempDir();
    const first = bootRuntime({ dataDir: dir, label: "test node" });
    const before = { ...first.identity };
    first.close();

    const second = bootRuntime({ dataDir: dir, label: "test node" });
    try {
      expect(second.identity.nodeId).toBe(before.nodeId);
      expect(second.identity.publicKey).toBe(before.publicKey);
      expect(second.identity.fingerprint).toBe(before.fingerprint);
    } finally {
      second.close();
    }
  });

  it("is added in place to an identity that predates keys, without changing who the node is", () => {
    const dir = tempDir();
    const created = bootRuntime({ dataDir: dir, label: "test node" });
    const { nodeId, ownerPrincipalId, localToken, createdAt } = created.identity;
    created.close();

    // Exactly the shape a node installed before device keys existed has on disk.
    const path = join(dir, "identity.json");
    writeFileSync(path, `${JSON.stringify({ nodeId, ownerPrincipalId, label: "test node", createdAt, localToken }, null, 2)}\n`);

    const upgraded = bootRuntime({ dataDir: dir, label: "test node" });
    try {
      // The node id and the local token are what every grant, preference and pairing is recorded
      // against, so an upgrade that changed either would orphan all of it.
      expect(upgraded.identity.nodeId).toBe(nodeId);
      expect(upgraded.identity.localToken).toBe(localToken);
      expect(upgraded.identity.fingerprint).toMatch(FINGERPRINT);

      // Written back, so the next boot reuses this key instead of minting a second one.
      const onDisk = JSON.parse(readFileSync(path, "utf8")) as { fingerprint?: string };
      expect(onDisk.fingerprint).toBe(upgraded.identity.fingerprint);
    } finally {
      upgraded.close();
    }
  });

  it("gets a key it can sign with only while no machine holds its old public half", () => {
    const dir = tempDir();
    const path = join(dir, "identity.json");
    const first = bootRuntime({ dataDir: dir, label: "test node" });
    upsertPeer(first.db, {
      peerNodeId: "node_other", endpoint: "http://127.0.0.1:1", publicKey: "key", fingerprint: "print", tokenHash: "hash",
      pairedAt: nowInstant(), trustedAt: nowInstant(), revokedAt: null,
    });
    first.close();
    // Exactly the shape written before the private half was kept.
    const { privateKey: _dropped, ...unsigned } = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify(unsigned));

    const paired = bootRuntime({ dataDir: dir, label: "test node" });
    expect(paired.identity.publicKey).toBe(unsigned["publicKey"]);
    expect(paired.identity.privateKey).toBeUndefined();
    revokePeer(paired.db, "node_other", nowInstant());
    paired.close();

    const alone = bootRuntime({ dataDir: dir, label: "test node" });
    try {
      expect(alone.identity.nodeId).toBe(unsigned["nodeId"]);
      expect(alone.identity.publicKey).not.toBe(unsigned["publicKey"]);
      expect(alone.identity.fingerprint).toBe(fingerprintOf(alone.identity.publicKey));
      expect(alone.identity.privateKey).toContain("BEGIN PRIVATE KEY");
    } finally {
      alone.close();
    }
  });
});

describe.skipIf(process.platform === "win32")("what another account on the same computer can read", () => {
  const FILES = ["identity.json", "node.sqlite", "node.sqlite-wal", "node.sqlite-shm"];
  const others = (path: string): number => statSync(path).mode & 0o077;

  it("is nothing: the folder a node makes for its data, and the conversations and keys in it, are its owner's", () => {
    const dir = join(tempDir(), "data");
    const runtime = bootRuntime({ dataDir: dir, label: "test node" });
    try {
      expect(others(dir)).toBe(0);
      for (const name of FILES) expect(others(join(dir, name)), name).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it("is taken back from data an earlier version left readable, and the folder itself stays as the owner set it", () => {
    const dir = tempDir();
    bootRuntime({ dataDir: dir, label: "test node" }).close();
    chmodSync(dir, 0o755);
    chmodSync(join(dir, "node.sqlite"), 0o644);
    const again = bootRuntime({ dataDir: dir, label: "test node" });
    try {
      for (const name of FILES) expect(others(join(dir, name)), name).toBe(0);
      expect(statSync(dir).mode & 0o777).toBe(0o755);
    } finally {
      again.close();
    }
  });
});
