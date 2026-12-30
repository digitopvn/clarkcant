/**
 * Which failures of a worker run still count when it settles.
 *
 * A coding run normally fails on the way to succeeding: the tests fail, the code is fixed, the tests pass. Only a
 * failure nothing put right may decide what the run is reported as. "Put right" means the same operation succeeded
 * afterwards. A refusal is never put right, and neither is a failure of another operation. A read-only look that found
 * nothing (`ProbeMiss`) is never recorded here: the run loop keeps it apart, as not verified unless something was
 * verified after it.
 */
import type { Evidence } from "@clarkcant/contracts";

import {
  LIST_PROJECT_FILES_TOOL,
  READ_PROJECT_FILE_TOOL,
  RUN_COMMAND_TOOL,
  USE_BROWSER_TOOL,
  WRITE_PROJECT_FILE_TOOL,
} from "./tools.ts";

/**
 * What a call was trying to do, as one comparable key.
 *
 * A command is its command line and folder, whatever reason was given for it; which secret it was given is compared
 * apart, in `supersede`. A file call is its path. A browser action is never repeated by identity: its outcome may be unknown, and a later click proves nothing about it.
 */
export function operationOf(
  tool: string,
  params: Record<string, unknown>,
  stable: (value: unknown) => string,
): string | undefined {
  const text = (name: string): string => (typeof params[name] === "string" ? (params[name] as string).trim() : "");
  if (tool === USE_BROWSER_TOOL) return undefined;
  if (tool === RUN_COMMAND_TOOL) return stable([tool, text("command"), text("cwd")]);
  if (tool === READ_PROJECT_FILE_TOOL || tool === LIST_PROJECT_FILES_TOOL || tool === WRITE_PROJECT_FILE_TOOL) {
    return stable(["path", text("path")]);
  }
  return stable([tool, params]);
}

interface Failure {
  tool: string;
  evidence: Evidence;
  operation: string | undefined;
  secret: string;
  permanent: boolean;
  unstarted: boolean;
}

export function createRunFailures() {
  let kept: Failure[] = [];
  return {
    record(
      tool: string,
      evidence: Evidence,
      how: { operation?: string | undefined; secret?: string; permanent?: boolean; unstarted?: boolean } = {},
    ): void {
      kept.push({ tool, evidence, operation: how.operation, secret: how.secret ?? "", permanent: how.permanent === true, unstarted: how.unstarted === true });
    },
    /** A call succeeded: drop what it put right, and say how many that was. */
    supersede(tool: string, operation: string | undefined, secret = ""): number {
      const before = kept.length;
      kept = kept.filter((failure) => {
        if (failure.permanent) return true;
        // Turned down before it ran (arguments the tool could not take): the model's next good call replaces it.
        if (failure.unstarted) return failure.tool !== tool;
        if (operation === undefined || failure.operation !== operation) return true;
        // Adding the credential that was missing puts the same command right. Another credential is another target.
        if (failure.secret !== "" && failure.secret !== secret) return true;
        // Reading a file back says nothing about a write to it that failed.
        return failure.tool === WRITE_PROJECT_FILE_TOOL && tool !== WRITE_PROJECT_FILE_TOOL;
      });
      return before - kept.length;
    },
    all: (): Evidence[] => kept.map((failure) => failure.evidence),
  };
}
