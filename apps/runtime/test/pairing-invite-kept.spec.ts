import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Instant } from "@clarkcant/contracts";
import { createPairInvite, latestInviteBetween, migrate, openDatabase, rememberUsedInvite } from "@clarkcant/storage";

const AT = "2026-09-16T10:00:00.000Z" as Instant;
const invite = (issuerNodeId: string) => ({
  inviteId: "inv_c1", issuerNodeId, endpoint: "http://10.0.0.7:8765", fingerprint: "print", createdAt: AT, expiresAt: AT,
});

describe("the invitation a pairing came from", () => {
  it("is kept again when the same id comes back, and never rewrites one this node made", () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-invite-"));
    const db = openDatabase({ path: join(dir, "node.sqlite") });
    try {
      migrate(db);
      // A node restored from a copy of its data can hand out an id it already did.
      rememberUsedInvite(db, invite("node_other"), "node_self", AT);
      expect(() => rememberUsedInvite(db, invite("node_other"), "node_self", AT)).not.toThrow();
      expect(latestInviteBetween(db, "node_self", "node_other")).toEqual({ inviteId: "inv_c1" });

      createPairInvite(db, { ...invite("node_self"), inviteId: "inv_c2" });
      rememberUsedInvite(db, { ...invite("node_other"), inviteId: "inv_c2" }, "node_self", AT);
      expect(latestInviteBetween(db, "node_self", "node_other")).toEqual({ inviteId: "inv_c1" });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
