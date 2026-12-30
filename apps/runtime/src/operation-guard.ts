import type { EffectCategory, ExecutionPolicyConfig } from "@clarkcant/contracts";
import { guardrailCovers } from "@clarkcant/core";

import { guardOperation, type OperationGuardInput, type OperationGuardOutcome } from "./jev-decider.ts";
import type { ProjectFinderDeps } from "./project-finder.ts";

/**
 * The person's guardrails for an effect that is not a command line: a package capability, a widget's action, a task
 * about to start, a consequential click in a browser.
 *
 * It can only refuse. These effects have nothing to narrow and nobody to put a follow-up question to, so an answer that
 * is not a plain yes stops the effect, and a guardrail that could not be reached is what the person's setting says.
 */
export type OperationGuard = (input: OperationGuardInput) => Promise<OperationGuardOutcome>;

/** The node's one decision layer, read at the call so a provider set up a moment ago is the one asked. */
export function nodeOperationGuard(projects: () => { decider?: ProjectFinderDeps["decider"] } | undefined): OperationGuard {
  return (input) => {
    const decider = projects()?.decider;
    return decider === undefined
      ? Promise.resolve({ status: "unavailable" as const, reason: "no guardrail is set up" })
      : guardOperation(decider, input);
  };
}

/**
 * Why this effect may not happen, or nothing when it may. Only host-written facts are sent: never the arguments, which
 * are both a prompt-injection surface and a place a secret can hide.
 */
export async function guardrailRefusal(
  guard: OperationGuard | undefined,
  policy: ExecutionPolicyConfig,
  effect: { effectCategory: EffectCategory; intent: string; operation: string; state?: Readonly<Record<string, string>> },
): Promise<string | undefined> {
  if (!guardrailCovers(policy, { surface: "capability", effectCategory: effect.effectCategory })) return undefined;
  const outcome: OperationGuardOutcome =
    guard === undefined
      ? { status: "unavailable", reason: "no guardrail is set up" }
      : await guard({
          intent: effect.intent,
          operation: effect.operation,
          state: { effect: effect.effectCategory, commandClass: "capability", ...effect.state },
          instructions: policy.guardrails.instructions,
        });
  if (outcome.status === "allow") return undefined;
  if (outcome.status === "unavailable") {
    return policy.guardrails.whenUnavailable === "allow"
      ? undefined
      : `the guardrail could not be used (${outcome.reason}) and the setting is to stop without it`;
  }
  return outcome.status === "clarify"
    ? `the guardrail found it unclear what this acts on: ${outcome.question}`
    : `the guardrail refused it (${outcome.reason})`;
}
