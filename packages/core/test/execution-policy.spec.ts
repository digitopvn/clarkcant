import { beforeEach, describe, expect, it } from "vitest";

import {
  DEFAULT_EXECUTION_POLICY_CONFIG,
  type EffectCategory,
  type ExecutionMode,
  type ExecutionPolicyConfig,
  type ExecutionRule,
  parseExecutionPolicyConfig,
} from "@clarkcant/contracts";
import { migrate, openDatabase, allRows } from "@clarkcant/storage";

import {
  type ExecutionIntent,
  type ExecutionReach,
  decideExecution,
  decideScheduledEdit,
  executionIntentOf,
  guardrailCovers,
  intentCovers,
  readExecutionPolicy,
  recordEffectExecution,
} from "../src/execution-policy.ts";
import { EXECUTION_POLICY_PREFERENCE_KEY } from "../src/execution-policy-migration.ts";
import { readRegisteredPreference } from "../src/preference-registry.ts";
import { setPreference, type PreferenceDeps } from "../src/preferences.ts";

/**
 * The execution policy (V18).
 *
 * The table below is the whole policy, and it is asserted as a table on purpose: the failure this
 * guards against is a mode that behaves differently from what the settings surface promises, which is
 * a difference nobody notices one cell at a time. Ask mode is asserted against the behaviour that
 * existed before this module: every effect produces an approval card, unchanged.
 */

const DIGEST = "sha256:0123456789abcdef0123456789abcdef01234567";

describe("authority for model-proposed scheduled edits", () => {
  const allowWrite = { effectCategory: "local-write", decision: "execute" } as const;
  const policy = (rules: ExecutionRule[], mode: ExecutionMode = "autonomous") =>
    decideScheduledEdit({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode, rules }, DIGEST);

  it("never treats a model's request as an owner grant", () => {
    expect(policy([]).kind).toBe("ask");
    expect(policy([], "guarded").kind).toBe("ask");
    expect(policy([allowWrite]).kind).toBe("execute");
    expect(policy([allowWrite, { effectCategory: "read", decision: "execute" }], "ask").kind).toBe("ask");
  });

  it("combines the read and edit into a single decision with either denial taking priority", () => {
    for (const effectCategory of ["read", "local-write"] as const) {
      const other = effectCategory === "read" ? allowWrite : { effectCategory: "read", decision: "execute" } as const;
      expect(policy([other, { effectCategory, decision: "ask" }])).toMatchObject({
        kind: "ask", approvalSpec: { operationDigest: DIGEST, effectCategory: "local-write" },
      });
      expect(policy([other, { effectCategory, decision: "deny" }]).kind).toBe("deny");
    }
    expect(policy([{ effectCategory: "read", decision: "ask" }, { effectCategory: "local-write", decision: "deny" }]).kind).toBe("deny");
  });
});

const RISKY: readonly EffectCategory[] = [
  "external-write",
  "destructive",
  "financial",
  "communication",
  "media-capture",
];
const ALL_CATEGORIES: readonly EffectCategory[] = ["read", "local-write", ...RISKY];

function effect(category: EffectCategory) {
  return { kind: "effect" as const, category, operationDigest: DIGEST };
}

/** A policy, from the canonical default, with only what the case is about changed. */
function policy(overrides: Partial<ExecutionPolicyConfig> = {}): ExecutionPolicyConfig {
  return { ...DEFAULT_EXECUTION_POLICY_CONFIG, ...overrides };
}

function outcome(
  mode: ExecutionMode,
  category: EffectCategory,
  options: { intent?: ExecutionIntent; rules?: readonly ExecutionRule[]; prohibition?: "none" | "all" } = {},
): string {
  return decideExecution({
    policy: policy({
      mode,
      rules: [...(options.rules ?? [])],
      ...(options.prohibition === undefined ? {} : { prohibition: options.prohibition }),
    }),
    action: effect(category),
    intent: options.intent ?? { kind: "system" },
  }).kind;
}

describe("a local view action is not an effect", () => {
  it("never asks, in any mode", () => {
    for (const mode of ["autonomous", "guarded", "ask"] as const) {
      const decision = decideExecution({ policy: policy({ mode }), action: { kind: "view" }, intent: { kind: "system" } });
      expect(decision.kind, mode).toBe("execute");
      if (decision.kind !== "execute") throw new Error("expected an execution");
      // A filter change is not an effect, so it leaves no audit trail to wade through.
      expect(decision.audit).toBe(false);
    }
  });
});

describe("ask mode asks before every effect", () => {
  it("produces an approval card for every category, asked for or not", () => {
    for (const category of ALL_CATEGORIES) {
      expect(outcome("ask", category), category).toBe("ask");
      expect(outcome("ask", category, { intent: { kind: "interactive" } }), `${category} explicit`).toBe("ask");
    }
  });

  it("binds the approval to the digest and the category", () => {
    const decision = decideExecution({
      policy: policy({ mode: "ask" }),
      action: effect("local-write"),
      intent: { kind: "interactive" },
    });
    if (decision.kind !== "ask") throw new Error("expected an approval");
    expect(decision.approvalSpec).toMatchObject({
      effectCategory: "local-write",
      operationDigest: DIGEST,
    });
    expect(decision.approvalSpec.hardBoundary).toBeUndefined();
  });

  it("is not loosened by a rule that allows", () => {
    // Ask every time is the strictest mode. A rule may refuse; nothing may make it stop asking.
    const rules: ExecutionRule[] = [{ effectCategory: "destructive", decision: "execute" }];
    expect(outcome("ask", "destructive", { rules })).toBe("ask");
  });
});

describe("guarded mode asks where the category or a rule requires it", () => {
  it("performs the two categories that stay on this machine", () => {
    expect(outcome("guarded", "read")).toBe("execute");
    expect(outcome("guarded", "local-write")).toBe("execute");
  });

  it("asks before every category that reaches past it", () => {
    for (const category of RISKY) {
      expect(outcome("guarded", category), category).toBe("ask");
      expect(outcome("guarded", category, { intent: { kind: "interactive" } }), `${category} explicit`).toBe("ask");
    }
  });

  it("lets a rule allow a category it would otherwise ask about", () => {
    const rules: ExecutionRule[] = [{ effectCategory: "external-write", decision: "execute" }];
    expect(outcome("guarded", "external-write", { rules })).toBe("execute");
  });

  it("lets a rule ask about a category it would otherwise perform", () => {
    const rules: ExecutionRule[] = [{ effectCategory: "local-write", decision: "ask" }];
    expect(outcome("guarded", "local-write", { rules })).toBe("ask");
  });
});

describe("an effect Clark proposed on its own", () => {
  const proposed: ExecutionIntent = { kind: "proposed", origin: "person" };

  it("is asked about in guarded mode even where the category stays on this machine", () => {
    expect(outcome("guarded", "local-write", { intent: proposed })).toBe("ask");
    expect(outcome("guarded", "local-write", { intent: { kind: "proposed" } })).toBe("ask");
    // The same effect the person asked for by name is performed.
    expect(outcome("guarded", "local-write", { intent: { kind: "interactive" } })).toBe("execute");
  });

  it("is performed in guarded mode when a rule allows the category", () => {
    const rules: ExecutionRule[] = [{ effectCategory: "local-write", decision: "execute" }];
    expect(outcome("guarded", "local-write", { intent: proposed, rules })).toBe("execute");
  });

  it("is asked about in ask mode, and before a risky category in autonomous mode", () => {
    expect(outcome("ask", "local-write", { intent: proposed })).toBe("ask");
    for (const category of RISKY) expect(outcome("autonomous", category, { intent: proposed }), category).toBe("ask");
    expect(outcome("autonomous", "local-write", { intent: proposed })).toBe("execute");
  });
});

describe("autonomous mode executes the user's own instruction", () => {
  it("performs everything that stays on this machine", () => {
    for (const category of ["read", "local-write"] as const) {
      const decision = decideExecution({
        policy: policy({ mode: "autonomous" }),
        action: effect(category),
        intent: { kind: "system" },
      });
      expect(decision.kind, category).toBe("execute");
      if (decision.kind !== "execute") throw new Error("expected an execution");
      expect(decision.audit, category).toBe(true);
    }
  });

  it("performs a risky effect the user asked for", () => {
    for (const category of RISKY) {
      expect(outcome("autonomous", category, { intent: { kind: "interactive" } }), category).toBe("execute");
    }
  });

  it("asks before a risky effect the agent chose on its own", () => {
    // The difference between carrying out an instruction and taking an initiative: autonomy is not a
    // promise to send mail nobody asked for.
    for (const category of RISKY) {
      expect(outcome("autonomous", category, { intent: { kind: "system" } }), category).toBe("ask");
    }
  });

  it("honours a rule that asks, even for a category it would perform", () => {
    const rules: ExecutionRule[] = [{ effectCategory: "local-write", decision: "ask" }];
    expect(outcome("autonomous", "local-write", { rules })).toBe("ask");
  });
});

describe("an automation carries the user's intent only for what it was given", () => {
  const persistent = (allowedCategories: EffectCategory[]): ExecutionIntent => ({ kind: "persistent", allowedCategories });

  it("performs a risky effect the automation was given, in autonomous mode", () => {
    expect(outcome("autonomous", "external-write", { intent: persistent(["external-write"]) })).toBe("execute");
  });

  it("asks before a risky effect outside what it was given", () => {
    // Set up to open a pull request, not to send mail: the mail is the agent's own initiative.
    const decision = decideExecution({
      policy: policy({ mode: "autonomous" }),
      action: effect("communication"),
      intent: persistent(["external-write"]),
    });
    expect(decision.kind).toBe("ask");
    if (decision.kind !== "ask") throw new Error("expected an approval");
    expect(decision.approvalSpec.because).toContain("automation was not given it");
  });

  it("still does local work the automation was not named for", () => {
    expect(outcome("autonomous", "local-write", { intent: persistent([]) })).toBe("execute");
  });

  it("gains nothing over a person in guarded or ask mode", () => {
    for (const category of RISKY) {
      expect(outcome("guarded", category, { intent: persistent([category]) }), category).toBe("ask");
      expect(outcome("ask", category, { intent: persistent([category]) }), category).toBe("ask");
    }
  });

  it("is refused by a node-wide prohibition like anything else", () => {
    expect(outcome("autonomous", "external-write", { intent: persistent(["external-write"]), prohibition: "all" })).toBe(
      "deny",
    );
  });

  it("treats the node's own work as nobody's instruction", () => {
    for (const category of RISKY) {
      expect(outcome("autonomous", category, { intent: { kind: "system" } }), category).toBe("ask");
    }
  });

  it("carries out a delegated task's effects only where both sides allowed them", () => {
    // A peer's grant is its owner's word, not this node's owner's: what neither side named waits for this node's owner.
    for (const category of RISKY) {
      expect(outcome("autonomous", category, { intent: { kind: "delegated", allowedCategories: [] } }), category).toBe("ask");
      expect(outcome("autonomous", category, { intent: { kind: "delegated", allowedCategories: [category] } }), category).toBe(
        "execute",
      );
    }
  });

  it("asks before even local work a peer's task was not allowed, whatever a general rule says", () => {
    // The allowance is this owner's decision about that peer; "it stays on this machine" does not stand in for it.
    const none: ExecutionIntent = { kind: "delegated", allowedCategories: ["read"] };
    const rules: ExecutionRule[] = [{ effectCategory: "local-write", decision: "execute" }];
    expect(outcome("autonomous", "local-write", { intent: none })).toBe("ask");
    expect(outcome("guarded", "local-write", { intent: none, rules })).toBe("ask");
    expect(outcome("autonomous", "local-write", { intent: { kind: "delegated", allowedCategories: ["local-write"] } })).toBe(
      "execute",
    );
    // A refusal still wins over asking.
    expect(outcome("autonomous", "local-write", { intent: none, rules: [{ effectCategory: "local-write", decision: "deny" }] })).toBe(
      "deny",
    );
  });

  it("reads a task's origin, and a task with none as a person's request", () => {
    expect(executionIntentOf(undefined)).toEqual({ kind: "interactive" });
    expect(executionIntentOf({ kind: "interactive", principalId: "prin_owner" })).toEqual({ kind: "interactive" });
    expect(
      executionIntentOf({
        kind: "persistent",
        principalId: "prin_owner",
        intentId: "int_1",
        triggerSignalId: "sig_1",
        allowedCategories: ["external-write"],
      }),
    ).toEqual({ kind: "persistent", allowedCategories: ["external-write"] });
    expect(executionIntentOf({ kind: "system", reason: "maintenance" })).toEqual({ kind: "system" });
    expect(
      executionIntentOf({
        kind: "delegated",
        principalId: "prin_owner",
        peerNodeId: "node_2",
        delegationId: "dlg_1",
        allowedCategories: ["local-write"],
      }),
    ).toEqual({ kind: "delegated", allowedCategories: ["local-write"] });
  });

  it("fails closed on an intent kind this build does not know", () => {
    // SAFETY: a value outside the closed union is what an older build reading a newer origin looks like.
    const unknown = { kind: "prophecy" } as unknown as ExecutionIntent;
    expect(intentCovers(unknown, "external-write")).toBe(false);
    expect(outcome("autonomous", "external-write", { intent: unknown })).toBe("ask");
  });
});
describe("two decisions hold in every mode", () => {
  it("refuses what a rule refuses", () => {
    const rules: ExecutionRule[] = [{ effectCategory: "destructive", decision: "deny" }];
    for (const mode of ["autonomous", "guarded", "ask"] as const) {
      expect(outcome(mode, "destructive", { rules }), mode).toBe("deny");
    }
  });

  it("asks at a hard boundary even when the user asked and a rule allows", () => {
    // An OS permission prompt, an OAuth grant, a browser device permission and a vendor's consent
    // screen are not this application's decisions to make, so no mode lifts them.
    const rules: ExecutionRule[] = [{ effectCategory: "media-capture", decision: "execute" }];
    for (const mode of ["autonomous", "guarded", "ask"] as const) {
      const decision = decideExecution({
        policy: policy({ mode, rules }),
        action: effect("media-capture"),
        intent: { kind: "interactive" },
        hardBoundary: { kind: "os-permission", because: "macOS asks before a microphone is used" },
      });
      expect(decision.kind, mode).toBe("ask");
      if (decision.kind !== "ask") throw new Error("expected an approval");
      expect(decision.approvalSpec.hardBoundary).toBe("os-permission");
      expect(decision.approvalSpec.because).toContain("microphone");
    }
  });
});

describe("how far the effect's process can go", () => {
  const CATEGORIES: readonly EffectCategory[] = ["read", "local-write", "external-write", "destructive"];
  const decided = (
    reach: ExecutionReach | undefined,
    category: EffectCategory,
    overrides: Partial<ExecutionPolicyConfig> = {},
    intent: ExecutionIntent = { kind: "interactive" },
  ) =>
    decideExecution({
      policy: { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "autonomous", ...overrides },
      action: { kind: "effect", category, operationDigest: DIGEST },
      intent,
      ...(reach === undefined ? {} : { reach }),
    });

  it("changes nothing for one that is kept inside its project", () => {
    for (const mode of ["autonomous", "guarded", "ask"] as const) {
      for (const category of CATEGORIES) {
        expect(decided("project", category, { mode }), `${mode} ${category}`).toEqual(decided(undefined, category, { mode }));
      }
    }
  });

  it("asks before one that reaches further, whatever else would have let it run", () => {
    for (const category of CATEGORIES) {
      const allowed: Partial<ExecutionPolicyConfig> = { rules: [{ effectCategory: category, decision: "execute" }], unisolatedCommands: "run" };
      expect(decided("project", category, allowed).kind).toBe("execute");
      // A rule that lets a category run was written about work that stays in its project, and so was the standing answer.
      expect(decided("wider", category, allowed), category).toMatchObject({ kind: "ask", approvalSpec: { operationDigest: DIGEST } });
      expect(decided("wider", category, allowed, { kind: "persistent", allowedCategories: [category] }).kind, category).toBe("ask");
    }
  });

  it("asks where nothing can hold it, until the person has answered for this machine once", () => {
    for (const category of ["read", "local-write"] as const) {
      expect(decided("unisolated", category).kind, category).toBe("ask");
      expect(decided("unisolated", category, { unisolatedCommands: "ask" }).kind, category).toBe("ask");
      // Then it is decided as any other effect is, not simply allowed.
      for (const mode of ["autonomous", "guarded", "ask"] as const) {
        const answered = { mode, unisolatedCommands: "run" } as const;
        expect(decided("unisolated", category, answered), `${mode} ${category}`).toEqual(decided("project", category, answered));
      }
    }
  });

  it("never turns a refusal into a question", () => {
    for (const reach of ["wider", "unisolated"] as const) {
      expect(decided(reach, "read", { prohibition: "all" }).kind).toBe("deny");
      expect(decided(reach, "read", { rules: [{ effectCategory: "read", decision: "deny" }] }).kind).toBe("deny");
    }
  });

  it("keeps the standing answer only when it is one this build knows", () => {
    const stored = (value: unknown) => parseExecutionPolicyConfig({ ...DEFAULT_EXECUTION_POLICY_CONFIG, unisolatedCommands: value }).unisolatedCommands;
    expect(stored("run")).toBe("run");
    for (const value of ["ask", "always", true, undefined]) expect(stored(value)).toBeUndefined();
  });
});

describe("a node-wide prohibition is read above everything", () => {
  it("refuses every category in every mode, asked for or not", () => {
    for (const mode of ["autonomous", "guarded", "ask"] as const) {
      for (const category of ALL_CATEGORIES) {
        expect(outcome(mode, category, { prohibition: "all" }), `${mode}/${category}`).toBe("deny");
        expect(
          outcome(mode, category, { prohibition: "all", intent: { kind: "interactive" } }),
          `${mode}/${category} explicit`,
        ).toBe("deny");
      }
    }
  });

  it("refuses rather than asking at a hard boundary", () => {
    // The ordering is the whole point of the field: a consent screen an application can put in front of the user
    // is not the user taking back a refusal, so the refusal is read first and the effect stays unreachable.
    for (const mode of ["autonomous", "guarded", "ask"] as const) {
      const decision = decideExecution({
        policy: policy({ mode, prohibition: "all" }),
        action: effect("media-capture"),
        intent: { kind: "interactive" },
        hardBoundary: { kind: "oauth", because: "the account holder has to grant this" },
      });
      expect(decision.kind, mode).toBe("deny");
    }
  });

  it("is not loosened by a rule that allows the category", () => {
    const rules: ExecutionRule[] = [{ effectCategory: "financial", decision: "execute" }];
    expect(outcome("autonomous", "financial", { rules, prohibition: "all" })).toBe("deny");
  });

  it("refuses a category a later build adds, because it names no categories at all", () => {
    /*
     * The reason the field exists instead of seven deny rules. The rule table is keyed by a closed list of effect
     * categories, so a refusal written as rules is a snapshot of the categories that exist today; this is a shape,
     * and it refuses one this build has never heard of without knowing its name.
     */
    const decision = decideDecisionForUnknownCategory();
    expect(decision).toBe("deny");
  });
});

describe("the judgment layer is a second gate, not a second policy", () => {
  it("is consulted only where the switches say so", () => {
    const base = policy();
    expect(guardrailCovers(base, { surface: "command", effectCategory: "local-write" })).toBe(true);
    expect(guardrailCovers(base, { surface: "command", effectCategory: "read" })).toBe(false);
    expect(guardrailCovers(base, { surface: "capability", effectCategory: "financial" })).toBe(true);
  });

  it("is not consulted at all when it is switched off", () => {
    const off = policy({ guardrails: { ...DEFAULT_EXECUTION_POLICY_CONFIG.guardrails, enabled: false } });
    expect(guardrailCovers(off, { surface: "command", effectCategory: "local-write" })).toBe(false);
  });

  it("is a different question from the mode: Guarded asks a person and still judges what it allows", () => {
    const guarded = policy({ mode: "guarded" });
    // `local-write` is allowed without asking in Guarded, and the layer still looks at it.
    expect(outcome("guarded", "local-write")).toBe("execute");
    expect(guardrailCovers(guarded, { surface: "command", effectCategory: "local-write" })).toBe(true);
    // A risky category is not allowed by the policy at all, so the layer is never asked about it: the card is the
    // stricter gate and one question is enough.
    expect(outcome("guarded", "external-write")).toBe("ask");
  });
});

/** A category no build declares, under a prohibition: refused without ever being named. */
function decideDecisionForUnknownCategory(): string {
  return decideExecution({
    policy: policy({ prohibition: "all" }),
    // SAFETY: the point of the case is a value outside the closed union, which is what a build that adds a category
    // and an older resolver look like to each other; the resolver must answer it rather than crash on it.
    action: { kind: "effect", category: "teleportation" as EffectCategory, operationDigest: DIGEST },
    intent: { kind: "interactive" },
  }).kind;
}

describe("the audit is the record autonomy would otherwise not leave", () => {
  let db: ReturnType<typeof openDatabase>;
  beforeEach(() => {
    db = openDatabase({ path: ":memory:" });
    migrate(db);
  });

  it("appends one event naming the mode, the category and the digest", () => {
    const decision = decideExecution({
      policy: policy({ mode: "autonomous" }),
      action: effect("local-write"),
      intent: { kind: "interactive" },
    });
    if (decision.kind !== "execute") throw new Error("expected an execution");

    let counter = 0;
    recordEffectExecution(
      { db, nodeId: "node_1", newId: (prefix) => `${prefix}_${++counter}`, now: () => "2026-09-16T06:00:00.000Z" as never },
      {
        principalId: "prin_owner",
        mode: "autonomous",
        decision,
        category: "local-write",
        operationDigest: DIGEST,
        conversationId: "conv_1",
        description: "git status",
      },
    );

    const rows = allRows<{ kind: string; stream: string; document: string; conversation_id: string }>(
      db,
      "SELECT kind, stream, document, conversation_id FROM events",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe("effect.executed");
    expect(rows[0]?.stream).toBe("activity");
    expect(rows[0]?.conversation_id).toBe("conv_1");
    expect(JSON.parse(rows[0]?.document ?? "{}")).toMatchObject({
      principalId: "prin_owner",
      mode: "autonomous",
      category: "local-write",
      operationDigest: DIGEST,
      approvedBy: "policy",
      description: "git status",
    });
  });

  it("records the person as the one who let it run when their own press was the decision", () => {
    const decision = { kind: "execute" as const, reason: "the person pressed on the host's card", audit: true };

    let counter = 0;
    recordEffectExecution(
      { db, nodeId: "node_1", newId: (prefix) => `${prefix}_${++counter}`, now: () => "2026-09-16T06:00:00.000Z" as never },
      {
        principalId: "prin_owner",
        mode: "ask",
        decision,
        category: "external-write",
        operationDigest: DIGEST,
        description: "file a report",
        approvedBy: "person",
      },
    );

    const [row] = allRows<{ document: string }>(db, "SELECT document FROM events");
    expect(JSON.parse(row?.document ?? "{}")).toMatchObject({ approvedBy: "person", because: "the person pressed on the host's card" });
  });
});

/**
 * What the reader does with the row it finds.
 *
 * The whole point of the canonical row is that it is the user's own decision, so the two ways a read could lose it
 * are both here: a document with one unreadable leaf (which must cost that leaf and nothing else) and a row whose
 * JSON cannot be read at all (which must not throw out of a read that happens per command, per widget action and
 * per install).
 */
describe("the canonical row is read field by field", () => {
  const PRINCIPAL = "prin_reader";
  const AT = "2026-09-21T12:00:00.000Z" as never;
  let db: ReturnType<typeof openDatabase>;
  let deps: PreferenceDeps;

  beforeEach(() => {
    db = openDatabase({ path: ":memory:" });
    migrate(db);
    deps = { db, now: () => AT };
  });

  function store(value: unknown): void {
    setPreference(deps, {
      principalId: PRINCIPAL,
      key: EXECUTION_POLICY_PREFERENCE_KEY,
      scope: "global",
      value,
      source: "user",
    });
  }

  it("keeps the mode and the refusal when the only bad leaf is inside the guardrails", () => {
    const row = {
      mode: "ask",
      prohibition: "all",
      rules: [],
      guardrails: {
        enabled: true,
        instructions: 12345,
        classes: ["commands"],
        whenUnavailable: "deny",
      },
    };
    store(row);

    const policy = readExecutionPolicy(deps, PRINCIPAL);

    // The two axes a bad leaf used to reset, and the widened document that used to be written back.
    expect(policy.mode).toBe("ask");
    expect(policy.prohibition).toBe("all");
    // The bad leaf cost itself: the rest of the guardrails are still the user's.
    expect(policy.guardrails.instructions).toBe("");
    expect(policy.guardrails.classes).toEqual(["commands"]);
    expect(policy.guardrails.whenUnavailable).toBe("deny");
    // The stored row is left exactly as it was, revision included: no migration wrote over it.
    expect(readRegisteredPreference(deps, { principalId: PRINCIPAL, key: EXECUTION_POLICY_PREFERENCE_KEY })).toMatchObject({
      value: row,
      revision: 1,
    });
    expect(allRows(db, "SELECT audit_id FROM audit_log")).toEqual([]);
  });

  it("answers from the legacy families instead of throwing when the row is not readable at all", () => {
    // A row written outside the module — a partial write, or a file whose pages were damaged — is a row whose JSON
    // is not JSON. The reader runs on every effect, so this is a fallback and not an exception.
    db.prepare(
      `INSERT INTO preferences (principal_id, key, value, scope, source, revision, previous_value, created_at)
       VALUES (?, ?, ?, 'global', 'user', 1, NULL, ?)`,
    ).run(PRINCIPAL, EXECUTION_POLICY_PREFERENCE_KEY, "{not json", AT);
    setPreference(deps, {
      principalId: PRINCIPAL,
      key: "autonomy",
      scope: "node",
      value: { executionPolicy: "deny" },
      source: "user",
    });

    const policy = readExecutionPolicy(deps, PRINCIPAL);

    // The join of what the node actually stored, not the canonical default — and no exception on the way.
    expect(policy.prohibition).toBe("all");
    expect(policy.mode).toBe("guarded");
    // And the row now parses, so the next read answers from it rather than falling back again.
    expect(
      readRegisteredPreference(deps, { principalId: PRINCIPAL, key: EXECUTION_POLICY_PREFERENCE_KEY })?.value,
    ).toMatchObject({ prohibition: "all" });
  });
});
