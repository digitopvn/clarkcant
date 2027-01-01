import { describe, expect, it } from "vitest";

import {
  DEFAULT_EXECUTION_POLICY_CONFIG,
  TURN_ORIGINS,
  type EffectCategory,
  type ExecutionMode,
  type ExecutionPolicyConfig,
  type IntentOrigin,
  type TurnOrigin,
  parseExecutionPolicyConfig,
} from "@clarkcant/contracts";

import { decideExecution, executionIntentOf, turnOriginOfIntent } from "../src/execution-policy.ts";

/**
 * Who started a turn, as the policy sees it.
 *
 * The owner's decision is "treat it like the person, only record the origin": with the default policy a turn an AI
 * client started over MCP, a relay, or a script over the CLI or API decides exactly as the person's own message does.
 * The stricter choice is opt-in, and asks only before a risky effect such a turn causes.
 */

const DIGEST = "sha256:0123456789abcdef0123456789abcdef01234567";
const CATEGORIES: readonly EffectCategory[] = [
  "read",
  "local-write",
  "external-write",
  "destructive",
  "financial",
  "communication",
  "media-capture",
];
const RISKY: readonly EffectCategory[] = ["external-write", "destructive", "financial", "communication", "media-capture"];
const MODES: readonly ExecutionMode[] = ["autonomous", "guarded", "ask"];
const MACHINE: readonly TurnOrigin[] = ["mcp", "relay", "cli-api"];

function policy(overrides: Partial<ExecutionPolicyConfig> = {}): ExecutionPolicyConfig {
  return { ...DEFAULT_EXECUTION_POLICY_CONFIG, ...overrides };
}

function decide(config: ExecutionPolicyConfig, category: EffectCategory, origin: TurnOrigin | undefined) {
  return decideExecution({
    policy: config,
    action: { kind: "effect", category, operationDigest: DIGEST },
    intent: origin === undefined ? { kind: "interactive" } : { kind: "interactive", origin },
  });
}

describe("with the default policy, every origin but a widget decides as the person does", () => {
  it("answers the same for every mode, category and origin", () => {
    for (const mode of MODES) {
      for (const category of CATEGORIES) {
        const person = decide(policy({ mode }), category, "person");
        for (const origin of TURN_ORIGINS.filter((candidate) => candidate !== "widget")) {
          expect(decide(policy({ mode }), category, origin), `${mode} ${category} ${origin}`).toEqual(person);
        }
        // An interactive turn with no recorded origin is the person's too.
        expect(decide(policy({ mode }), category, undefined), `${mode} ${category} unrecorded`).toEqual(person);
      }
    }
  });

  it("is the default an absent or explicit `as-person` setting means", () => {
    expect(DEFAULT_EXECUTION_POLICY_CONFIG.machineTurns).toBeUndefined();
    const explicit = policy({ machineTurns: "as-person", mode: "autonomous" });
    for (const category of CATEGORIES) {
      expect(decide(explicit, category, "mcp")).toEqual(decide(policy({ mode: "autonomous" }), category, "person"));
    }
  });
});

describe("what a widget's frame asks for", () => {
  const HELD = ["destructive", "financial", "communication", "media-capture"] as const;
  const frame = (config: ExecutionPolicyConfig, category: EffectCategory, pressed: boolean) =>
    decideExecution({
      policy: config,
      action: { kind: "effect", category, operationDigest: DIGEST },
      intent: { kind: "frame", pressed },
    });

  it("reads as before and asks for anything else without a press, in every mode", () => {
    for (const mode of MODES) {
      expect(frame(policy({ mode }), "read", false)).toEqual(decide(policy({ mode }), "read", "person"));
      for (const category of CATEGORIES.filter((candidate) => candidate !== "read")) {
        expect(frame(policy({ mode }), category, false).kind, `${mode} ${category}`).toBe("ask");
      }
    }
  });

  it("runs a write after a press as the person's own, and still asks for what a press cannot stand for", () => {
    for (const mode of MODES) {
      for (const category of ["read", "local-write", "external-write"] as const) {
        expect(frame(policy({ mode }), category, true), `${mode} ${category}`).toEqual(decide(policy({ mode }), category, "person"));
      }
      for (const category of HELD) expect(frame(policy({ mode }), category, true).kind, `${mode} ${category}`).toBe("ask");
    }
  });

  it("is not let past by an execute rule, and keeps the person's deny, ask and prohibition", () => {
    for (const category of HELD) {
      const allowed = policy({ mode: "guarded", rules: [{ effectCategory: category, decision: "execute" }] });
      expect(frame(allowed, category, true).kind).toBe("ask");
      const denied = policy({ rules: [{ effectCategory: category, decision: "deny" }] });
      expect(frame(denied, category, false).kind).toBe("deny");
    }
    expect(frame(policy({ rules: [{ effectCategory: "local-write", decision: "ask" }] }), "local-write", true).kind).toBe("ask");
    expect(frame(policy({ prohibition: "all" }), "read", true).kind).toBe("deny");
  });

  it("holds a turn a press inside a widget started to the same, whether asked for or proposed", () => {
    for (const mode of MODES) {
      for (const category of HELD) expect(decide(policy({ mode }), category, "widget").kind, `${mode} ${category}`).toBe("ask");
      for (const category of ["read", "local-write", "external-write"] as const) {
        expect(decide(policy({ mode }), category, "widget")).toEqual(decide(policy({ mode }), category, "person"));
      }
    }
    const proposed = decideExecution({
      policy: policy({ mode: "guarded", rules: [{ effectCategory: "destructive", decision: "execute" }] }),
      action: { kind: "effect", category: "destructive", operationDigest: DIGEST },
      intent: { kind: "proposed", origin: "widget" },
    });
    expect(proposed.kind).toBe("ask");
  });
});

describe("with the opt-in, a machine-surface turn asks before a risky effect", () => {
  it("asks for every risky category from MCP, a relay and the CLI or API, in a mode that would have run it", () => {
    for (const origin of MACHINE) {
      for (const category of RISKY) {
        const decision = decide(policy({ mode: "autonomous", machineTurns: "ask" }), category, origin);
        expect(decision.kind, `${origin} ${category}`).toBe("ask");
      }
    }
  });

  it("names who asked in the reason", () => {
    const decision = decide(policy({ mode: "autonomous", machineTurns: "ask" }), "external-write", "mcp");
    expect(decision.kind).toBe("ask");
    expect(JSON.stringify(decision)).toMatch(/MCP/);
  });

  it("leaves a read and a local write alone, as the person's own turn would", () => {
    for (const origin of MACHINE) {
      for (const category of ["read", "local-write"] as const) {
        expect(decide(policy({ mode: "autonomous", machineTurns: "ask" }), category, origin).kind).toBe("execute");
      }
    }
  });

  it("does not change the person's own turns, automations or peers", () => {
    const strict = policy({ mode: "autonomous", machineTurns: "ask" });
    for (const category of RISKY) {
      expect(decide(strict, category, "person").kind).toBe("execute");
      expect(decide(strict, category, undefined).kind).toBe("execute");
      expect(decide(strict, category, "automation")).toEqual(decide(policy({ mode: "autonomous" }), category, "automation"));
      expect(decide(strict, category, "peer")).toEqual(decide(policy({ mode: "autonomous" }), category, "peer"));
    }
  });

  it("never loosens a deny or a prohibition", () => {
    const denied = policy({
      mode: "autonomous",
      machineTurns: "ask",
      rules: [{ effectCategory: "destructive", decision: "deny" }],
    });
    expect(decide(denied, "destructive", "mcp").kind).toBe("deny");
    const prohibited = policy({ mode: "autonomous", machineTurns: "ask", prohibition: "all" });
    expect(decide(prohibited, "external-write", "cli-api").kind).toBe("deny");
  });
});

describe("the setting is part of the one policy", () => {
  it("is kept only when it asks for more", () => {
    expect(parseExecutionPolicyConfig({ ...DEFAULT_EXECUTION_POLICY_CONFIG, machineTurns: "ask" }).machineTurns).toBe("ask");
    expect(parseExecutionPolicyConfig({ ...DEFAULT_EXECUTION_POLICY_CONFIG, machineTurns: "as-person" }).machineTurns).toBeUndefined();
    expect(parseExecutionPolicyConfig({ ...DEFAULT_EXECUTION_POLICY_CONFIG, machineTurns: "never" }).machineTurns).toBeUndefined();
  });
});

describe("a task carries its turn's origin to the policy", () => {
  it("reads the origin out of an interactive task, and names automations and peers", () => {
    const interactive = { kind: "interactive", principalId: "p", turnOrigin: "mcp" } as IntentOrigin;
    expect(executionIntentOf(interactive)).toEqual({ kind: "interactive", origin: "mcp" });
    expect(turnOriginOfIntent(interactive)).toBe("mcp");
    expect(executionIntentOf({ kind: "interactive", principalId: "p" } as IntentOrigin)).toEqual({ kind: "interactive" });
    expect(turnOriginOfIntent({ kind: "persistent", allowedCategories: [] } as unknown as IntentOrigin)).toBe("automation");
    expect(turnOriginOfIntent({ kind: "delegated", allowedCategories: [] } as unknown as IntentOrigin)).toBe("peer");
    expect(turnOriginOfIntent(undefined)).toBeUndefined();
  });
});
