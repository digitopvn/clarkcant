import { createHash } from "node:crypto";

import {
  FEEDBACK_REPOSITORY, conversationIdSchema, isTerminal, nodeIdSchema, principalIdSchema, taskIdSchema,
  type Instant, type ImprovementsResponse, type Principal, type TaskState,
} from "@clarkcant/contracts";
import { advanceResolving, applyTaskEvent, createTask, getCapability, readShellLine } from "@clarkcant/core";
import { CONTROLLED_CODE_TASK, managedBranchFor } from "@clarkcant/project-work";
import { remoteMatchesRepository } from "@clarkcant/signal-sources";
import { allRows, getTask, listProjects } from "@clarkcant/storage";

import { readOriginRemote } from "./automation-service.ts";
import { readImprovements } from "./improvements.ts";
import { changesSomethingOutside } from "./preflight.ts";
import { verifiedLocalCheckout } from "./scheduled-project-scope.ts";
import type { NodeServices } from "./services.ts";

/**
 * An improvement the person picked, turned into ordinary repository work on ClarkCant itself.
 *
 * It is a task like any other: a repository resource, so the node works in its own worktree and branch and never in the
 * checkout or in the running node; the person's execution policy for what it writes and runs; the command broker and
 * effect ledger for the push and the pull request. What is added is narrower than an ordinary task: the only things it
 * may change outside this node are pushing its own branch and opening a draft pull request, so it cannot merge or
 * release. That guard reads the command line; the repository's branch protection is what holds against a program that
 * reaches GitHub some other way.
 */

type Hypothesis = ImprovementsResponse["hypotheses"][number];

export interface CoreImprovementTarget {
  hypothesisId: string;
  repository: string;
}

const HOW_TO = "Write the pull request with `gh pr create --draft --title '...' --body '...'` (single quotes, no backticks).";

/** Why this command may not run for a core-improvement task, or nothing. */
export function coreImprovementCommandRefusal(
  command: string,
  secretRef: string | undefined,
  input: { branch: string; hypothesisId: string; platform?: NodeJS.Platform },
): string | undefined {
  // A secret is only for the two outward steps: never handed to a script or a tool that could use it for anything else.
  if (secretRef === undefined && !changesSomethingOutside(command, input.platform)) return undefined;
  const line = readShellLine(command, input.platform);
  const words = !line.opaque && line.segments.length === 1 ? line.segments[0]?.words : undefined;
  const only = `This task may only run \`git push origin ${input.branch}\` and open a draft pull request. It never merges, releases, tags or changes anything else outside this machine; the person does that after review. ${HOW_TO}`;
  if (words === undefined) return `not run: the line could not be read as one command. ${only}`;
  if (words[0] === "git" && words[1] === "push") {
    const rest = words.slice(2).filter((word) => word !== "-u" && word !== "--set-upstream");
    return rest.length === 2 && rest[0] === "origin" && rest[1] === input.branch ? undefined : `not run. ${only}`;
  }
  if (words[0] === "gh" && words[1] === "pr" && words[2] === "create") {
    const draft = words.includes("--draft") || words.includes("-d");
    const elsewhere = words.some((word) => /^(-R|-H|--repo|--head|--web|-w)(=|$)|^-R./u.test(word));
    if (!draft || elsewhere) return `not run: the pull request must be a draft, from this branch to its own repository. ${only}`;
    const at = words.findIndex((word) => word === "--body" || word === "-b");
    const body = at === -1 ? words.find((word) => word.startsWith("--body="))?.slice("--body=".length) : words[at + 1];
    return body?.includes(input.hypothesisId) === true
      ? undefined
      : `not run: the pull request body must carry the evidence for ${input.hypothesisId}. ${only}`;
  }
  return `not run. ${only}`;
}

/** The instructions the agent gets. Counts and record ids only: the observer never reads recorded words. */
function brief(hypothesis: Hypothesis, branch: string): string {
  const { count, total, windowDays, from, to, refs } = hypothesis.evidence;
  return [
    `Improve ClarkCant itself (${FEEDBACK_REPOSITORY}) for one recurring weakness. The person chose this one.`,
    "",
    "Evidence (copy this block into the pull request body):",
    `- hypothesis: ${hypothesis.hypothesisId} (confidence ${hypothesis.confidence})`,
    `- finding: ${hypothesis.finding}`,
    `- suggested change: ${hypothesis.proposedChange}`,
    `- ${String(count)} of ${String(total)} records over ${String(windowDays)} days, ${from} to ${to}`,
    `- record ids: ${refs.join(", ")}`,
    "",
    "The suggestion is a lead, not a design: read the repository's instructions and find what ClarkCant can do better.",
    "If no code change in this repository would help, change nothing, say why and stop.",
    "1. Make the change with tests. 2. Run the relevant tests and checks. 3. Commit with a conventional commit message.",
    `4. Push with \`git push origin ${branch}\`. 5. ${HOW_TO} The body has the evidence block above, and what you ran and what it reported.`,
    "Do not merge, release, tag or push any other branch. A person reviews and merges. If a command is refused, say what is left to do and do not claim a pull request exists.",
  ].join("\n").slice(0, 4000);
}

/** The one indexed checkout in an approved folder whose `origin` is ClarkCant's repository. */
function clarkCheckouts(services: Pick<NodeServices, "conductor" | "projects">, readRemote: (path: string) => string | undefined): string[] {
  return listProjects(services.conductor.db, services.conductor.nodeId, -1).flatMap((listed) => {
    const project = verifiedLocalCheckout(services.projects, listed.projectId);
    const remote = project === undefined ? undefined : readRemote(project.path);
    return project !== undefined && remote !== undefined && remoteMatchesRepository(remote, FEEDBACK_REPOSITORY, "github.com")
      ? [project.path]
      : [];
  });
}

export type CoreImprovementRefusal = "unknown-hypothesis" | "no-checkout" | "several-checkouts" | "already-working" | "unavailable";

export type CoreImprovementStart =
  | { ok: true; taskId: string; branch: string; finding: string; path: string }
  | { ok: false; code: CoreImprovementRefusal; taskId?: string; paths?: string[] };

/**
 * `ref` is a hypothesis id, or its number in the list as `GET /improvements` answers it now. The evidence is read from
 * the node's records here and never taken from the request.
 */
export function startCoreImprovement(
  services: Pick<NodeServices, "runtime" | "conductor" | "projects" | "taskDispatch">,
  input: { principal: Principal; conversationId: string; ref: string; at: Instant; locale: "vi" | "en"; readRemote?: (path: string) => string | undefined },
): CoreImprovementStart {
  const { conductor, taskDispatch } = services;
  const { db, nodeId } = conductor;
  const listed = readImprovements(services, { at: input.at, locale: input.locale }).hypotheses;
  const hypothesis = /^\d{1,2}$/u.test(input.ref)
    ? listed[Number(input.ref) - 1]
    : listed.find(({ hypothesisId }) => hypothesisId === input.ref);
  if (hypothesis === undefined) return { ok: false, code: "unknown-hypothesis" };

  // One open piece of work per finding.
  const open = allRows<{ task_id: string; state: TaskState }>(
    db, "SELECT task_id, state FROM tasks WHERE json_extract(origin, '$.coreImprovement.hypothesisId') = ?", hypothesis.hypothesisId,
  ).find(({ state }) => !isTerminal(state));
  if (open !== undefined) return { ok: false, code: "already-working", taskId: open.task_id };

  const paths = clarkCheckouts(services, input.readRemote ?? readOriginRemote);
  const path = paths[0];
  if (path === undefined) return { ok: false, code: "no-checkout" };
  if (paths.length > 1) return { ok: false, code: "several-checkouts", paths };
  if (taskDispatch === undefined || getCapability(conductor, CONTROLLED_CODE_TASK.ref, nodeId) === undefined) {
    return { ok: false, code: "unavailable" };
  }

  const taskId = taskIdSchema.parse(
    `task_improve_${createHash("sha256").update(JSON.stringify([nodeId, input.conversationId, hypothesis.hypothesisId, input.at])).digest("hex").slice(0, 24)}`,
  );
  const branch = managedBranchFor(taskId);
  createTask(conductor, {
    taskId,
    conversationId: conversationIdSchema.parse(input.conversationId),
    goal: brief(hypothesis, branch),
    principal: { principalId: principalIdSchema.parse(input.principal.principalId), nodeId: nodeIdSchema.parse(nodeId), kind: "user" },
    resources: [{ kind: "repository", path }],
    origin: {
      kind: "interactive",
      principalId: input.principal.principalId,
      turnOrigin: "person",
      coreImprovement: { hypothesisId: hypothesis.hypothesisId, repository: FEEDBACK_REPOSITORY },
    },
  });
  // A refusal past here is the dispatcher's, and its report is written in the conversation.
  const started =
    applyTaskEvent(conductor, taskId, "resolve.start").ok &&
    advanceResolving(conductor, taskId, { kind: "ready", executionNodeId: nodeId }).ok &&
    applyTaskEvent(conductor, taskId, "dispatch.acknowledged").ok &&
    taskDispatch.dispatch({ taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: nodeId });
  if (!started || getTask(db, taskId) === undefined) return { ok: false, code: "unavailable", taskId };
  return { ok: true, taskId, branch, finding: hypothesis.finding, path };
}
