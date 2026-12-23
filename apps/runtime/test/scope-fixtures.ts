import { confinement } from "@clarkcant/execution-supervisor";
import { afterAll } from "vitest";

import {
  createExecutionScopes,
  removeTempFolders,
  type CommandReach,
  type CommandTerms,
  type ExecutionScopes,
  type ExecutionScopesInput,
} from "../src/execution-scope.ts";

// A node removes these when it exits. The process a spec runs in is ended by a signal, which leaves no moment for it.
afterAll(removeTempFolders);

/**
 * How far commands may go, on a machine whose isolation a test decides.
 *
 * What a test of policy, cards or receipts asserts must not depend on whether the machine running it can isolate a
 * process, so it says which it means. These start nothing: a test that starts a real confined process asks the machine.
 */
export function isolatingScopes(input: Pick<ExecutionScopesInput, "resources"> & Partial<ExecutionScopesInput>): ExecutionScopes {
  return createExecutionScopes({ isolation: () => ({ available: true, mechanism: "namespaces" }), ...input });
}

/** The same on a machine with no way to isolate anything. */
export function unisolatingScopes(input: Pick<ExecutionScopesInput, "resources"> & Partial<ExecutionScopesInput>): ExecutionScopes {
  return createExecutionScopes({ isolation: () => ({ available: false, gap: "platform" }), ...input });
}

/**
 * What a test needs whose commands really start and must do so on every machine, isolated or not: the owner's choice to
 * let commands run where nothing can hold them. On a machine that can isolate, this changes nothing.
 */
export const RUNS_ANYWHERE = { unisolatedCommands: "run" } as const;

/** A command allowed to run without isolation, for a test about the process and not about how far it may go. */
export const UNCONFINED: CommandReach = { kind: "wider", terms: { wholeMachine: true }, scope: () => "unconfined" };

/** What an approval card raised on this machine says besides its command: that nothing would hold it, where that is so. */
export function termsHere(): CommandTerms | undefined {
  return confinement().available ? undefined : { unisolated: true };
}
