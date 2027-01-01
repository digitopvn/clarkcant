import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  FEEDBACK_REPOSITORY, conversationIdSchema, isTerminal, nodeIdSchema, principalIdSchema, taskIdSchema,
  type Instant, type ImprovementsResponse, type Principal, type TaskState,
} from "@clarkcant/contracts";
import { advanceResolving, applyTaskEvent, createTask, getCapability, readShellLine } from "@clarkcant/core";
import { CONTROLLED_CODE_TASK, managedBranchFor } from "@clarkcant/project-work";
import { remoteMatchesRepository } from "@clarkcant/signal-sources";
import { allRows, getTask, listProjects } from "@clarkcant/storage";

import { readOriginRemote } from "./automation-service.ts";
import type { InstalledAgent } from "./coding-agents/discovery.ts";
import type { CodingAgentHost } from "./coding-agents/run.ts";
import { agentTaskId, launch, resolveBranch } from "./coding-agents/start.ts";
import { commandEnvironment } from "./child-env.ts";
import { fetchPublicBase, runGit, withSshAgent } from "./core-improvement-publish.ts";
import { pullRequestBodyProblem } from "./core-improvement-pull-request.ts";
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
 * are meant to change outside this node are pushing its own branch and opening a draft pull request. The guard reads
 * command lines and is not a sandbox; the repository's branch protection is what holds against merge or release.
 */

type Hypothesis = ImprovementsResponse["hypotheses"][number];

export interface CoreImprovementTarget {
  hypothesisId: string;
  repository: string;
}

/**
 * Where the pull request's description is written, at the top of the task's checkout. A file, because cmd.exe ends a
 * command line at the first newline and does not read single quotes, so a description with two sections cannot be an
 * argument on Windows. The host removes it before it takes the checkout away.
 */
export const PR_BODY_FILE = "pr-body.md";

const HOW_TO = `Write the pull request description to \`${PR_BODY_FILE}\` at the top of this checkout (do not commit it), then run \`gh pr create --draft --title "..." --body-file ${PR_BODY_FILE}\` (double quotes, no backticks). The description needs an \`Evidence\` section with the hypothesis line and a \`Verification\` section saying what you ran and what it reported.`;

/** Shells and programs that mostly exist to start another, also refused as an argument of a runner. */
const SHELLS = [
  "sh", "bash", "zsh", "dash", "ash", "csh", "tcsh", "fish", "ksh", "cmd", "powershell", "pwsh", "busybox", "toybox", "env", "sudo", "doas", "su",
  "xargs", "flock", "nohup", "setsid",
];
/** Programs that run a command given to them, so the line does not say what runs. */
const WRAPPERS = new Set([
  ...SHELLS, "parallel", "chroot", "unshare", "nsenter", "ionice", "taskset", "setarch", "script", "watch",
  "timeout", "time", "nice", "stdbuf", "eval", "exec", "command", "builtin", "source", ".", "trap", "start", "call",
]);
/** Runners that can start `git`, `gh` or a shell from their own arguments. */
const RUNNERS = new Set(["npx", "bunx", "pnpm", "yarn", "npm", "corepack"]);
/** Git steps that stay in this checkout and change no configuration, remote or upstream. */
const LOCAL_GIT = new Set(["add", "blame", "commit", "diff", "log", "ls-files", "mv", "restore", "rev-parse", "rm", "show", "status"]);
const BRANCH_READS = new Set(["--show-current", "--list", "-a", "-r", "-v", "-vv"]);
const GH_READS: Readonly<Record<string, ReadonlySet<string>>> = {
  issue: new Set(["list", "view"]),
  pr: new Set(["checks", "diff", "list", "status", "view"]),
  repo: new Set(["view"]),
  run: new Set(["list", "view", "watch"]),
};

const programOf = (word: string): string => (word.split(/[\\/]/u).pop() ?? "").toLowerCase().replace(/\.(exe|cmd|bat)$/u, "");

/**
 * Words `cmd.exe` and the program it starts read the same way: bare, or wholly inside double quotes with nothing either
 * of them treats specially. A `\"` or a doubled quote would end an argument in one place here and another in `gh`.
 */
const WINDOWS_PLAIN = /^(?:(?:[A-Za-z0-9_./:=#,@-]+|(?:--[a-z-]+=)?"[^"\\%^!&|<>\r\n]*")(?: +|$))+$/u;

/** The description file `gh` would read from `cwd`: an ordinary file only, so a link cannot publish another one. */
function readBodyFile(cwd: string): string | undefined {
  try {
    const path = join(cwd, PR_BODY_FILE);
    const found = lstatSync(path);
    return found.isFile() && found.size <= 65_536 ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

/** Whether these are the flags of a draft pull request from this branch to its own repository, carrying both sections. */
function draftWithEvidence(flags: readonly string[], hypothesisId: string, cwd: string | undefined): boolean {
  const names: Readonly<Record<string, string>> = { "--title": "title", "-t": "title", "--body": "body", "-b": "body", "--body-file": "body-file", "-F": "body-file", "--base": "base", "-B": "base" };
  const given = new Map<string, string>();
  let draft = false;
  for (let index = 0; index < flags.length; index += 1) {
    const flag = flags[index] ?? "";
    if (flag === "--draft" || flag === "-d") {
      draft = true;
      continue;
    }
    const equals = flag.startsWith("--") ? flag.indexOf("=") : -1;
    const name = names[equals === -1 ? flag : flag.slice(0, equals)];
    const value = equals === -1 ? flags[(index += 1)] : flag.slice(equals + 1);
    if (name === undefined || value === undefined || given.has(name)) return false;
    given.set(name, value);
  }
  const file = given.get("body-file");
  if (file !== undefined && (file !== PR_BODY_FILE || given.has("body") || cwd === undefined)) return false;
  const body = file === undefined ? given.get("body") : readBodyFile(cwd ?? "");
  return draft && pullRequestBodyProblem(body ?? "", hypothesisId) === undefined;
}

/**
 * Why this command may not run for a core-improvement task, or nothing. `git` and `gh` are held to a list of what is
 * allowed, and a line that hides what it runs is refused. This is not a sandbox: a script or a test the agent writes can
 * still run either, so branch protection on the repository is what keeps `main` safe.
 */
export function coreImprovementCommandRefusal(
  command: string,
  secretRef: string | undefined,
  input: { branch: string; hypothesisId: string; cwd?: string; platform?: NodeJS.Platform },
): string | undefined {
  const push = `git push origin HEAD:refs/heads/${input.branch}`;
  const only = `This task may only push with \`${push}\` and open a draft pull request; other git and gh commands that change things, and commands run through a shell or wrapper, are refused. The person merges and releases after review. ${HOW_TO}`;
  const refused = `not run. ${only}`;
  const line = readShellLine(command, input.platform);
  if (line.opaque) return `not run: the line could not be read. ${only}`;
  const alone = line.segments.length === 1;
  for (const { words } of line.segments) {
    const head = words[0] ?? "";
    const program = programOf(head);
    // `git-push` and its siblings are git's own subcommands under another name.
    if (head.includes("=") || WRAPPERS.has(program) || program.startsWith("git-")) return refused;
    if (program === "find" && words.some((word) => /^-(exec|execdir|ok|okdir)$/u.test(word))) return refused;
    if (RUNNERS.has(program) && words.slice(1).some((word) =>
      ["git", "gh", ...SHELLS].includes(programOf(word)) || /^(-c|--call|--shell-mode)(=|$)/u.test(word))) return refused;
    const [, sub = "", action = ""] = words;
    // The two outward steps, each as a command of its own.
    const pushes = program === "git" && sub === "push";
    const opens = program === "gh" && sub === "pr" && action === "create";
    if (pushes || opens) {
      const rest = words.slice(2).filter((word) => word !== "-u" && word !== "--set-upstream");
      const exact = pushes
        ? rest.length === 2 && rest[0] === "origin" && rest[1] === `HEAD:refs/heads/${input.branch}`
        // On Windows only a plain line is certain to give `gh` the words read here.
        : ((input.platform ?? process.platform) !== "win32" || WINDOWS_PLAIN.test(command.trim())) &&
          draftWithEvidence(words.slice(3), input.hypothesisId, input.cwd);
      if (!alone || !exact) return refused;
      continue;
    }
    // A secret is only for those two: never handed to anything else.
    if (secretRef !== undefined) return refused;
    if (program === "git") {
      if (sub === "branch" ? !words.slice(2).every((word) => BRANCH_READS.has(word)) : !LOCAL_GIT.has(sub)) return refused;
    } else if (program === "gh") {
      if (GH_READS[sub]?.has(action) !== true) return refused;
    } else if (changesSomethingOutside(words.join(" "), input.platform)) {
      return refused;
    }
  }
  return changesSomethingOutside(command, input.platform) && !alone ? refused : undefined;
}

/** The instructions the agent gets. Counts and record ids only: the observer never reads recorded words. */
function brief(hypothesis: Hypothesis, branch: string): string {
  return [
    `Improve ClarkCant itself (${FEEDBACK_REPOSITORY}) for one recurring weakness. The person chose this one.`,
    "",
    "Evidence (copy this block, with its `Evidence` heading, into the pull request body):",
    ...evidenceLines(hypothesis),
    "",
    "The suggestion is a lead, not a design: read the repository's instructions and find what ClarkCant can do better.",
    "If no code change in this repository would help, change nothing, say why and stop.",
    "1. Make the change with tests. 2. Run the relevant tests and checks. 3. Commit with a conventional commit message.",
    `4. Push with \`git push origin HEAD:refs/heads/${branch}\`. 5. ${HOW_TO}`,
    "Do not merge, release, tag or push any other branch. A person reviews and merges. If a command is refused, say what is left to do and do not claim a pull request exists.",
  ].join("\n").slice(0, 4000);
}

/** The one indexed checkout in an approved folder whose `origin` is ClarkCant's repository. */
function clarkCheckouts(services: Pick<NodeServices, "conductor" | "projects">, readRemote: (path: string) => string | undefined): { path: string; projectId: string; name: string }[] {
  return listProjects(services.conductor.db, services.conductor.nodeId, -1).flatMap((listed) => {
    const project = verifiedLocalCheckout(services.projects, listed.projectId);
    const remote = project === undefined ? undefined : readRemote(project.path);
    return project !== undefined && remote !== undefined && remoteMatchesRepository(remote, FEEDBACK_REPOSITORY, "github.com")
      ? [{ path: project.path, projectId: project.projectId, name: project.name }]
      : [];
  });
}

export type CoreImprovementRefusal = "unknown-hypothesis" | "no-checkout" | "several-checkouts" | "already-working" | "unavailable" | "no-public-base";

export type CoreImprovementStart =
  | { ok: true; taskId: string; branch: string; finding: string; path: string }
  | { ok: false; code: CoreImprovementRefusal; taskId?: string; paths?: string[] };

/** The evidence lines of a finding, as given to whoever works on it and as its pull request carries them. */
function evidenceLines(hypothesis: Hypothesis): string[] {
  const { count, total, windowDays, from, to, refs } = hypothesis.evidence;
  return [
    `- hypothesis: ${hypothesis.hypothesisId} (confidence ${hypothesis.confidence})`,
    `- finding: ${hypothesis.finding}`,
    `- suggested change: ${hypothesis.proposedChange}`,
    `- ${String(count)} of ${String(total)} records over ${String(windowDays)} days, ${from} to ${to}`,
    `- record ids: ${refs.join(", ")}`,
  ];
}

/** The evidence lines kept in a task's goal, read back for the pull request the host opens. */
export function evidenceOf(goal: string): string {
  const lines = goal.split("\n");
  const start = lines.findIndex((line) => line.startsWith("Evidence"));
  const end = lines.indexOf("", start);
  return start === -1 ? "" : lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

/** The instructions an installed coding agent gets. It changes files; publishing is the host's. */
function agentBrief(hypothesis: Hypothesis): string {
  return [
    `Improve ClarkCant itself (${FEEDBACK_REPOSITORY}) for one recurring weakness. The person chose this one.`,
    "",
    "Evidence:",
    ...evidenceLines(hypothesis),
    "",
    "The suggestion is a lead, not a design: read the repository's instructions and find what ClarkCant can do better.",
    "If no code change in this repository would help, change nothing, say why and stop.",
    "Make the change with tests and run the relevant tests and checks. Commit with a conventional commit message if you can.",
    "Do not push, open a pull request, merge or release: the node publishes a draft pull request from this copy after you finish.",
    "End by saying what you ran and what it reported. Do not claim a check you did not run.",
  ].join("\n").slice(0, 4000);
}

/** The finding the person named and the one checkout it can be worked on in, or why not. */
function chosenFinding(
  services: Pick<NodeServices, "runtime" | "conductor" | "projects">,
  input: { ref: string; at: Instant; locale: "vi" | "en"; readRemote?: (path: string) => string | undefined },
): { ok: true; hypothesis: Hypothesis; checkout: { path: string; projectId: string; name: string } } | Extract<CoreImprovementStart, { ok: false }> {
  const listed = readImprovements(services, { at: input.at, locale: input.locale }).hypotheses;
  const hypothesis = listed.find(({ hypothesisId }) => hypothesisId === input.ref);
  if (hypothesis === undefined) return { ok: false, code: "unknown-hypothesis" };

  // One open piece of work per finding.
  const open = allRows<{ task_id: string; state: TaskState }>(
    services.conductor.db, "SELECT task_id, state FROM tasks WHERE json_extract(origin, '$.coreImprovement.hypothesisId') = ?", hypothesis.hypothesisId,
  ).find(({ state }) => !isTerminal(state));
  if (open !== undefined) return { ok: false, code: "already-working", taskId: open.task_id };

  const checkouts = clarkCheckouts(services, input.readRemote ?? readOriginRemote);
  const checkout = checkouts[0];
  if (checkout === undefined) return { ok: false, code: "no-checkout" };
  if (checkouts.length > 1) return { ok: false, code: "several-checkouts", paths: checkouts.map(({ path }) => path) };
  return { ok: true, hypothesis, checkout };
}

/**
 * `ref` is a hypothesis id, never a place in the list, which can change between reading it and asking. The evidence is
 * read from the node's records here and never taken from the request.
 */
export function startCoreImprovement(
  services: Pick<NodeServices, "runtime" | "conductor" | "projects" | "taskDispatch">,
  input: { principal: Principal; conversationId: string; ref: string; at: Instant; locale: "vi" | "en"; readRemote?: (path: string) => string | undefined },
): CoreImprovementStart {
  const { conductor, taskDispatch } = services;
  const { db, nodeId } = conductor;
  const chosen = chosenFinding(services, input);
  if (!chosen.ok) return chosen;
  const { hypothesis, checkout: { path } } = chosen;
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

export type CoreImprovementHandoff =
  | { ok: true; taskId: string; branch: string; finding: string; path: string; notice?: string }
  | Extract<CoreImprovementStart, { ok: false }>
  /** The agent could not be started; `why` is already in the owner's language. */
  | { ok: false; code: "agent-refused"; why: string };

/**
 * The same finding handed to an installed coding agent. `messageId` is the owner's own message that asked for it, which
 * the agent's task is bound to like any other work of theirs.
 */
export async function handImprovementToAgent(
  services: Pick<NodeServices, "runtime" | "conductor" | "projects" | "taskDispatch" | "search">,
  input: {
    host: CodingAgentHost; agent: InstalledAgent; conversationId: string; messageId: string; ref: string; at: Instant; locale: "vi" | "en";
    readRemote?: (path: string) => string | undefined;
  },
): Promise<CoreImprovementHandoff> {
  const chosen = chosenFinding(services, input);
  if (!chosen.ok) return chosen;
  const { hypothesis, checkout } = chosen;
  const signal = AbortSignal.timeout(30_000);
  const target = await resolveBranch(checkout, { said: "", asked: "", signal });
  if (!("head" in target)) return { ok: false, code: "unavailable" };
  // The work is published with every ancestor it has, so it starts from what is already public, never from the local
  // branch, which may hold commits nobody meant to publish.
  const env = commandEnvironment({});
  let base: string;
  try {
    const git = withSshAgent(runGit);
    base = await fetchPublicBase((...args) => git(args, checkout.path, env));
  } catch {
    return { ok: false, code: "no-public-base" };
  }
  const { nodeId } = services.conductor;
  const taskId = agentTaskId([nodeId, input.conversationId, hypothesis.hypothesisId, input.at]);
  const started = await launch(
    { services, host: input.host, conversationId: input.conversationId, messageId: input.messageId, signal, owner: services.runtime.identity.ownerPrincipalId },
    {
      agent: input.agent, path: checkout.path, goal: agentBrief(hypothesis), head: base, pinnedBranch: target.pinnedBranch, taskId,
      improvement: { hypothesisId: hypothesis.hypothesisId, repository: FEEDBACK_REPOSITORY },
    },
  );
  if (!started.ok) return { ok: false, code: "agent-refused", why: started.why ?? "" };
  return {
    ok: true, taskId, branch: managedBranchFor(taskId), finding: hypothesis.finding, path: checkout.path,
    ...(started.notice === undefined ? {} : { notice: started.notice }),
  };
}
