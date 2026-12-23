import { createHash } from "node:crypto";

import {
  conversationIdSchema, isTerminal, nodeIdSchema, principalIdSchema, runIdSchema, taskIdSchema,
  type CodingAgentPosture, type TaskRecord, type TurnOrigin,
} from "@clarkcant/contracts";
import { advanceResolving, applyTaskEvent, createTask } from "@clarkcant/core";
import type { ToolDefinition } from "@clarkcant/pi-adapter";
import { CONTROLLED_CODE_TASK, captureProjectRevision, inspectionGit } from "@clarkcant/project-work";
import { codingAgentRunsFor, getTask, latestMessages, listProjects, messageById, type CodingAgentRunRecord } from "@clarkcant/storage";

import { personTextOf } from "../browser-task-tool.ts";
import { agentRunBinding, checkGitObservation } from "../git-observation.ts";
import { ownerLocale } from "../host-text.ts";
import { matchesProjectName } from "../project-finder.ts";
import { projectNameMatcher } from "../project-name.ts";
import { ownerProjectRequest, verifiedLocalCheckout } from "../scheduled-project-scope.ts";
import type { NodeServices } from "../services.ts";
import { agentNamed, agentsNamedIn, type InstalledAgent } from "./discovery.ts";
import { prepareAgent, type CodingAgentHost, type RunningAgent } from "./run.ts";
import { CODING_AGENT_TASK_PREFIX, codingAgentOf, type CodingAgentWork } from "./task-scope.ts";
import { agentTexts, codingAgentProblemMessage } from "./texts.ts";

/**
 * The coding agents installed on this node, as the conversation reaches them.
 *
 * The person says which agent and what to do, typed or spoken, and the same call serves both. A call can only start
 * work the person's own message asked an agent for, and can only reach runs of this conversation; when what was said
 * fits more than one, nothing is done and the person is asked. How much an agent may touch is not something a call can
 * say: it is the owner's setting, read here.
 */
export interface CodingAgentToolDeps {
  services: () => Pick<NodeServices, "runtime" | "conductor" | "projects" | "taskDispatch" | "codingAgents">;
  conversationId: string;
  principalId: string;
  origin: () => TurnOrigin | undefined;
  userMessageId: () => string | undefined;
  signal: () => AbortSignal | undefined;
}

const ACTIONS = ["list", "start", "steer", "continue", "review"] as const;
const MAX_WORDS = 3_000;
const STATE = {
  available: "ready", "not-installed": "not installed", "not-signed-in": "installed, not signed in",
  unsupported: "installed, but this version cannot be run", unknown: "installed, but it did not answer",
} as const;
const HANDED_OVER = "End the turn now. The host posts what comes of it here. Do not poll it or say it is done.";

/** One earlier run this conversation can go on from or have read, with the task it was given in. */
interface PastRun {
  run: CodingAgentRunRecord;
  task: TaskRecord;
  work: CodingAgentWork;
}

const words = (value: unknown): string => typeof value === "string" ? value.normalize().trim() : "";
const refuse = (why: string): { text: string } => ({ text: `Nothing was started or changed. ${why}` });

export function createCodingAgentTool(deps: CodingAgentToolDeps): ToolDefinition {
  return {
    name: "use_coding_agent",
    label: "Giao việc cho agent lập trình",
    description:
      "Hand work to a coding agent installed on this machine, such as Claude Code or Codex, when the person asks for one by name. " +
      "It works in the background in its own Git worktree of the project and never touches the original folder. " +
      "Actions: list (what is installed, and this conversation's runs with their ids); start (agent, project, instructions); " +
      "steer (tell a running agent something, in instructions); continue (go on from an ended run: from `session` to carry on " +
      "where it stopped, or from `files` to start a new session on what it left); review (have the agent read another run's changes). " +
      "Pass `run` only with an id from list. If a call says more than one run fits, ask the person which one. To stop one, use stop_work. " +
      "Never retry a refusal with another agent, project or run the person did not name.",
    promptSnippet: "use_coding_agent — hand a task to Claude Code or Codex on this machine, guide it, continue it, or have one review another's changes",
    parameters: {
      type: "object", additionalProperties: false, required: ["action"],
      properties: {
        action: { type: "string", enum: [...ACTIONS] },
        agent: { type: "string", maxLength: 80, description: "The agent as the person named it." },
        project: { type: "string", maxLength: 100, description: "start: the project as the person named it." },
        instructions: { type: "string", maxLength: MAX_WORDS, description: "What the person wants done or said, complete on its own." },
        run: { type: "string", maxLength: 128, description: "An id from list, when the person's words pick out that run." },
        from: { type: "string", enum: ["session", "files"], description: "continue: session (default) or files." },
      },
    },
    execute: async (params) => use(deps, params),
  };
}

async function use(deps: CodingAgentToolDeps, params: Record<string, unknown>): Promise<{ text: string }> {
  const services = deps.services();
  const { conductor, runtime, codingAgents: host } = services;
  const { conversationId } = deps;
  const messageId = deps.userMessageId();
  const signal = deps.signal();
  if (host === undefined || services.taskDispatch === undefined) return refuse("This node runs no coding agents.");
  if (deps.origin() !== "person" || messageId === undefined || signal === undefined || signal.aborted ||
      deps.principalId !== runtime.identity.ownerPrincipalId ||
      !ownerProjectRequest(conductor, conversationId, deps.principalId, messageId)) {
    return refuse("Only the owner, typing or speaking to this node, can use a coding agent.");
  }
  const action = ACTIONS.find((name) => name === params.action);
  if (action === undefined) return refuse("Choose list, start, steer, continue or review.");
  if (action === "list") return { text: await listing(services, host, conversationId) };

  const message = messageById(conductor.db, conversationId, messageId);
  const said = message === undefined ? "" : personTextOf([message], conductor.nodeId);
  const named = agentsNamedIn(host.agents, said);
  const asked = words(params.agent) === "" ? (named.length === 1 ? named[0] : undefined) : agentNamed(host.agents, words(params.agent));
  if (words(params.agent) !== "" && asked === undefined) {
    return refuse(`No agent here goes by that name. This node can run ${host.agents.map(({ adapter }) => adapter.displayName).join(" and ")}.`);
  }
  const call: Call = {
    services, host, conversationId, messageId, signal, asked, named,
    owner: deps.principalId, instructions: words(params.instructions).slice(0, MAX_WORDS), run: words(params.run),
  };
  switch (action) {
    case "steer":
      return steer(call);
    case "start":
      return start(call, words(params.project));
    case "continue":
      return goOn(call, params.from === "files" ? "checkpoint" : "resume");
    case "review":
      return review(call);
  }
}

interface Call {
  services: ReturnType<CodingAgentToolDeps["services"]>;
  host: CodingAgentHost;
  conversationId: string;
  messageId: string;
  signal: AbortSignal;
  owner: string;
  /** The agent the call is about, and those the person's message names. */
  asked: InstalledAgent | undefined;
  named: readonly InstalledAgent[];
  instructions: string;
  run: string;
}

const REACH: Record<CodingAgentPosture, string> = {
  restricted: "Each writes only inside its own copy, and asks or is refused when it needs more, as the owner set.",
  "own-copy": "Each runs commands freely, and this machine keeps it inside its own copy, as the owner set.",
  "full-access": "They run with full access to this machine, as the owner set.",
};

async function listing(services: Call["services"], host: CodingAgentHost, conversationId: string): Promise<string> {
  await Promise.all(host.agents.map((agent) => agent.probe()));
  const live = new Set((services.taskDispatch?.runningAgents?.(conversationId) ?? []).map(({ taskId }) => taskId));
  const past = pastRuns(services, conversationId);
  return [
    "Agents on this machine:",
    ...host.agents.map(({ adapter, state }) => `- ${adapter.displayName}: ${STATE[state]}`),
    REACH[host.posture()],
    "The owner can change that in Settings; nobody else can.",
    ...(past.length === 0 ? ["No runs in this conversation yet."] : ["This conversation's runs, newest first:"]),
    ...past.map(({ run, task }) =>
      `- ${task.taskId} · ${run.runtimeName} · ${live.has(task.taskId) ? "running" : run.endedAt === undefined ? "starting or stopping" : run.state} · ` +
      task.goal.replace(/\s+/gu, " ").slice(0, 160)),
  ].join("\n");
}

/** The latest run in each working copy, newest first. Work that was gone on from is reached through what followed it. */
function pastRuns({ conductor }: Pick<Call["services"], "conductor">, conversationId: string): PastRun[] {
  const seen = new Set<string>();
  return codingAgentRunsFor(conductor.db, conversationId, 40).flatMap((run) => {
    if (run.nodeId !== conductor.nodeId || seen.has(run.checkoutTaskId)) return [];
    const task = getTask(conductor.db, run.taskId);
    const work = task && codingAgentOf(task);
    if (task === undefined || work === undefined || work.review !== undefined) return [];
    seen.add(run.checkoutTaskId);
    return [{ run, task, work }];
  }).slice(0, 12);
}

/**
 * The one run that was meant. An id has to be one of these, and has to belong to the agent the person named, if they
 * named one: words for one agent never reach another. Without an id it has to be the only one that fits.
 */
function pick<T extends { taskId: string; runtimeId: string; label: string }>(
  candidates: readonly T[], run: string, owner: InstalledAgent | undefined, none: string,
): { one: T } | { text: string } {
  const theirs = owner === undefined ? candidates : candidates.filter(({ runtimeId }) => runtimeId === owner.adapter.runtimeId);
  if (run !== "") {
    const one = candidates.find(({ taskId }) => taskId === run);
    if (one === undefined) return refuse("That id is not one of the runs this could be about. Call list for the current ones.");
    if (!theirs.includes(one)) return refuse(`That run is not ${owner?.adapter.displayName ?? "that agent"}'s. Ask the person which one they mean.`);
    return { one };
  }
  const [one, ...others] = theirs;
  if (one === undefined) return refuse(none);
  if (others.length > 0) {
    return refuse(["More than one run fits. Ask the person which:", ...theirs.map(({ taskId, label }) => `- ${taskId} · ${label}`)].join("\n"));
  }
  return { one };
}

const listed = (past: PastRun) => ({
  ...past, taskId: past.task.taskId as string, runtimeId: past.run.runtimeId, label: `${past.run.runtimeName} · ${past.task.goal.slice(0, 120)}`,
});

async function steer(call: Call): Promise<{ text: string }> {
  const { services, conversationId, instructions } = call;
  if (instructions === "") return refuse("Say what to tell the agent.");
  const live: readonly RunningAgent[] = services.taskDispatch?.runningAgents?.(conversationId) ?? [];
  const target = pick(
    live.map((agent) => ({ agent, taskId: agent.taskId, runtimeId: agent.runtimeId, label: `${agent.name} · ${getTask(services.conductor.db, agent.taskId)?.goal.slice(0, 120) ?? ""}` })),
    call.run, call.asked, "No such agent is working for this conversation right now. An ended run can be continued instead.",
  );
  if ("text" in target) return target;
  const { agent } = target.one;
  switch (await agent.steer(instructions)) {
    case "accepted":
      return { text: `${agent.name} has it: “${instructions}”. It is still working. ${HANDED_OVER}` };
    case "sent":
      return { text: `Handed to ${agent.name}, which has not confirmed it yet: “${instructions}”. Say exactly that. ${HANDED_OVER}` };
    case "secret":
      return refuse(codingAgentProblemMessage({ code: "coding-agent", problem: "secret", agent: agent.name }));
    case "refused":
      return refuse(`${agent.name} is not taking guidance now: it is starting, finishing or stopping. It was told nothing.`);
  }
}

async function start(call: Call, projectName: string): Promise<{ text: string }> {
  const { services, conversationId, asked, instructions, signal } = call;
  const { conductor, projects } = services;
  // Work goes to an agent, and so to whoever runs it, only when the person's own message says which.
  if (asked === undefined || !call.named.includes(asked)) return refuse("The person's message does not name one agent. Ask which one they want.");
  if (instructions === "") return refuse("Say what the agent should do.");
  const spoken = personTextOf(latestMessages(conductor.db, conversationId, 30), conductor.nodeId);
  const mentioned = projectNameMatcher(spoken);
  const matches = projectName === "" ? [] : listProjects(conductor.db, conductor.nodeId, -1).filter((project) =>
    matchesProjectName(project, projectName) && [project.name, ...project.aliases].some(mentioned));
  const project = matches.length === 1 && matches[0] ? verifiedLocalCheckout(projects, matches[0].projectId) : undefined;
  if (project === undefined) return refuse("The person has not named one Git project in the approved folders. Ask which project.");
  let head: string;
  let dirty: boolean;
  let pinnedBranch: CodingAgentWork["pinnedBranch"];
  try {
    head = await inspectionGit(["rev-parse", "--verify", "HEAD^{commit}"], project.path, signal);
    const branch = await inspectionGit(["symbolic-ref", "--short", "HEAD"], project.path, signal);
    pinnedBranch = await captureProjectRevision({ root: project.path, projectId: project.projectId, branch, expectedHead: head, signal });
    dirty = await inspectionGit(["status", "--porcelain"], project.path, signal) !== "";
  } catch {
    return refuse("The project's Git revision could not be read. It needs a commit and a checked-out branch.");
  }
  const outcome = await launch(call, { agent: asked, path: project.path, goal: instructions, head, pinnedBranch });
  return outcome.ok ? { text: `${outcome.text} It works on a copy of ${project.name} at commit ${head.slice(0, 12)}.` +
    (dirty ? " Tell the person their uncommitted changes in the original folder are not in that copy." : "") + ` ${HANDED_OVER}` } : outcome;
}

async function goOn(call: Call, how: "resume" | "checkpoint"): Promise<{ text: string }> {
  const { services, asked, instructions } = call;
  const open = pastRuns(services, call.conversationId).map(listed);
  // A session goes back only to the agent that had it. Another agent may start from the files one left, when it has none
  // of its own here or the person's message names both.
  const theirs = open.some(({ runtimeId }) => runtimeId === asked?.adapter.runtimeId);
  const both = open.some(({ taskId, runtimeId }) => taskId === call.run && call.named.some(({ adapter }) => adapter.runtimeId === runtimeId));
  const target = pick(open, call.run, how === "resume" || (theirs && !both) ? asked : undefined, "This conversation has no run to continue.");
  if ("text" in target) return target;
  const { run, task, work } = target.one;
  if (run.endedAt === undefined || (!isTerminal(task.state) && task.state !== "uncertain")) {
    return refuse(`${run.runtimeName} is still working on that. Steer it, or stop it first.`);
  }
  const agent = asked ?? call.host.agents.find(({ adapter }) => adapter.runtimeId === run.runtimeId);
  const path = task.resources?.[0]?.path;
  if (agent === undefined || path === undefined) return refuse("That run can no longer be continued here.");
  const text = agentTexts(ownerLocale(services.runtime));
  const goal = how === "resume" && instructions !== "" ? instructions
    : [text.carryOn(task.goal), instructions].filter(Boolean).join("\n").slice(0, 4_000);
  const outcome = await launch(call, {
    agent, path, goal, head: work.head, pinnedBranch: work.pinnedBranch,
    continues: { checkoutTaskId: taskIdSchema.parse(run.checkoutTaskId), taskId: taskIdSchema.parse(task.taskId), runId: runIdSchema.parse(run.runId), how },
  });
  return outcome.ok ? { text: `${outcome.text} ${how === "resume" ? "It goes back to its own session" : "It starts a new session"} in the copy that run left. ${HANDED_OVER}` } : outcome;
}

async function review(call: Call): Promise<{ text: string }> {
  const { services, asked, instructions } = call;
  if (asked === undefined || !call.named.includes(asked)) return refuse("The person's message does not name one agent to review. Ask which one they want.");
  const candidates = pastRuns(services, call.conversationId).filter(({ task }) => agentRunBinding(services, task.taskId) !== undefined).map(listed);
  // “Have Codex review what Claude did” names both: the other one is whose changes are meant.
  const others = call.named.filter((agent) => agent !== asked);
  const target = pick(candidates, call.run, others.length === 1 ? others[0] : undefined, "This conversation has no finished run whose changes can be read.");
  if ("text" in target) return target;
  const { run, task, work } = target.one;
  const binding = agentRunBinding(services, task.taskId);
  const path = task.resources?.[0]?.path;
  const now = binding && await checkGitObservation(services, task.taskId, binding);
  if (binding === undefined || path === undefined || now === undefined || now.status === "unavailable") {
    return refuse("Those changes can no longer be read.");
  }
  const text = agentTexts(ownerLocale(services.runtime));
  const outcome = await launch(call, {
    agent: asked, path, goal: [text.reviewGoal(run.runtimeName, task.goal.slice(0, 300)), instructions].filter(Boolean).join("\n").slice(0, 4_000),
    head: work.head, pinnedBranch: work.pinnedBranch,
    review: { taskId: taskIdSchema.parse(task.taskId), runId: runIdSchema.parse(binding.runId), headSha: now.headSha, digest: now.digest },
  });
  return outcome.ok ? { text: `${outcome.text} It reads ${run.runtimeName}'s changes exactly as they are now and changes nothing. ${HANDED_OVER}` } : outcome;
}

async function launch(call: Call, input: {
  agent: InstalledAgent; path: string; goal: string;
} & Pick<CodingAgentWork, "head" | "pinnedBranch" | "continues" | "review">): Promise<{ ok: true; text: string } | { ok: false; text: string }> {
  const { services, host, conversationId, messageId, owner, signal } = call;
  const { conductor, taskDispatch } = services;
  const { agent, path, goal, ...pinned } = input;
  const { runtimeId, displayName } = agent.adapter;
  const { nodeId, db } = conductor;
  // One message asks for one piece of work once, however often a call for it is repeated.
  const about = pinned.continues ?? pinned.review ?? [path, goal];
  const taskId = taskIdSchema.parse(CODING_AGENT_TASK_PREFIX +
    createHash("sha256").update(JSON.stringify([nodeId, conversationId, messageId, runtimeId, about])).digest("hex"));
  const work: CodingAgentWork = { version: 1, messageId, runtimeId, posture: host.posture(), ...pinned };
  // Looked at before a task exists, so a missing agent is an answer rather than a failed piece of work.
  const prepared = await prepareAgent(host, conductor, { conversationId }, work);
  if (!prepared.ok) return { ok: false, ...refuse(codingAgentProblemMessage(prepared.refusal)) };
  if (signal.aborted) return { ok: false, ...refuse("The person moved on.") };
  if (getTask(db, taskId) !== undefined) return { ok: false, text: `This message already started that as ${taskId}. No second run was started.` };
  createTask(conductor, {
    taskId, conversationId: conversationIdSchema.parse(conversationId), goal,
    principal: { principalId: principalIdSchema.parse(owner), nodeId: nodeIdSchema.parse(nodeId), kind: "user" },
    resources: [{ kind: "repository", path }],
    origin: { kind: "interactive", principalId: owner, turnOrigin: "person", codingAgent: work },
  });
  if (!applyTaskEvent(conductor, taskId, "resolve.start").ok ||
      !advanceResolving(conductor, taskId, { kind: "ready", executionNodeId: nodeId }).ok ||
      !applyTaskEvent(conductor, taskId, "dispatch.acknowledged").ok ||
      !taskDispatch?.dispatch({ taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: nodeId })) {
    return { ok: false, ...refuse("The node could not take this work now; its report is in the conversation.") };
  }
  return { ok: true, text: `Handed to ${displayName} as ${taskId}.` };
}
