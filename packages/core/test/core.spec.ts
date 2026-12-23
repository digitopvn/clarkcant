import { beforeEach, describe, expect, it } from "vitest";

import {
  type CapabilityDescriptor,
  type Instant,
  instantSchema,
  nodeIdSchema,
  principalIdSchema,
  type TaskRecord,
} from "@clarkcant/contracts";
import { getTask, migrate, openDatabase } from "@clarkcant/storage";

import {
  acquireLease,
  activateGeneration,
  advanceInstall,
  approveTaskStatesAreConsistent,
  checkSuccessPreconditions,
  claimLiveOwner,
  liveOwnerOf,
  compileBinding,
  createInstance,
  createTask,
  decideApproval,
  disambiguate,
  emergencyStopActive,
  getPlan,
  invocationPreflight,
  joinOrCreatePlan,
  listCapabilitySummaries,
  markEffectUnknown,
  mayActUnderLease,
  mayDelegateFurther,
  precheckInvocation,
  prepareEffect,
  recordConsent,
  recordEvidence,
  registerCapability,
  requestApproval,
  requestEmergencyStop,
  resolveExecutionNode,
  rollbackGeneration,
  type RouteCandidate,
  type RouteOutcome,
  type RouteRequest,
  routeTask,
  saveActionBinding,
  updateReadiness,
  applyTaskEvent,
  handleUserMessage,
} from "../src/index.ts";

const AT = instantSchema.parse("2026-09-16T04:00:00.000Z");
const LATER = instantSchema.parse("2026-09-16T05:00:00.000Z");
const NODE_A = nodeIdSchema.parse("node_a");
const NODE_B = nodeIdSchema.parse("node_b");
const OWNER = principalIdSchema.parse("prin_owner");
const USER = { principalId: OWNER, kind: "user" as const, nodeId: NODE_A };
const CONDUCTOR = { principalId: principalIdSchema.parse("prin_conductor"), kind: "conductor" as const, nodeId: NODE_A };

let counter = 0;

function makeDeps(nodeId = NODE_A) {
  const db = openDatabase({ path: ":memory:" });
  migrate(db);
  db.prepare(
    "INSERT INTO conversations (conversation_id, home_node_id, created_at, updated_at) VALUES (?,?,?,?)",
  ).run("conv_1", nodeId, AT, AT);
  return {
    db,
    nodeId,
    now: () => AT,
    newId: (prefix: string) => `${prefix}_${String(++counter).padStart(6, "0")}`,
  };
}

let deps: ReturnType<typeof makeDeps>;
beforeEach(() => {
  deps = makeDeps();
});

describe("task lifecycle persistence (T17)", () => {
  it("creates a task and records an event for it", () => {
    const task = createTask(deps, {
      conversationId: "conv_1" as never,
      goal: "read the fixture file and summarise it",
      principal: USER,
    });
    expect(task.state).toBe("queued");
    const events = deps.db.prepare("SELECT COUNT(*) AS n FROM events WHERE task_id = ?").get(task.taskId) as {
      n: number;
    };
    expect(Number(events.n)).toBe(1);
  });

  it("refuses an illegal transition instead of ignoring it", () => {
    const task = createTask(deps, {
      conversationId: "conv_1" as never,
      goal: "goal",
      principal: USER,
    });
    const outcome = applyTaskEvent(deps, task.taskId, "verify.passed");
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.code).toBe("ILLEGAL_TRANSITION");
  });

  it("increments the revision and logs each state change", () => {
    const task = createTask(deps, { conversationId: "conv_1" as never, goal: "goal", principal: USER });
    const first = applyTaskEvent(deps, task.taskId, "resolve.start");
    expect(first.ok).toBe(true);
    expect(first.ok && first.task.revision).toBe(1);
    expect(first.ok && first.task.state).toBe("resolving");
  });

  it("keeps the disposition column consistent with the contract reducer", () => {
    // The storage layer mirrors the disposition mapping to avoid importing the
    // reducer into a query path; this asserts the two have not drifted.
    expect(approveTaskStatesAreConsistent()).toBe(true);
  });
});

describe("success gating (T18)", () => {
  function runningTask(): TaskRecord {
    const task = createTask(deps, { conversationId: "conv_1" as never, goal: "do the thing", principal: USER });
    applyTaskEvent(deps, task.taskId, "resolve.start");
    applyTaskEvent(deps, task.taskId, "resolve.ready", { executionNodeId: NODE_A });
    applyTaskEvent(deps, task.taskId, "dispatch.acknowledged");
    // Read through the repository rather than casting a raw row: the row uses
    // snake_case columns and a cast would silently produce undefined fields.
    const stored = getTask(deps.db, task.taskId);
    if (!stored) throw new Error("task disappeared");
    return stored;
  }

  it("refuses success with no evidence at all", () => {
    const task = runningTask();
    const check = checkSuccessPreconditions(deps, task.taskId, []);
    expect(check.allowed).toBe(false);
    expect(check.allowed === false && check.code).toBe("NO_EVIDENCE");
  });

  it("refuses success when evidence exists but nothing was verified", () => {
    const task = runningTask();
    const result = recordEvidence(deps, {
      taskId: task.taskId,
      evidence: { kind: "test-output", summary: "the command exited 0", verdict: "not-verified" },
    });
    const check = checkSuccessPreconditions(deps, task.taskId, [result.evidence]);
    expect(check.allowed).toBe(false);
    expect(check.allowed === false && check.code).toBe("NO_EVIDENCE");
  });

  it("refuses success while an effect outcome is still unknown", () => {
    const task = runningTask();
    const result = recordEvidence(deps, {
      taskId: task.taskId,
      evidence: { kind: "exit-status", summary: "worker exited 0", verdict: "verified" },
    });
    const effect = prepareEffect(deps, {
      taskId: task.taskId,
      executorNodeId: NODE_A,
      category: "external-write",
      capabilityRef: "calendar.events.create@1" as never,
      intent: "create the event",
      operationDigest: "sha256:aa",
      externalSupportsDedup: false,
    });
    // Simulate a submit whose acknowledgement never arrived.
    deps.db.prepare("UPDATE effects SET state = 'submitted', submit_attempts = 1 WHERE effect_id = ?").run(effect.effectId);

    const check = checkSuccessPreconditions(deps, task.taskId, [result.evidence]);
    expect(check.allowed).toBe(false);
    expect(check.allowed === false && check.code).toBe("EFFECT_UNSETTLED");
  });

  it("allows success only with verified evidence and no unsettled effect", () => {
    const task = runningTask();
    const result = recordEvidence(deps, {
      taskId: task.taskId,
      evidence: { kind: "file-diff", summary: "the fixture file changed as expected", verdict: "verified" },
    });
    const check = checkSuccessPreconditions(deps, task.taskId, [result.evidence]);
    expect(check.allowed).toBe(true);
  });

  it("refuses success when evidence contradicts the expected outcome", () => {
    const task = runningTask();
    const result = recordEvidence(deps, {
      taskId: task.taskId,
      evidence: { kind: "test-output", summary: "2 of 5 tests failed", verdict: "contradicted" },
    });
    const check = checkSuccessPreconditions(deps, task.taskId, [result.evidence]);
    expect(check.allowed).toBe(false);
    expect(check.allowed === false && check.code).toBe("EVIDENCE_CONTRADICTED");
  });

  it("moves the task to uncertain when an effect outcome is unknown (T05)", () => {
    const task = runningTask();
    const effect = prepareEffect(deps, {
      taskId: task.taskId,
      executorNodeId: NODE_A,
      category: "external-write",
      capabilityRef: "calendar.events.create@1" as never,
      intent: "create the event",
      operationDigest: "sha256:bb",
      externalSupportsDedup: false,
    });
    const outcome = markEffectUnknown(deps, effect.effectId, "the request timed out after it was submitted");
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.task.state).toBe("uncertain");
    const row = deps.db.prepare("SELECT state FROM effects WHERE effect_id = ?").get(effect.effectId) as {
      state: string;
    };
    expect(row.state).toBe("unknown");
  });
});

describe("leases and fencing (T14, T59)", () => {
  it("allocates a monotonically increasing epoch per resource", () => {
    const first = acquireLease(deps, {
      resourceNodeId: NODE_A,
      resourceId: "ws_main",
      resourceKind: "workspace",
      ttlMs: 60_000,
    });
    expect(first.ok).toBe(true);
    expect(first.ok && first.lease.epoch).toBe(1);

    // A second holder is refused while the first lease is live.
    const second = acquireLease(deps, {
      resourceNodeId: NODE_A,
      resourceId: "ws_main",
      resourceKind: "workspace",
      ttlMs: 60_000,
    });
    expect(second.ok).toBe(false);
    expect(second.ok === false && second.code).toBe("LEASE_HELD");
  });

  it("fences out a holder whose epoch is behind the resource", () => {
    acquireLease(deps, { resourceNodeId: NODE_A, resourceId: "ws_main", resourceKind: "workspace", ttlMs: 1 });
    // The first lease has already expired at AT + 1 ms, so a new holder takes over
    // with a higher epoch.
    deps.db.prepare("UPDATE leases SET expires_at = ? WHERE released_at IS NULL").run(
      instantSchema.parse("2026-09-16T03:00:00.000Z"),
    );
    const takeover = acquireLease(deps, {
      resourceNodeId: NODE_A,
      resourceId: "ws_main",
      resourceKind: "workspace",
      ttlMs: 60_000,
    });
    expect(takeover.ok).toBe(true);
    expect(takeover.ok && takeover.lease.epoch).toBe(2);

    const stale = mayActUnderLease(deps, { resourceNodeId: NODE_A, resourceId: "ws_main", heldEpoch: 1 });
    expect(stale.allowed).toBe(false);
    expect(stale.allowed === false && stale.code).toBe("STALE_LEASE_EPOCH");

    const current = mayActUnderLease(deps, { resourceNodeId: NODE_A, resourceId: "ws_main", heldEpoch: 2 });
    expect(current.allowed).toBe(true);
  });

  it("records a local emergency stop that does not depend on the network", () => {
    expect(emergencyStopActive(deps).active).toBe(false);
    requestEmergencyStop(deps, { scope: "automation", reason: "user pressed stop" });
    const stop = emergencyStopActive(deps);
    expect(stop.active).toBe(true);
    expect(stop.active && stop.scope).toBe("automation");
  });
});

describe("approvals", () => {
  it("refuses to let a non-user principal approve an operation", () => {
    const approval = requestApproval(deps, {
      operationDigest: "sha256:op",
      operationDescription: "send the email",
      effectCategory: "communication",
      ttlMs: 60_000,
    });
    const decision = decideApproval(deps, {
      approvalId: approval.approvalId,
      decision: "granted",
      decidingPrincipal: CONDUCTOR,
      seenOperationDigest: "sha256:op",
    });
    expect(decision.ok).toBe(false);
    expect(decision.ok === false && decision.code).toBe("APPROVAL_FORGED");
  });

  it("refuses an approval whose displayed digest does not match the stored operation", () => {
    const approval = requestApproval(deps, {
      operationDigest: "sha256:op",
      operationDescription: "send the email",
      effectCategory: "communication",
      ttlMs: 60_000,
    });
    const decision = decideApproval(deps, {
      approvalId: approval.approvalId,
      decision: "granted",
      decidingPrincipal: USER,
      seenOperationDigest: "sha256:different",
    });
    expect(decision.ok).toBe(false);
    expect(decision.ok === false && decision.code).toBe("APPROVAL_FORGED");
  });

  it("allows a user to approve exactly the operation that was shown", () => {
    const approval = requestApproval(deps, {
      operationDigest: "sha256:op",
      operationDescription: "send the email",
      effectCategory: "communication",
      ttlMs: 60_000,
    });
    const decision = decideApproval(deps, {
      approvalId: approval.approvalId,
      decision: "granted",
      decidingPrincipal: USER,
      seenOperationDigest: "sha256:op",
    });
    expect(decision.ok).toBe(true);
  });

  it("refuses an expired approval", () => {
    const approval = requestApproval(deps, {
      operationDigest: "sha256:op",
      operationDescription: "send the email",
      effectCategory: "communication",
      ttlMs: 1,
    });
    const expiredDeps = { ...deps, now: () => LATER };
    const decision = decideApproval(
      { db: expiredDeps.db, nodeId: expiredDeps.nodeId, now: () => LATER, newId: expiredDeps.newId },
      {
        approvalId: approval.approvalId,
        decision: "granted",
        decidingPrincipal: USER,
        seenOperationDigest: "sha256:op",
      },
    );
    expect(decision.ok).toBe(false);
    expect(decision.ok === false && decision.code).toBe("APPROVAL_EXPIRED");
  });

  it("refuses to decide an approval twice", () => {
    const approval = requestApproval(deps, {
      operationDigest: "sha256:op",
      operationDescription: "send the email",
      effectCategory: "communication",
      ttlMs: 60_000,
    });
    decideApproval(deps, {
      approvalId: approval.approvalId,
      decision: "granted",
      decidingPrincipal: USER,
      seenOperationDigest: "sha256:op",
    });
    const again = decideApproval(deps, {
      approvalId: approval.approvalId,
      decision: "denied",
      decidingPrincipal: USER,
      seenOperationDigest: "sha256:op",
    });
    expect(again.ok).toBe(false);
    expect(again.ok === false && again.code).toBe("APPROVAL_ALREADY_DECIDED");
  });

  it("refuses to decide an approval for a conversation whose home is another node", () => {
    /*
     * The case the requirement names is an executor that needs an approval while the home is out of reach: it must
     * wait rather than approve its own work. The refusal is the same whether the home is merely elsewhere or actually
     * unreachable, because this node has no authority over that conversation either way - which is what lets it hold
     * without a reachability probe this phase does not have.
     */
    deps.db
      .prepare("INSERT INTO conversations (conversation_id, home_node_id, created_at, updated_at) VALUES (?,?,?,?)")
      .run("conv_elsewhere", NODE_B, AT, AT);
    deps.db
      .prepare("INSERT INTO conversation_authority (conversation_id, home_node_id, claimed_at) VALUES (?,?,?)")
      .run("conv_elsewhere", NODE_B, AT);
    deps.db
      .prepare(
        "INSERT INTO tasks (task_id, conversation_id, home_node_id, state, disposition, revision, goal, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      .run("task_elsewhere", "conv_elsewhere", NODE_B, "parked", "waiting", 1, "gửi email cho đối tác", AT, AT);

    const approval = requestApproval(deps, {
      taskId: "task_elsewhere",
      operationDigest: "sha256:elsewhere",
      operationDescription: "send the email",
      effectCategory: "communication",
      ttlMs: 60_000,
    });
    const decision = decideApproval(deps, {
      approvalId: approval.approvalId,
      decision: "granted",
      decidingPrincipal: USER,
      seenOperationDigest: "sha256:elsewhere",
    });

    expect(decision.ok).toBe(false);
    expect(decision.ok === false && decision.code).toBe("NOT_HOME_AUTHORITY");
    // And nothing was decided: the approval is still pending, so the work waits rather than proceeding.
    const row = deps.db.prepare("SELECT decision FROM approvals WHERE approval_id = ?").get(approval.approvalId) as {
      decision: string;
    };
    expect(row.decision).toBe("pending");
  });
});

describe("capability registry (T29)", () => {
  function descriptor(overrides: Partial<CapabilityDescriptor> = {}): CapabilityDescriptor {
    return {
      ref: "project.file.read@1" as CapabilityDescriptor["ref"],
      executionNodeId: NODE_A,
      summary: "read a file",
      resourceKinds: ["file"],
      effectCategory: "read",
      supportsCancellation: true,
      requiresConnection: false,
      readiness: { installed: true, loaded: true, authenticated: true, authorized: true, healthy: true },
      uiAffordances: [],
      ...overrides,
    };
  }

  it("reports a missing capability as installable rather than ready", () => {
    const check = invocationPreflight(deps, "project.file.read@1" as never);
    expect(check.ready).toBe(false);
    expect(check.ready === false && check.code).toBe("CAPABILITY_MISSING");
  });

  it("distinguishes 'needs a connection' from 'not installed'", () => {
    registerCapability(deps, descriptor({ readiness: { installed: true, loaded: true, authenticated: false, authorized: true, healthy: true } }));
    const check = invocationPreflight(deps, "project.file.read@1" as never);
    expect(check.ready === false && check.code).toBe("CAPABILITY_NOT_AUTHENTICATED");
  });

  it("reports a capability whose vendor SDK is unavailable as unsupported, and names the missing prerequisite", () => {
    /*
     * A vendor-backed capability with no SDK on this node. The verdict is "unsupported here" with a reason, not a
     * fixture standing in for the integration: a sample answering as if it were the vendor is the one thing this
     * criterion exists to prevent.
     */
    registerCapability(
      deps,
      descriptor({
        readiness: {
          installed: false,
          loaded: false,
          authenticated: false,
          authorized: false,
          healthy: false,
          blockedReason: "the vendor SDK is not available on this node, so nothing can run this capability",
        },
      }),
    );

    // It is not offered as usable, so nothing can be parked on it as though the integration were there.
    expect(listCapabilitySummaries(deps, { usableOnly: true })).toHaveLength(0);

    const check = invocationPreflight(deps, "project.file.read@1" as never);
    expect(check.ready).toBe(false);
    expect(check.ready === false && check.code).toBe("CAPABILITY_NOT_READY");
    expect(check.ready === false && check.message).toContain("vendor SDK is not available");
  });

  it("stops reporting a capability as usable once a probe fails", () => {
    registerCapability(deps, descriptor());
    expect(invocationPreflight(deps, "project.file.read@1" as never).ready).toBe(true);
    updateReadiness(deps, {
      ref: "project.file.read@1" as never,
      executionNodeId: NODE_A,
      change: { healthy: false },
      at: LATER,
    });
    const after = invocationPreflight(deps, "project.file.read@1" as never);
    expect(after.ready).toBe(false);
    expect(listCapabilitySummaries(deps, { usableOnly: true })).toHaveLength(0);
  });

  it("prefers a node that can actually run the capability", () => {
    registerCapability(deps, descriptor());
    registerCapability(deps, descriptor({ executionNodeId: NODE_B, readiness: { installed: true, loaded: false, authenticated: false, authorized: false, healthy: false, blockedReason: "facet failed to load" } }));
    const resolved = resolveExecutionNode(deps, { ref: "project.file.read@1" as never });
    expect(resolved.nodeId).toBe(NODE_A);
  });

  it("says why no node can run a capability rather than picking one anyway", () => {
    registerCapability(deps, descriptor({ readiness: { installed: true, loaded: false, authenticated: false, authorized: false, healthy: false, blockedReason: "facet failed to load" } }));
    const resolved = resolveExecutionNode(deps, { ref: "project.file.read@1" as never });
    expect(resolved.nodeId).toBeUndefined();
    expect(resolved.nodeId === undefined && resolved.reason).toContain("facet failed to load");
  });
});

describe("install lifecycle (T20, T21, T26)", () => {
  const plan = {
    planId: "plan_1",
    ownerPrincipalId: OWNER,
    requirementKey: "cap:google.calendar.events.list",
    requestedCapabilityRefs: ["google.calendar.events.list@1"],
    candidate: {
      id: "example.calendar-pack",
      version: "0.2.0",
      artifactUrl: "https://registry.example.invalid/calendar.tgz",
      digest: "sha256:aa",
      rationale: "first-party recipe",
      sourceTier: "first-party-recipe" as const,
    },
    resolvedDependencies: [],
    targetNodeId: NODE_A,
    grantedCapabilities: ["google.calendar.events.list@1"],
    effectCategories: ["read" as const],
    dataRecipients: [],
    planDigest: "sha256:plan-v1",
    isolationPlan: [{ facetKind: "tools" as const, isolation: "service" as const }],
    createdAt: AT,
    expiresAt: LATER,
  };

  it("lets two tasks needing the same pack join one plan (T20)", () => {
    const first = joinOrCreatePlan(deps, plan as never);
    expect(first.status).toBe("created");
    const second = joinOrCreatePlan(deps, { ...plan, planId: "plan_2" } as never);
    expect(second.status).toBe("joined-existing");
    expect(second.planId).toBe("plan_1");
    const rows = deps.db.prepare("SELECT COUNT(*) AS n FROM install_plans").get() as { n: number };
    expect(Number(rows.n)).toBe(1);
  });

  it("invalidates consent when the artifact digest moved (T21)", () => {
    joinOrCreatePlan(deps, plan as never);
    const result = recordConsent(deps, {
      planId: "plan_1",
      currentPlan: { ...plan, candidate: { ...plan.candidate, digest: "sha256:zz" } } as never,
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe("CONSENT_STALE");
    expect(getPlan(deps, "plan_1")?.state).toBe("proposed");
  });

  it("records consent and refuses to activate without it", () => {
    joinOrCreatePlan(deps, plan as never);
    const activation = activateGeneration(deps, {
      planId: "plan_1",
      currentPlan: plan as never,
      codeGeneration: "gen-1",
      uiOnlyFacets: [],
      nativeExtensionChanged: false,
      skillOrPromptChanged: false,
    });
    expect(activation.ok).toBe(false);
    expect(activation.ok === false && activation.code).toBe("CONSENT_MISSING");
  });

  it("activates a consented plan and reports the refresh scope it needs", () => {
    joinOrCreatePlan(deps, plan as never);
    recordConsent(deps, { planId: "plan_1", currentPlan: plan as never });
    advanceInstall(deps, "plan_1", "staging");
    advanceInstall(deps, "plan_1", "validating");
    advanceInstall(deps, "plan_1", "ready_to_activate");

    const activation = activateGeneration(deps, {
      planId: "plan_1",
      currentPlan: plan as never,
      codeGeneration: "gen-1",
      uiOnlyFacets: [],
      nativeExtensionChanged: false,
      skillOrPromptChanged: false,
    });
    expect(activation.ok).toBe(true);
    // A connector change restarts the tool service, not the worker (T24).
    expect(activation.ok && activation.refreshScope).toBe("tool-service");
  });

  it("keeps the previous generation usable after a failed activation (T26)", () => {
    joinOrCreatePlan(deps, plan as never);
    recordConsent(deps, { planId: "plan_1", currentPlan: plan as never });
    advanceInstall(deps, "plan_1", "staging");
    advanceInstall(deps, "plan_1", "validating");
    advanceInstall(deps, "plan_1", "ready_to_activate");
    activateGeneration(deps, {
      planId: "plan_1",
      currentPlan: plan as never,
      codeGeneration: "gen-1",
      uiOnlyFacets: [],
      nativeExtensionChanged: false,
      skillOrPromptChanged: false,
    });
    // A second generation supersedes the first.
    const next = { ...plan, planId: "plan_2", requirementKey: "cap:google.calendar.events.list.v2", planDigest: "sha256:plan-v2" };
    joinOrCreatePlan(deps, next as never);
    recordConsent(deps, { planId: "plan_2", currentPlan: next as never });
    advanceInstall(deps, "plan_2", "staging");
    advanceInstall(deps, "plan_2", "validating");
    advanceInstall(deps, "plan_2", "ready_to_activate");
    activateGeneration(deps, {
      planId: "plan_2",
      currentPlan: next as never,
      codeGeneration: "gen-2",
      uiOnlyFacets: [],
      nativeExtensionChanged: false,
      skillOrPromptChanged: false,
    });

    const rolledBack = rollbackGeneration(deps, {
      packageId: "example.calendar-pack",
      nodeId: NODE_A,
      failedAt: "healthchecking",
    });
    expect(rolledBack.ok).toBe(true);
    expect(rolledBack.ok && rolledBack.generation.codeGeneration).toBe("gen-1");
  });

  it("refuses an automatic rollback once the failed step may already have replaced the generation", () => {
    const result = rollbackGeneration(deps, {
      packageId: "example.calendar-pack",
      nodeId: NODE_A,
      failedAt: "active",
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message).toContain("operator review");
  });
});

describe("widget ownership and bindings (T41, T43, T47)", () => {
  const definition = {
    id: "example.notes.editor",
    version: "1.0.0",
    renderer: "isolated-app" as const,
    propsSchema: { type: "object", additionalProperties: false, properties: { title: { type: "string" } }, required: ["title"] },
    eventSchemas: {},
    semanticDescription: "a personal note",
    requestedCapabilities: [],
    sizing: { compact: true, expanded: true },
    textFallback: "Personal note",
    effectCategories: ["read" as const],
    datasetRefs: [],
  };

  function instance() {
    return createInstance(deps, {
      definition,
      packageDigest: "sha256:pkg",
      ownerPrincipalId: OWNER,
      props: { title: "Draft" },
    });
  }

  it("refuses a second live owner for the same instance (T47)", () => {
    const widget = instance();
    const inline = claimLiveOwner(deps, { instanceId: widget.instanceId, surface: "inline", ownerToken: "token-inline" });
    expect(inline.ok).toBe(true);

    const pinned = claimLiveOwner(deps, { instanceId: widget.instanceId, surface: "pin", ownerToken: "token-pin" });
    expect(pinned.ok).toBe(false);
    if (!pinned.ok) expect(pinned.heldBy.surface).toBe("inline");

    // The same owner re-claiming is a no-op, which is what a remount needs.
    expect(
      claimLiveOwner(deps, { instanceId: widget.instanceId, surface: "pin", ownerToken: "token-inline" }).ok,
    ).toBe(true);
  });

  it("holds the one-owner rule across a detached surface too (V20)", () => {
    /*
     * Detaching presents the same instance somewhere else; it does not create a second one. Without this the
     * lease would be the thing detaching worked around, and a widget moved into its own window could end up with
     * two live copies — which is the failure the lease exists to prevent, reached by the one route nobody checks.
     */
    const widget = instance();
    expect(
      claimLiveOwner(deps, { instanceId: widget.instanceId, surface: "detached", ownerToken: "token-detached" }).ok,
    ).toBe(true);

    // The conversation cannot claim it while the detached window holds it, and the refusal names where it went.
    const inline = claimLiveOwner(deps, { instanceId: widget.instanceId, surface: "inline", ownerToken: "token-inline" });
    expect(inline.ok).toBe(false);
    if (!inline.ok) expect(inline.heldBy.surface).toBe("detached");

    // Moving it back is the same claim with a different surface, not a second owner.
    expect(
      claimLiveOwner(deps, { instanceId: widget.instanceId, surface: "inline", ownerToken: "token-detached" }).ok,
    ).toBe(true);
    expect(liveOwnerOf(deps, widget.instanceId)?.surface).toBe("inline");
  });

  it("refuses to bind an action to a capability the registry does not know (T40)", () => {
    const widget = instance();
    const result = compileBinding(deps, {
      instanceId: widget.instanceId,
      label: "Do something imaginary",
      proposal: { kind: "invoke", capabilityRef: "imaginary.tool@1" as never, args: {} },
      inputSchema: {},
      allowedDataRefs: [],
      fixedConstraints: {},
      effectCategory: "read",
      requiresApproval: false,
      limits: {},
      knownCapabilities: new Set<string>(),
      capabilityRefToDigest: () => "sha256:cap",
    });
    expect(result.ok).toBe(false);
  });

  it("refuses an invocation whose revision has moved (T43)", () => {
    const widget = instance();
    saveActionBinding(deps, {
      actionBindingId: "act_1",
      instanceId: widget.instanceId,
      definitionId: definition.id,
      packageGeneration: "sha256:pkg",
      proposal: { kind: "view", operation: "noop", args: {} },
      label: "Noop",
      inputSchema: {},
      allowedDataRefs: [],
      fixedConstraints: {},
      effectCategory: "read",
      requiresApproval: false,
      limits: {},
      bindingDigest: "sha256:binding",
      createdAt: AT,
    });

    const check = precheckInvocation(deps, {
      instanceId: widget.instanceId,
      actionBindingId: "act_1",
      expectedRevision: 99,
      expectedBindingDigest: "sha256:binding",
      input: {},
      invocationId: "inv_1",
    });
    expect(check.ok).toBe(false);
    expect(check.ok === false && check.code).toBe("REVISION_MISMATCH");

    const correct = precheckInvocation(deps, {
      instanceId: widget.instanceId,
      actionBindingId: "act_1",
      expectedRevision: widget.revision,
      expectedBindingDigest: "sha256:binding",
      input: {},
      invocationId: "inv_2",
    });
    expect(correct.ok).toBe(true);
  });
});

describe("delegation depth (T07)", () => {
  it("stops a task from being forwarded beyond its grant", () => {
    const grant = { maxDelegationDepth: 2 } as never;
    expect(mayDelegateFurther(grant, 0)).toBe(true);
    expect(mayDelegateFurther(grant, 1)).toBe(true);
    expect(mayDelegateFurther(grant, 2)).toBe(false);
  });
});

describe("routing (T06, T09, T19)", () => {
  const AT = "2026-10-20T08:00:00.000Z" as Instant;
  const NODE_C = "node_cccccccccccccccc";
  const CODE = "project.code.change@1";
  const here: RouteCandidate = {
    nodeId: NODE_A,
    here: true,
    compatible: true,
    capabilities: [{ ref: CODE, ready: true }],
    resourceIds: ["/work"],
    allowedDataClasses: ["public", "internal"],
    reachable: true,
    atCapacity: false,
    cost: "none",
  };
  const peer: RouteCandidate = { ...here, nodeId: NODE_B, here: false, answeredAt: AT };
  const request: RouteRequest = {
    requiredCapabilityRefs: [CODE],
    requiredResourceIds: ["/work"],
    dataClass: "internal",
    sendsFiles: false,
    keepHere: false,
    at: AT,
  };
  const elsewhere: RouteCandidate = { ...here, resourceIds: [] };
  const codeFor = (outcome: RouteOutcome, nodeId: string) => outcome.rejected.find((entry) => entry.nodeId === nodeId)?.code;

  it("refuses to place a task on a node with no usable capability", () => {
    const decision = routeTask(request, [{ ...here, capabilities: [] }]);
    expect(decision).toMatchObject({ ok: false, code: "CAPABILITY_MISSING", nodeId: NODE_A });
  });

  it("refuses an offline node", () => {
    const decision = routeTask({ ...request, namedNodeId: NODE_B }, [here, { ...peer, reachable: false }]);
    expect(decision).toMatchObject({ ok: false, code: "UNREACHABLE", nodeId: NODE_B });
  });

  it("treats resource locality as a hard constraint (T09)", () => {
    // Idle, free and reachable: none of it makes up for not holding the data.
    expect(routeTask(request, [elsewhere])).toMatchObject({ ok: false, code: "DATA_ELSEWHERE" });
    expect(routeTask(request, [{ ...elsewhere, cost: "none" }, { ...peer, cost: "metered" }])).toMatchObject({
      ok: true,
      nodeId: NODE_B,
      reason: "ONLY_DATA",
    });
  });

  it("refuses to split a task across two nodes' resources", () => {
    const decision = routeTask({ ...request, requiredResourceIds: ["/a", "/b"] }, [
      { ...here, resourceIds: ["/a"] },
      { ...peer, resourceIds: ["/b"] },
    ]);
    expect(decision).toMatchObject({ ok: false, code: "DATA_SPLIT" });
    expect(decision.rejected.map((entry) => entry.code)).toEqual(["DATA_SPLIT", "DATA_SPLIT"]);
  });

  it("refuses to move a credential-bound capability to another node", () => {
    const calendar = "google.calendar.events.list@1";
    const decision = routeTask(
      { ...request, requiredCapabilityRefs: [calendar], connectionBoundCapabilityRefs: [calendar], requiredResourceIds: [] },
      [{ ...here, capabilities: [] }, { ...peer, capabilities: [{ ref: calendar, ready: true }] }],
    );
    expect(decision).toMatchObject({ ok: false, code: "CAPABILITY_MISSING" });
  });

  it("keeps a task here when this node can run it, however cheap or idle another one is", () => {
    const decision = routeTask(request, [{ ...here, cost: "metered" }, peer]);
    expect(decision).toMatchObject({ ok: true, nodeId: NODE_A, reason: "STAYS_HERE" });
    expect(codeFor(decision, NODE_B)).toBe("NOT_PREFERRED");
  });

  it("puts a named node above this one, and never puts the task anywhere else when that node cannot run it", () => {
    expect(routeTask({ ...request, namedNodeId: NODE_B }, [here, peer])).toMatchObject({ ok: true, nodeId: NODE_B, reason: "NAMED" });
    const busy = routeTask({ ...request, namedNodeId: NODE_B }, [here, { ...peer, atCapacity: true }]);
    expect(busy).toMatchObject({ ok: false, code: "AT_CAPACITY", nodeId: NODE_B });
    expect(codeFor(busy, NODE_A)).toBe("OTHER_NAMED");
    expect(routeTask({ ...request, namedNodeId: NODE_C }, [here, peer])).toMatchObject({ ok: false, code: "NODE_UNKNOWN", nodeId: NODE_C });
  });

  it("lets a preference choose only among nodes the harder rules let through", () => {
    // Named, but it has neither the capability nor the data: the name does not overrule either.
    expect(routeTask({ ...request, namedNodeId: NODE_B }, [here, { ...peer, capabilities: [] }])).toMatchObject({ ok: false, code: "CAPABILITY_MISSING" });
    expect(routeTask({ ...request, namedNodeId: NODE_B }, [here, { ...peer, resourceIds: [] }])).toMatchObject({ ok: false, code: "DATA_ELSEWHERE" });
  });

  it("chooses by cost only between nodes that could all run it", () => {
    const dear: RouteCandidate = { ...peer, cost: "metered" };
    const cheap: RouteCandidate = { ...peer, nodeId: NODE_C, cost: "none" };
    expect(routeTask(request, [elsewhere, dear, cheap])).toMatchObject({ ok: true, nodeId: NODE_C, reason: "LOWEST_COST" });
    // Cheap, but busy: what it costs does not matter.
    const decision = routeTask(request, [elsewhere, dear, { ...cheap, atCapacity: true }]);
    expect(decision).toMatchObject({ ok: true, nodeId: NODE_B, reason: "ONLY_AVAILABLE" });
    expect(codeFor(decision, NODE_C)).toBe("AT_CAPACITY");
    // A cost nobody could tell is not taken for a free one.
    expect(routeTask(request, [elsewhere, { ...peer, cost: "unknown" }, { ...cheap, cost: "metered" }])).toMatchObject({ nodeId: NODE_C });
  });

  it("gives each cause its own reason", () => {
    const why = (change: Partial<RouteCandidate>, asked: Partial<RouteRequest> = {}) => {
      const decision = routeTask({ ...request, ...asked, namedNodeId: NODE_B }, [here, { ...peer, ...change }]);
      return decision.ok ? undefined : decision.code;
    };
    expect(why({ authority: "NOT_ALLOWED" })).toBe("NOT_ALLOWED");
    expect(why({ authority: "GRANT_REVOKED" })).toBe("GRANT_REVOKED");
    expect(why({ authority: "GRANT_EXPIRED" })).toBe("GRANT_EXPIRED");
    expect(why({ compatible: false })).toBe("PROTOCOL_INCOMPATIBLE");
    expect(why({ capabilities: [{ ref: CODE, ready: false }] })).toBe("CAPABILITY_NOT_READY");
    expect(why({ allowedDataClasses: ["public"] })).toBe("DATA_CLASS");
    expect(why({}, { dataClass: "secret" })).toBe("DATA_CLASS");
    expect(why({}, { keepHere: true, sendsFiles: true })).toBe("DATA_KEPT_HERE");
    // Nothing of this node's goes with the task, so keeping the data here is not in its way.
    expect(why({}, { keepHere: true })).toBeUndefined();
    // What it said is too old to decide on, or it never said when.
    expect(why({ answeredAt: "2026-10-20T07:58:59.000Z" as Instant })).toBe("SUMMARY_STALE");
    const { answeredAt: _said, ...undated } = peer;
    expect(routeTask({ ...request, namedNodeId: NODE_B }, [here, undated])).toMatchObject({ code: "SUMMARY_STALE" });
  });

  it("asks one clarifying question when a project is ambiguous (T19)", () => {
    const ambiguous = disambiguate([
      { id: "p1", label: "customer website" },
      { id: "p2", label: "internal dashboard" },
    ]);
    expect(ambiguous.resolved).toBe(false);
    expect(ambiguous.resolved === false && ambiguous.options).toHaveLength(2);
  });

  it("resolves without asking when only one project matches", () => {
    expect(disambiguate([{ id: "p1", label: "only project" }])).toEqual({ resolved: true, id: "p1" });
  });
});

describe("choosing between usable capabilities (Phase 9)", () => {
  function descriptorOn(nodeId: typeof NODE_A): CapabilityDescriptor {
    return {
      ref: "project.file.read@1" as CapabilityDescriptor["ref"],
      executionNodeId: nodeId,
      summary: "read a file",
      resourceKinds: ["file"],
      effectCategory: "read",
      supportsCancellation: true,
      requiresConnection: false,
      readiness: { installed: true, loaded: true, authenticated: true, authorized: true, healthy: true },
      uiAffordances: [],
    };
  }

  const ask = async (
    deps: ReturnType<typeof makeDeps> & {
      sampleRecipes: never[];
      chooseExecutionNode?: (input: {
        intent: string;
        candidates: readonly { capabilityRef: string; executionNodeId: string; effectCategory: string }[];
      }) => Promise<{ capabilityRef: string; executionNodeId: string } | undefined>;
    },
    text = "đọc file này",
  ) =>
    handleUserMessage(deps, {
      conversationId: "conv_1" as never,
      principal: USER,
      text,
      at: AT,
    });

  it("does not ask when only one capability is usable", async () => {
    const base = makeDeps();
    registerCapability(base, descriptorOn(NODE_A));
    let calls = 0;
    const deps = {
      ...base,
      sampleRecipes: [],
      chooseExecutionNode: async (): Promise<{ capabilityRef: string; executionNodeId: string }> => {
        calls += 1;
        return { capabilityRef: "project.file.read@1", executionNodeId: NODE_B };
      },
    };

    const outcome = await ask(deps);
    expect(outcome.resolution).toBe("task-dispatched");
    expect(calls).toBe(0);
    expect(JSON.stringify(outcome.messages)).toContain(NODE_A);
  });

  it("asks when there is a real choice, and uses the answer", async () => {
    const base = makeDeps();
    registerCapability(base, descriptorOn(NODE_A));
    registerCapability(base, descriptorOn(NODE_B));
    const seen: string[] = [];
    const deps = {
      ...base,
      sampleRecipes: [],
      chooseExecutionNode: async (input: {
        intent: string;
        candidates: readonly { capabilityRef: string; executionNodeId: string; effectCategory: string }[];
      }): Promise<{ capabilityRef: string; executionNodeId: string }> => {
        seen.push(...input.candidates.map((candidate) => `${candidate.capabilityRef}@${candidate.executionNodeId}`));
        return { capabilityRef: "project.file.read@1", executionNodeId: NODE_B };
      },
    };

    const outcome = await ask(deps);
    expect(outcome.resolution).toBe("task-dispatched");
    expect(seen.sort()).toEqual(["project.file.read@1@node_a", "project.file.read@1@node_b"]);
    // The dispatch follows the decision, and the lease/grant path is untouched.
    expect(JSON.stringify(outcome.messages)).toContain(NODE_B);
  });

  it("ignores a decider that names something it was not offered", async () => {
    const base = makeDeps();
    registerCapability(base, descriptorOn(NODE_A));
    registerCapability(base, descriptorOn(NODE_B));
    const deps = {
      ...base,
      sampleRecipes: [],
      chooseExecutionNode: async (): Promise<{ capabilityRef: string; executionNodeId: string }> => ({
        capabilityRef: "project.file.write@1",
        executionNodeId: NODE_B,
      }),
    };

    const outcome = await ask(deps);
    expect(outcome.resolution).toBe("task-dispatched");
    // The deterministic order wins, because a decider may only choose from what it was offered.
    expect(JSON.stringify(outcome.messages)).toContain(NODE_A);
  });

  it("does not hand a message to a package service's capability, which only takes one typed call", async () => {
    const base = makeDeps();
    registerCapability(base, {
      ...descriptorOn(NODE_A),
      ref: "com.example.notes.add@1" as CapabilityDescriptor["ref"],
      providedBy: { packageId: "com.example.notes", version: "1.0.0", digest: "sha256:x", generation: "com.example.notes@1.0.0:c" },
    });
    const outcome = await ask({ ...base, sampleRecipes: [] }, "cho tui xem bảng dữ liệu");
    expect(outcome.resolution).not.toBe("task-dispatched");
    expect(JSON.stringify(outcome.messages)).not.toContain(`Đang chạy trên ${NODE_A}`);
  });

  it("keeps the deterministic order when no decider is configured", async () => {
    const base = makeDeps();
    registerCapability(base, descriptorOn(NODE_A));
    registerCapability(base, descriptorOn(NODE_B));
    const outcome = await ask({ ...base, sampleRecipes: [] });
    expect(outcome.resolution).toBe("task-dispatched");
    expect(JSON.stringify(outcome.messages)).toContain(NODE_A);
  });
});

/**
 * Guidance attached to one turn.
 *
 * It exists because a turn that will be read aloud has to be shorter than one that will be read, and only the
 * caller knows which it is. The note travels with the message rather than replacing it.
 */
describe("what a turn asks the model for", () => {
  it("carries the caller's note to the model, with the message unchanged", async () => {
    const seen: Array<{ text: string; note: string | undefined }> = [];
    const outcome = await handleUserMessage(
      {
        ...deps,
        sampleRecipes: [],
        respondWithModel: async (input: { text: string; note?: string }) => {
          seen.push({ text: input.text, note: input.note });
          return {
            text: "ok",
            segments: [{ kind: "text", text: "ok" }],
            provider: "test",
            model: "test",
            elapsedMs: 1,
          };
        },
      } as never,
      {
        conversationId: "conv_1" as never,
        principal: USER,
        text: "clone giúp tôi",
        at: AT,
        note: "trả lời ngắn",
      },
    );

    // The note is guidance, not a different question: the words the person said arrive exactly as said.
    expect(seen).toEqual([{ text: "clone giúp tôi", note: "trả lời ngắn" }]);
    expect(outcome.resolution).toBe("model");
  });
});

/**
 * A host card that fails its own contract.
 *
 * A tool the host registered built it, so the failure is the node's bug. It is left out of the reply, as before, but
 * reported to the operator by where it failed — never with a value it held — instead of vanishing.
 */
describe("a host card that fails its own contract", () => {
  const marketCard = (row: Record<string, unknown>) => ({
    type: "marketplace-results",
    owner: "host",
    cardId: "market_1",
    query: "lookup",
    directory: "directory.json",
    results: [
      {
        packageId: "com.example.lookup",
        version: "1.0.0",
        displayName: "Lookup",
        description: "Looks words up.",
        source: { kind: "local", path: "/packages/lookup" },
        digest: "sha256:lookup",
        riskTier: "service",
        facets: ["ui"],
        platforms: ["web"],
        ...row,
      },
    ],
  });

  async function turnWith(block: Record<string, unknown>, options: { reporterThrows?: boolean } = {}) {
    const reports: unknown[] = [];
    const outcome = await handleUserMessage(
      {
        ...deps,
        sampleRecipes: [],
        reportRejectedHostCard: (diagnostic: unknown) => {
          reports.push(diagnostic);
          if (options.reporterThrows === true) throw new Error("the log sink is gone");
        },
        respondWithModel: async () => ({
          text: "Đây là kết quả.",
          segments: [
            { kind: "text", text: "Đây là kết quả." },
            { kind: "host-card", block },
          ],
          provider: "test",
          model: "test",
          elapsedMs: 1,
        }),
      } as never,
      { conversationId: "conv_1" as never, principal: USER, text: "tìm gói lookup", at: AT },
    );
    const blocks = outcome.messages.flatMap((message) => (message as { blocks: { type: string }[] }).blocks);
    return { reports, types: blocks.map((entry) => entry.type) };
  }

  it("is left out of the reply and reported by where it failed, without its values", async () => {
    const { reports, types } = await turnWith(marketCard({ secretValue: "sk-live-should-not-be-logged" }));

    expect(types).not.toContain("marketplace-results");
    // The model's words still reach the person; no schema internals are drawn for them.
    expect(types).toContain("text");
    expect(reports).toEqual([
      {
        conversationId: "conv_1",
        messageId: expect.any(String) as unknown,
        blockType: "marketplace-results",
        issues: [{ path: "results.0", code: "unrecognized_keys", keys: ["secretValue"] }],
        issueCount: 1,
      },
    ]);
    expect(JSON.stringify(reports)).not.toContain("sk-live");
  });

  it("names no type it cannot trust", async () => {
    const { reports } = await turnWith({ type: "Marketplace\nResults" });
    const [report] = reports as { blockType: string }[];
    expect(report?.blockType).toBe("unknown");
  });

  it("lists at most ten unrecognised keys of an issue", async () => {
    const extra = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${String(i)}`, i]));
    const { reports } = await turnWith(marketCard(extra));
    const [report] = reports as { issues: { code: string; keys?: string[] }[]; issueCount: number }[];
    expect(report?.issueCount).toBe(1);
    expect(report?.issues[0]?.code).toBe("unrecognized_keys");
    expect(report?.issues[0]?.keys).toEqual(Array.from({ length: 10 }, (_, i) => `k${String(i)}`));
  });

  it("lists at most ten issues, and counts them all", async () => {
    const card = marketCard({ version: "" });
    const { reports } = await turnWith({ ...card, results: Array.from({ length: 12 }, () => card.results[0]) });
    const [report] = reports as { issues: { path: string }[]; issueCount: number }[];
    expect(report?.issueCount).toBe(12);
    expect(report?.issues).toHaveLength(10);
    expect(report?.issues.map((issue) => issue.path)).toEqual(Array.from({ length: 10 }, (_, i) => `results.${String(i)}.version`));
  });

  it("keeps the reply when the reporter throws", async () => {
    const { reports, types } = await turnWith(marketCard({ secretValue: "x" }), { reporterThrows: true });
    expect(reports).toHaveLength(1);
    expect(types).toContain("text");
    expect(types).not.toContain("marketplace-results");
  });

  it("reports nothing for a card that matches its contract", async () => {
    const { reports, types } = await turnWith(marketCard({}));
    expect(reports).toEqual([]);
    expect(types).toContain("marketplace-results");
  });
});
