import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_EXECUTION_POLICY_CONFIG, type EffectCategory, type ExecutionPolicyConfig, type Instant } from "@clarkcant/contracts";
import { type Database, migrate, openDatabase } from "@clarkcant/storage";

import type { ExecutionQuestion } from "../src/execution-policy.ts";
import {
  commandGrantSubject, createGrantFromOffer, decideWithGrants, grantCovers, grantOfferFor, listPermissionGrants, revokePermissionGrant,
  saveGrantOffer,
} from "../src/permission-grants.ts";

/**
 * Remembered permission. The failure these guard against is a silent widening: an answer given once that later lets
 * through something the person did not see, or that outlives what they tightened afterwards.
 */

const DIGEST = "sha256:0123456789abcdef0123456789abcdef01234567";
const PRINCIPAL = "user_owner";
const REPO = "/work/atlas";
let db: Database;
let clock = Date.parse("2026-10-01T00:00:00.000Z");
let ids = 0;
const now = (): Instant => new Date(clock).toISOString() as Instant;

beforeEach(() => {
  db = openDatabase({ path: ":memory:" });
  migrate(db);
});
afterEach(() => db.close());

const guarded: ExecutionPolicyConfig = { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "guarded" };

function question(category: EffectCategory, change: Partial<ExecutionQuestion> = {}): ExecutionQuestion {
  return {
    policy: guarded,
    action: { kind: "effect", category, operationDigest: DIGEST, description: "something" },
    intent: { kind: "interactive", principalId: PRINCIPAL, origin: "person" },
    ...change,
  } as ExecutionQuestion;
}

function remember(command: string, scope: "session" | "standing", conversationId = "conv_a") {
  const offer = grantOfferFor(question("external-write"), commandGrantSubject(command, REPO));
  if (offer === undefined) throw new Error(`nothing offered for ${command}`);
  const approvalId = `appr_${++ids}`;
  saveGrantOffer(db, { approvalId, principalId: PRINCIPAL, offer });
  return createGrantFromOffer({ db, now, newId: (prefix) => `${prefix}_${++ids}` }, { approvalId, principalId: PRINCIPAL, scope, conversationId })!;
}

const decide = (command: string, change: Partial<ExecutionQuestion> = {}, conversationId = "conv_a", cwd = REPO, category: EffectCategory = "external-write") =>
  decideWithGrants({ db, principalId: PRINCIPAL, now, conversationId }, question(category, change), { kind: "command", command, cwd }).kind;

describe("what a remembered command covers", () => {
  it("covers a fixed verb with other arguments in that folder, and nothing beyond it", () => {
    remember("git push origin main", "standing");
    expect(decide("git push origin feature")).toBe("execute");
    expect(decide("git push origin feature", {}, "conv_b", `${REPO}/packages/one`)).toBe("execute");
    for (const other of [
      "git commit -m x",
      "git push origin main && npm publish",
      "git push origin main > log.txt",
      "git push $REMOTE main",
      "git push https://example.test/other.git main",
      "git push git@example.test:other/repo.git main",
      "git push --receive-pack=./evil origin main",
      "GIT_SSH_COMMAND=./evil git push origin main",
    ]) expect(decide(other), other).toBe("ask");
    expect(decide("git push origin main", {}, "conv_a", "/work/other")).toBe("ask");
    expect(decide("git push origin main", {}, "conv_a", `${REPO}/../other`)).toBe("ask");
  });

  it("remembers anything else word for word", () => {
    const subject = commandGrantSubject("node deploy.js --env staging", REPO)!;
    expect(subject).toMatchObject({ kind: "command", exact: true });
    expect(grantCovers(subject, { kind: "command", command: "node deploy.js --env staging", cwd: REPO })).toBe(true);
    expect(grantCovers(subject, { kind: "command", command: "node deploy.js --env production", cwd: REPO })).toBe(false);
    expect(grantCovers(subject, { kind: "command", command: "node deploy.js --env staging --force", cwd: REPO })).toBe(false);
  });

  it("offers nothing for a line that is not one plain command", () => {
    for (const command of ["ls; rm -r .", "echo x > y", "echo $(whoami)", "echo $HOME", "A=1 node x.js", ""]) {
      expect(commandGrantSubject(command, REPO), command).toBeUndefined();
    }
  });
});

describe("what a permission can never do", () => {
  it("is offered for no destructive, financial, communication or capture effect, and honoured for none", () => {
    remember("git push origin main", "standing");
    for (const category of ["destructive", "financial", "communication", "media-capture"] as const) {
      expect(grantOfferFor(question(category), commandGrantSubject("git push", REPO))).toBeUndefined();
      expect(decide("git push origin main", {}, "conv_a", REPO, category)).not.toBe("execute");
    }
  });

  it("loses to a prohibition, a rule, ask mode, a hard boundary and a caller that is not the person", () => {
    remember("git push origin main", "standing");
    const tightened: Partial<ExecutionQuestion>[] = [
      { policy: { ...guarded, prohibition: "all" } },
      { policy: { ...guarded, rules: [{ effectCategory: "external-write", decision: "ask" }] } },
      { policy: { ...guarded, rules: [{ effectCategory: "external-write", decision: "deny" }] } },
      { policy: { ...guarded, mode: "ask" } },
      { hardBoundary: { kind: "os-permission", because: "the operating system asks for this" } } as Partial<ExecutionQuestion>,
      { intent: { kind: "interactive", principalId: PRINCIPAL, origin: "mcp" } } as Partial<ExecutionQuestion>,
    ];
    for (const change of tightened) {
      expect(decide("git push origin main", change), JSON.stringify(change)).not.toBe("execute");
      expect(grantOfferFor(question("external-write", change), commandGrantSubject("git push", REPO))).toBeUndefined();
    }
  });
});

describe("how long it lasts", () => {
  it("keeps a session answer to its conversation and twelve hours", () => {
    remember("git push origin main", "session");
    expect(decide("git push origin main")).toBe("execute");
    expect(decide("git push origin main", {}, "conv_b")).toBe("ask");
    clock += 12 * 60 * 60_000 + 1;
    expect(decide("git push origin main")).toBe("ask");
    expect(listPermissionGrants(db, PRINCIPAL, now())).toEqual([]);
  });

  it("ends the moment it is revoked, and only its owner can revoke it", () => {
    const grant = remember("git push origin main", "standing");
    expect(revokePermissionGrant(db, { grantId: grant.grantId, principalId: "user_other", at: now() })).toBe(false);
    expect(decide("git push origin main")).toBe("execute");
    expect(revokePermissionGrant(db, { grantId: grant.grantId, principalId: PRINCIPAL, at: now() })).toBe(true);
    expect(decide("git push origin main")).toBe("ask");
  });

  it("binds a capability answer to the package generation it was given on", () => {
    const subject = { kind: "capability", capabilityRef: "notes.write@1", generation: "gen_1" } as const;
    expect(grantCovers(subject, { kind: "capability", capabilityRef: "notes.write@1", generation: "gen_1" })).toBe(true);
    expect(grantCovers(subject, { kind: "capability", capabilityRef: "notes.write@1", generation: "gen_2" })).toBe(false);
  });
});
