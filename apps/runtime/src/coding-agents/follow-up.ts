import { join } from "node:path";

import {
  instantSchema, maySessionAct, runIdSchema, taskIdSchema,
  type MessageBlock, type TaskFollowUpRequest, type TaskRecord, type TurnOrigin,
} from "@clarkcant/contracts";
import { isEmptyDiff } from "@clarkcant/project-work";
import {
  addTaskFollowUp, getTask, lastCodingAgentRunIn, listActiveTasks, moveTaskFollowUp, openTaskFollowUps, TASK_FOLLOW_UPS_MAX, taskFollowUp,
  type CodingAgentRunRecord, type TaskFollowUp,
} from "@clarkcant/storage";

import { fitHead } from "../card-text.ts";
import { agentRunBinding, checkGitObservation } from "../git-observation.ts";
import { ownerLocale } from "../host-text.ts";
import {
  answerQuestion, buildQuestionCard, cancelQuestion, FOLLOW_UP_QUESTION, pendingForConversation, type InteractionDeps,
} from "../interactions.ts";
import { appendHostReply, interactionDepsFor } from "../routes/conversations.ts";
import type { NodeServices } from "../services.ts";
import type { WorkSource, WorkView } from "../work-supervisor.ts";
import type { InstalledAgent } from "./discovery.ts";
import { followUpTexts, type HeldBecause } from "./follow-up-texts.ts";
import { isInUse } from "./kept-copies.ts";
import { handedReview, latestReview } from "./review-feedback.ts";
import { REVIEW_GOAL_CHARS, earlierCheckout, prepareAgent, type CodingAgentHost } from "./run.ts";
import { agentTaskId, launch, leftBehind, refuse, type AgentRequest, type LaunchInput, type ToolAnswer } from "./start.ts";
import { CODING_AGENT_TASK_PREFIX, codingAgentOf, type CodingAgentWork } from "./task-scope.ts";
import { agentTexts, codingAgentProblemMessage } from "./texts.ts";

/**
 * Work for one agent that waits until another one is done: “khi Claude xong thì Codex rà lại”.
 *
 * What was asked is kept in the database under the id its task will have, and the task is made only when the first one
 * has succeeded, because what the first one made is part of it. That id can be used once, so the work starts once,
 * whichever process looks and however often. When the first one did not succeed nothing starts: the conversation says
 * why, and only the person can start it then.
 */

type Services = Pick<NodeServices, "runtime" | "conductor" | "search" | "projects"> & Partial<Pick<NodeServices, "taskDispatch" | "codingAgents">>;
/** The parts a node can do without: one that runs no coding agents has nothing waiting. */
type PartialServices = Pick<NodeServices, "runtime" | "conductor" | "search"> & Partial<Pick<NodeServices, "projects" | "taskDispatch" | "codingAgents">>;

/** A piece of an agent's work in one conversation, whether it is at work, over, or itself still waiting. */
export interface AgentWork {
  taskId: string;
  runtimeId: string;
  name: string;
  goal: string;
  path: string;
  work: CodingAgentWork;
  /** At work, or still to start. */
  open: boolean;
}

const nameOf = (host: CodingAgentHost, runtimeId: string): string =>
  host.agents.find(({ adapter }) => adapter.runtimeId === runtimeId)?.adapter.displayName ?? runtimeId;

/** The work with this id, when it belongs to an agent and to this conversation. */
export function agentWork(services: Services, host: CodingAgentHost, conversationId: string, taskId: string): AgentWork | undefined {
  const { db } = services.conductor;
  const task = getTask(db, taskId);
  const work = task && codingAgentOf(task);
  const path = task?.resources?.[0]?.path;
  if (task !== undefined) {
    if (work === undefined || path === undefined || task.conversationId !== conversationId) return undefined;
    const open = services.taskDispatch?.holds(taskId) === true || !["succeeded", "failed", "cancelled", "uncertain"].includes(task.state);
    return { taskId, runtimeId: work.runtimeId, name: nameOf(host, work.runtimeId), goal: task.goal, path, work, open };
  }
  const waits = taskFollowUp(db, taskId);
  if (waits?.conversationId !== conversationId || (waits.state !== "waiting" && waits.state !== "held")) return undefined;
  const { request } = waits;
  return {
    taskId, runtimeId: request.work.runtimeId, name: nameOf(host, request.work.runtimeId), goal: titleOf(services, host, waits), path: request.path, work: request.work, open: true,
  };
}

/** Everything agents are at, or that waits, in this conversation, oldest first. */
export function openAgentWork(services: Services, host: CodingAgentHost, conversationId: string): AgentWork[] {
  const working = (services.taskDispatch?.work() ?? []).filter((work) => work.agent !== undefined && work.conversationId === conversationId);
  return [...new Set([...working.map(({ workId }) => workId), ...followUpsIn(services, conversationId).map(({ taskId }) => taskId as string)])]
    .flatMap((taskId) => agentWork(services, host, conversationId, taskId) ?? []);
}

/** What waiting work is called where a person sees it. */
function titleOf(services: Pick<Services, "conductor" | "runtime">, host: CodingAgentHost | undefined, { request, afterTaskId }: TaskFollowUp): string {
  if (request.what !== "review") return request.goal;
  const first = getTask(services.conductor.db, afterTaskId);
  const before = first === undefined ? taskFollowUp(services.conductor.db, afterTaskId)?.request : undefined;
  const runtimeId = (first && codingAgentOf(first)?.runtimeId) ?? before?.work.runtimeId ?? "";
  const about = agentTexts(ownerLocale(services.runtime)).reviewGoal(host === undefined ? runtimeId : nameOf(host, runtimeId), (first?.goal ?? before?.goal ?? "").slice(0, 300));
  return [about, request.goal].filter(Boolean).join("\n");
}

/** The first line of it, short enough to stand in a sentence. */
const quotedGoal = (title: string): string => fitHead(title.replace(/\s+/gu, " ").trim(), 160);

export interface WaitInput extends Pick<CodingAgentWork, "inputs"> {
  agent: InstalledAgent;
  what: TaskFollowUpRequest["what"];
  goal: string;
  path: string;
  /** Where it starts when it does not go on from what the first one made. */
  head: string;
  pinnedBranch: CodingAgentWork["pinnedBranch"];
  withReview?: boolean;
  /** What came with the message and could not be handed over. */
  left?: readonly string[];
}

/** Keep one start until `first` is done. Said again by the same message, it is still one. */
export async function waitFor(request: AgentRequest & { services: Services }, first: AgentWork, input: WaitInput): Promise<ToolAnswer> {
  const { services, host, conversationId, messageId, signal } = request;
  const { conductor } = services;
  const { db, nodeId } = conductor;
  const { agent, what, goal, path, head, pinnedBranch, inputs } = input;
  const { displayName, runtimeId } = agent.adapter;
  const work: CodingAgentWork = { version: 1, messageId, runtimeId, posture: host.posture(), head, pinnedBranch, ...(inputs === undefined ? {} : { inputs }) };
  // An agent that is not here now is said now, not when the first one is done.
  const prepared = await prepareAgent(host, conductor, { conversationId }, work);
  if (!prepared.ok) return refuse(codingAgentProblemMessage(prepared.refusal));
  if (signal.aborted) return refuse("The person moved on.");
  const taskId = agentTaskId([nodeId, conversationId, messageId, runtimeId, "after", first.taskId]);
  if (getTask(db, taskId) !== undefined) return { text: `This message already started that as ${taskId}. No second run was started.` };
  const kept = addTaskFollowUp(db, {
    taskId, afterTaskId: first.taskId, nodeId, conversationId, at: instantSchema.parse(conductor.now()),
    request: { version: 1, what, goal, path, work, ...(input.withReview === true ? { withReview: true } : {}) },
  });
  if (kept === "cycle") return refuse(`${first.name}'s work itself waits for this one, so neither would ever start. Ask the person which one goes first.`);
  if (kept === "full") return refuse(`${String(TASK_FOLLOW_UPS_MAX)} pieces of work already wait for others, which is as many as this node keeps. The person can stop one of them.`);
  const stands = whatStands(services, first.taskId);
  const left = leftBehind(input.left ?? []).map((line) => ` ${line}`).join("");
  const gets = what === "fresh" ? "It starts from its own copy of the project"
    : what === "review" ? `It reads exactly what ${first.name} changed and changes nothing`
    : `It goes on in the copy ${first.name} works in, with what is there then`;
  setImmediate(() => { releaseFollowUps(services); });
  const now = kept === "exists" ? taskFollowUp(db, taskId)?.state : undefined;
  if (now !== undefined && now !== "waiting") {
    return { text: now === "held"
      ? `This message already asked for that as ${taskId}. It did not start, and the person is asked here whether to start it anyway.`
      : `This message already asked for that as ${taskId}, and it was taken off before it started. Nothing waits. The person can ask again.` };
  }
  if (stands !== "wait" && kept === "added") {
    return { text: stands === "go"
      ? `${first.name} is done already, so ${displayName} starts now as ${taskId}. ${gets}. End the turn now. The host writes here that it started, and later what comes of it.${left}`
      : `${first.name} did not finish that work, so ${displayName} does not start by itself. The host asks the person here whether to start it anyway. End the turn now and do not decide it for them.${left}` };
  }
  return { text: `${displayName} waits for ${first.name} (${first.taskId}) as ${taskId}. It has not started. It starts by itself once, when ${first.name} has succeeded, also after a restart. ${gets}. ` +
    `If ${first.name} fails or is stopped it does not start, and the host asks the person here. Tell the person it waits. End the turn now, unless they asked for something after this as well.${left}` };
}

type Stands = "wait" | "go" | Exclude<HeldBecause, "not-started">;

/** How the work something waits for stands. */
function whatStands({ conductor: { db }, taskDispatch }: Pick<Services, "conductor" | "taskDispatch">, afterTaskId: string): Stands {
  // Until the dispatcher has let go of it, its copy is still in use and its report not yet written.
  if (taskDispatch?.holds(afterTaskId) === true) return "wait";
  const state = getTask(db, afterTaskId)?.state;
  switch (state) {
    case undefined: {
      const before = taskFollowUp(db, afterTaskId)?.state;
      return before === "waiting" || before === "held" ? "wait" : "removed";
    }
    case "succeeded": return "go";
    case "failed": return "failed";
    case "cancelled": return "stopped";
    case "uncertain": return "unknown";
    default: return "wait";
  }
}

/** Starts this process is making, and the copy each goes into, so that a second look does not make the same one. */
const beginning = new WeakMap<object, Map<string, string | undefined>>();
const beginningOn = (db: object): Map<string, string | undefined> => {
  const known = beginning.get(db) ?? new Map<string, string | undefined>();
  beginning.set(db, known);
  return known;
};

/** The copy the work of this task is in: its own, or the one it goes on in. A reader's is the one it reads. */
function copyOf({ conductor: { db } }: Pick<Services, "conductor">, taskId: string): string | undefined {
  const task = getTask(db, taskId);
  const reads = task && codingAgentOf(task)?.review;
  const made = reads === undefined ? task : getTask(db, reads.taskId);
  return made && (codingAgentOf(made)?.continues?.checkoutTaskId ?? made.taskId);
}

/**
 * Whether what waits has to go on waiting for the copy it needs. One copy takes one agent at a time, so a second one
 * started into it would only be refused. What reads the copy goes first: it reads what the first one made, and after
 * another agent wrote there that can no longer be read.
 */
function copyTaken(services: Services, one: TaskFollowUp): boolean {
  const copy = one.request.what === "fresh" ? undefined : copyOf(services, one.afterTaskId);
  if (copy === undefined) return false;
  const { db } = services.conductor;
  if (isInUse(services, copy) || [...beginningOn(db).values()].includes(copy)) return true;
  if (one.request.what === "review") return false;
  const read = listActiveTasks(db, one.conversationId)
    .some((task) => task.state !== "uncertain" && codingAgentOf(task)?.review !== undefined && copyOf(services, task.taskId) === copy);
  return read || followUpsIn(services, one.conversationId).some((other) => other.state === "waiting" && other.request.what === "review" &&
    copyOf(services, other.afterTaskId) === copy && whatStands(services, other.afterTaskId) === "go");
}

/**
 * Look at everything that waits, and start or hold what the work before it has decided. Safe to call at any time: it
 * reads what stands in the database, so it does the same after a restart as when the first one ends.
 */
export function releaseFollowUps(partial: PartialServices): void {
  const { conductor, projects, taskDispatch, codingAgents } = partial;
  const { db, nodeId, now } = conductor;
  if (!db.isOpen || projects === undefined || taskDispatch === undefined || codingAgents === undefined) return;
  const services: Services = { ...partial, projects, taskDispatch, codingAgents };
  for (const one of openTaskFollowUps(db, nodeId)) {
    if (beginningOn(db).has(one.taskId)) continue;
    // The node went down between making the task and writing that here. It is never made again.
    if (getTask(db, one.taskId) !== undefined) {
      moveTaskFollowUp(db, one.taskId, ["waiting", "held"], "started", instantSchema.parse(now()));
      continue;
    }
    if (one.state !== "waiting") continue;
    const stands = whatStands(services, one.afterTaskId);
    // With no room for it, or a node that is going down, it goes on waiting: it is looked at again when a run ends.
    if (stands === "wait" || (stands === "go" && (!taskDispatch.takesOneMore() || copyTaken(services, one)))) continue;
    if (stands === "go") void begin(services, one, false).catch(() => { process.stderr.write("Work that waited for an agent could not be started.\n"); });
    else hold(services, one, stands);
  }
}

type Begun = { ok: true; notice?: string } | { ok: false; why: string };

/** Start it now, once. `anyway` when the person said so although the first one did not succeed. */
async function begin(services: Services, one: TaskFollowUp, anyway: boolean): Promise<Begun> {
  const { conductor, codingAgents: host, runtime } = services;
  const { db, now } = conductor;
  const text = followUpTexts(ownerLocale(runtime));
  const open = beginningOn(db);
  if (host === undefined || open.has(one.taskId)) return { ok: false, why: text.closed };
  if (copyTaken(services, one)) return { ok: false, why: text.busy };
  open.set(one.taskId, one.request.what === "made" ? copyOf(services, one.afterTaskId) : undefined);
  try {
    const names = namesOf(services, host, one);
    const next = await inputFor(services, host, one, anyway);
    if (!db.isOpen) return { ok: false, why: text.closed };
    if ("nothing" in next) {
      if (moveTaskFollowUp(db, one.taskId, ["waiting", "held"], "dropped", instantSchema.parse(now()))) say(services, one, text.nothing(names));
      return { ok: false, why: text.nothing(names) };
    }
    const outcome = "why" in next ? next : await launch({
      services, host, conversationId: one.conversationId, messageId: one.request.work.messageId, owner: runtime.identity.ownerPrincipalId,
      signal: AbortSignal.timeout(60_000),
    }, { ...next, wanted: () => db.isOpen && ["waiting", "held"].includes(taskFollowUp(db, one.taskId)?.state ?? "") });
    if (!db.isOpen) return { ok: false, why: text.closed };
    // Made is made, also when the dispatcher then could not take it: its own report says that.
    if (getTask(db, one.taskId) !== undefined) {
      moveTaskFollowUp(db, one.taskId, ["waiting", "held"], "started", instantSchema.parse(now()));
      const notice = "notice" in outcome ? outcome.notice : undefined;
      // One the dispatcher did not take has not started, and its own report says so.
      if (!anyway && !("ok" in outcome && !outcome.ok)) say(services, one, [text.started(names), ...(notice === undefined ? [] : [notice])].join("\n\n"));
      return { ok: true, ...(notice === undefined ? {} : { notice }) };
    }
    const why = ("why" in outcome ? outcome.why : undefined) ?? text.closed;
    if (!anyway) hold(services, one, "not-started", why);
    return { ok: false, why };
  } finally {
    open.delete(one.taskId);
    // Something may wait for this one, and it can have been taken off instead of started.
    if (db.isOpen) setImmediate(() => { releaseFollowUps(services); });
  }
}

const say = (services: Services, { conversationId }: TaskFollowUp, text: string): void => {
  appendHostReply(services, { conversationId, text, at: instantSchema.parse(services.conductor.now()) });
};

function namesOf({ conductor: { db } }: Pick<Services, "conductor">, host: CodingAgentHost, one: TaskFollowUp): { first: string; agent: string } {
  const task = getTask(db, one.afterTaskId);
  const before = (task && codingAgentOf(task)?.runtimeId) ?? taskFollowUp(db, one.afterTaskId)?.request.work.runtimeId;
  return { first: before === undefined ? "" : nameOf(host, before), agent: nameOf(host, one.request.work.runtimeId) };
}

/** What the first one made: the last run in its copy, and whether that copy is still where it was. */
function whatWasMade(services: Services, afterTaskId: string): { task: TaskRecord; work: CodingAgentWork; run?: CodingAgentRunRecord; checkoutTaskId: string; here: boolean } | undefined {
  const { db } = services.conductor;
  const first = getTask(db, afterTaskId);
  const reads = first && codingAgentOf(first)?.review;
  // A reader made nothing of its own: what comes after it is about the changes it read.
  const task = reads === undefined ? first : getTask(db, reads.taskId);
  const work = task && codingAgentOf(task);
  const path = task?.resources?.[0]?.path;
  if (task === undefined || work === undefined || path === undefined) return undefined;
  const checkoutTaskId = work.continues?.checkoutTaskId ?? task.taskId;
  const run = lastCodingAgentRunIn(db, checkoutTaskId);
  const from: CodingAgentWork = { ...work, continues: { checkoutTaskId: taskIdSchema.parse(checkoutTaskId), taskId: taskIdSchema.parse(task.taskId), runId: runIdSchema.parse(run?.runId ?? "run_none"), how: "checkpoint" } };
  let here = false;
  try {
    here = run !== undefined && earlierCheckout(from, path, join(services.runtime.dataDir, "worktrees")) !== undefined;
  } catch {
    // A copy that cannot be looked at is not one to go on in.
  }
  return { task, work, ...(run === undefined ? {} : { run }), checkoutTaskId, here };
}

/** What it is started with, now that the first one has ended. */
async function inputFor(services: Services, host: CodingAgentHost, one: TaskFollowUp, anyway: boolean): Promise<LaunchInput | { why: string } | { nothing: true }> {
  const { request, conversationId } = one;
  const locale = ownerLocale(services.runtime);
  const text = followUpTexts(locale);
  const agent = host.agents.find(({ adapter }) => adapter.runtimeId === request.work.runtimeId);
  if (agent === undefined) return { why: agentTexts(locale).problem({ code: "coding-agent", problem: "not-installed", agent: request.work.runtimeId }) };
  const { head, pinnedBranch, posture, inputs } = request.work;
  const asked = { agent, path: request.path, taskId: taskIdSchema.parse(one.taskId), posture, ...(inputs === undefined ? {} : { inputs }) };
  if (request.what === "fresh") return { ...asked, goal: request.goal, head, pinnedBranch };

  const made = whatWasMade(services, one.afterTaskId);
  // Who did the work that was asked about, whoever was in its copy last.
  const author = made === undefined ? namesOf(services, host, one).first : nameOf(host, made.work.runtimeId);
  const base = made === undefined ? { head, pinnedBranch } : { head: made.work.head, pinnedBranch: made.work.pinnedBranch };
  if (request.what === "review") {
    const binding = made && agentRunBinding(services, made.task.taskId);
    const now = made && binding && await checkGitObservation(services, made.task.taskId, binding);
    if (made !== undefined && binding !== undefined && now !== undefined && now.status !== "unavailable") {
      if (isEmptyDiff({ kind: "file-diff", verdict: "verified", digest: now.digest, observedAt: now.observedAt, summary: "" })) return { nothing: true };
      return {
        ...asked, ...base, goal: [agentTexts(locale).reviewGoal(author, made.task.goal.slice(0, REVIEW_GOAL_CHARS)), request.goal].filter(Boolean).join("\n").slice(0, 4_000),
        review: { taskId: taskIdSchema.parse(made.task.taskId), runId: runIdSchema.parse(binding.runId), headSha: now.headSha, digest: now.digest },
      };
    }
    // Nothing was recorded of work that did not get to its end. The person can still have it read where it is.
    if (!anyway || made?.run === undefined || !made.here) return { why: text.unreadable(author) };
    return {
      ...asked, ...base, goal: [text.readLeft(author, made.task.goal.slice(0, 600)), request.goal].filter(Boolean).join("\n").slice(0, 4_000),
      continues: { ...continuing(made.checkoutTaskId, made.run), how: "checkpoint" },
    };
  }

  const reader = codingAgentOf(getTask(services.conductor.db, one.afterTaskId) ?? {})?.review !== undefined;
  const review = made !== undefined && (reader || request.withReview === true) ? await latestReview(services, conversationId, made.checkoutTaskId) : undefined;
  if (request.withReview === true && review === undefined && !anyway) return { why: text.noReview };
  const words = [request.goal, ...(review === undefined ? [] : [handedReview(review)])].join("\n");
  // The first one can have ended without ever having a copy, or it is gone. There is only the project to start from then.
  if (made?.run === undefined || !made.here) return { ...asked, ...base, goal: words.slice(0, 4_000) };
  const own = made.run.runtimeId === agent.adapter.runtimeId && made.run.nativeSessionId !== undefined;
  if (own) await agent.probe();
  const resumes = own && maySessionAct({ authority: "managed", features: agent.features(), action: "resume" });
  return {
    ...asked, ...base,
    goal: (resumes ? words : [text.before(author, made.task.goal.slice(0, 600)), words].join("\n")).slice(0, 4_000),
    continues: { ...continuing(made.checkoutTaskId, made.run), how: resumes ? "resume" : "checkpoint" },
  };
}

const continuing = (checkoutTaskId: string, run: CodingAgentRunRecord) => ({
  checkoutTaskId: taskIdSchema.parse(checkoutTaskId), taskId: taskIdSchema.parse(run.taskId), runId: runIdSchema.parse(run.runId),
});

const START = "start";
const LEAVE = "leave";
const questionFor = (one: Pick<TaskFollowUp, "taskId">, at: string): string =>
  `${FOLLOW_UP_QUESTION}${one.taskId.slice(CODING_AGENT_TASK_PREFIX.length)}_${Date.parse(at).toString(36)}`;
const askedAbout = (questionId: string): string => CODING_AGENT_TASK_PREFIX + questionId.slice(FOLLOW_UP_QUESTION.length).split("_")[0]!;

/** Say why it does not start, with one press that starts it anyway. Nothing runs, and nothing waits on a clock. */
function hold(services: Services, one: TaskFollowUp, because: HeldBecause, why?: string): void {
  const { conductor, codingAgents: host, runtime } = services;
  const { db } = conductor;
  const at = instantSchema.parse(conductor.now());
  if (host === undefined || !moveTaskFollowUp(db, one.taskId, ["waiting"], "held", at, because)) return;
  const text = followUpTexts(ownerLocale(runtime));
  const names = namesOf(services, host, one);
  const content = text.held({ ...names, because, goal: quotedGoal(titleOf(services, host, one)), ...(why === undefined ? {} : { why }) });
  const made = whatWasMade(services, one.afterTaskId);
  const said: MessageBlock = { type: "text", format: "plain", content, streaming: false };
  // Without a copy there is nothing a reader could be given, whatever the person says.
  if (one.request.what === "review" && made?.here !== true) {
    moveTaskFollowUp(db, one.taskId, ["held"], "dropped", at, because);
    appendHostReply(services, { conversationId: one.conversationId, text: `${content} ${text.nothingLeft}`, at });
    return;
  }
  const question = text.anyway({ ...names, from: one.request.what !== "fresh" && made?.here === true ? "left" : "fresh" });
  const built = buildQuestionCard(conductor, {
    question, kind: "single-choice", voicePrompt: question,
    options: [{ id: START, label: text.start(names.agent) }, { id: LEAVE, label: text.leave }],
  });
  const { expiresAt: _never, ...card } = built.ok ? built.card : { expiresAt: undefined };
  appendHostReply(services, {
    conversationId: one.conversationId, at,
    blocks: [said, ...("type" in card ? [{ ...card, questionId: questionFor(one, at) } satisfies MessageBlock] : [])],
  });
}

export type FollowUpAnswer = { ok: true; note: string } | { ok: false; code: string; message: string };

/** The person's own press, or their own words by way of Clark: start what was held, or take it off. */
export async function answerFollowUp(partial: PartialServices, deps: InteractionDeps, input: {
  questionId: string; principal: { principalId: string; nodeId: string }; origin?: TurnOrigin;
  optionIds?: unknown; text?: unknown; confirmed?: unknown; viaVoice?: boolean;
}): Promise<FollowUpAnswer> {
  const { runtime, conductor, projects } = partial;
  const { db } = conductor;
  const text = followUpTexts(ownerLocale(runtime));
  const { questionId, principal, optionIds } = input;
  const choice: unknown = Array.isArray(optionIds) && optionIds.length === 1 ? optionIds[0] : undefined;
  if (principal.principalId !== runtime.identity.ownerPrincipalId || principal.nodeId !== runtime.identity.nodeId || input.origin !== "person" ||
      (choice !== START && choice !== LEAVE) || input.text !== undefined || input.confirmed !== undefined) {
    return { ok: false, code: "INVALID_ANSWER", message: text.chooseOne };
  }
  const one = taskFollowUp(db, askedAbout(questionId));
  const waiting = pendingForConversation(deps).some((question) => question.questionId === questionId);
  if (!waiting) return { ok: false, code: "QUESTION_CLOSED", message: text.closed };
  if (one?.state !== "held" || one.conversationId !== deps.conversationId || projects === undefined) {
    cancelQuestion(deps, questionId, text.closed);
    return { ok: false, code: "QUESTION_CLOSED", message: text.closed };
  }
  const services: Services = { ...partial, projects };
  const { agent } = partial.codingAgents === undefined ? { agent: "" } : namesOf(services, partial.codingAgents, one);
  let note: string;
  if (choice === LEAVE) {
    if (!moveTaskFollowUp(db, one.taskId, ["held"], "dropped", instantSchema.parse(conductor.now()))) return { ok: false, code: "QUESTION_CLOSED", message: text.closed };
    note = text.left(agent);
    setImmediate(() => { releaseFollowUps(services); });
  } else {
    const begun = await begin(services, one, true);
    // It stays held, and its question open: what kept it from starting can be put right and the press made again.
    if (!begun.ok) return { ok: false, code: "NOT_STARTED", message: begun.why };
    note = [text.startedAnyway(agent), ...(begun.notice === undefined ? [] : [begun.notice])].join("\n\n");
  }
  const said: MessageBlock = { type: "text", format: "plain", content: note, streaming: false };
  const answered = answerQuestion({ ...deps, append: ({ at, blocks }) => { deps.append({ at, blocks: [said, ...blocks] }); } }, questionId, {
    optionIds: [choice], viaVoice: input.viaVoice === true,
  });
  if (!answered.ok) deps.append({ at: deps.now(), blocks: [said] });
  return { ok: true, note };
}

/** What waits or was held in one conversation, oldest first. */
export function followUpsIn(services: Pick<Services, "conductor">, conversationId: string): TaskFollowUp[] {
  const { db, nodeId } = services.conductor;
  return openTaskFollowUps(db, nodeId).filter((one) => one.conversationId === conversationId);
}

/** The same answer the card takes, when the person says it to Clark instead of pressing. */
export async function startHeldAnyway(services: Services, conversationId: string, one: TaskFollowUp): Promise<FollowUpAnswer> {
  const deps = interactionDepsFor(services, conversationId);
  const { ownerPrincipalId: principalId, nodeId } = services.runtime.identity;
  const open = pendingForConversation(deps).findLast(({ questionId }) => questionId.startsWith(FOLLOW_UP_QUESTION) && askedAbout(questionId) === one.taskId);
  if (open !== undefined) {
    return answerFollowUp(services, deps, { questionId: open.questionId, principal: { principalId, nodeId }, origin: "person", optionIds: [START] });
  }
  // The card is further back than questions are read. What it asks still stands.
  const begun = await begin(services, one, true);
  const text = followUpTexts(ownerLocale(services.runtime));
  if (!begun.ok) return { ok: false, code: "NOT_STARTED", message: begun.why };
  const note = text.startedAnyway(services.codingAgents === undefined ? "" : namesOf(services, services.codingAgents, one).agent);
  say(services, one, note);
  return { ok: true, note };
}

/** Waiting work in the list of what is at work, where it is seen and stopped like everything else. */
export function followUpWorkSource(services: PartialServices): WorkSource {
  const { conductor } = services;
  const { db, nodeId, now } = conductor;
  return {
    kind: "task",
    list: () => (db.isOpen ? openTaskFollowUps(db, nodeId) : []).flatMap((one): WorkView[] => {
      if (one.state !== "waiting" || getTask(db, one.taskId) !== undefined || services.codingAgents === undefined) return [];
      const { first, agent } = namesOf(services as Services, services.codingAgents, one);
      return [{
        workId: one.taskId, kind: "task", title: titleOf(services as Services, services.codingAgents, one).slice(0, 200), state: "queued",
        agent, waitsFor: first, conversationId: one.conversationId, startedAt: one.createdAt,
      }];
    }),
    cancel(taskId) {
      const one = taskFollowUp(db, taskId);
      if (one === undefined || !moveTaskFollowUp(db, taskId, ["waiting"], "dropped", instantSchema.parse(now()))) return false;
      if (services.codingAgents !== undefined) {
        appendHostReply(services, {
          conversationId: one.conversationId, at: instantSchema.parse(now()),
          text: followUpTexts(ownerLocale(services.runtime)).dropped(namesOf(services as Services, services.codingAgents, one)),
        });
      }
      setImmediate(() => { releaseFollowUps(services); });
      return "stopped";
    },
  };
}
