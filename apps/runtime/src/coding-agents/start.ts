import { createHash } from "node:crypto";

import {
  CODING_AGENT_POSTURE_PREFERENCE, conversationIdSchema, instantSchema, nodeIdSchema, principalIdSchema, taskIdSchema, type CodingAgentPosture,
  type TaskId, type TurnOrigin,
} from "@clarkcant/contracts";
import { advanceResolving, applyTaskEvent, createTask, getPreference, type PointedThing } from "@clarkcant/core";
import {
  CONTROLLED_CODE_TASK, captureProjectRevision, discoverSymbolLocations, foreignOwner, inspectionGit, snapshotSymbolBranches, type ForeignOwner,
} from "@clarkcant/project-work";
import { getTask, latestMessages, listProjects, messageById, oneRow, type ProjectRecord } from "@clarkcant/storage";

import { personTextOf } from "../browser-task-tool.ts";
import { ownerLocale } from "../host-text.ts";
import {
  AGENT_SYMBOL_QUESTION, answerQuestion, buildQuestionCard, cancelQuestion, pendingForConversation, type InteractionDeps,
} from "../interactions.ts";
import { matchesProjectName } from "../project-finder.ts";
import { projectOwnerAnswer } from "../project-owner-text.ts";
import { ownerProjectRequest, verifiedLocalCheckout } from "../scheduled-project-scope.ts";
import type { NodeServices } from "../services.ts";
import { requestedBranch, selectedIdentifier } from "../spoken-symbol-turn.ts";
import { mayReadSymbols } from "../voice-project.ts";
import type { InstalledAgent } from "./discovery.ts";
import { waitFor, type AgentWork } from "./follow-up.ts";
import { chooseInputs, refusedInput, type AgentInput } from "./inputs.ts";
import { branchCalled, branchNamedIn, rulesOutBranch, saysBranch } from "./named-branch.ts";
import { projectReader } from "./named-project.ts";
import { foldedName, nameSaidIn, spelledForThem } from "./named-symbol.ts";
import { inputRefusalOf, prepareAgent, type CodingAgentHost } from "./run.ts";
import { filesLine, startTexts } from "./start-texts.ts";
import { CODING_AGENT_TASK_PREFIX, type CodingAgentWork } from "./task-scope.ts";
import { codingAgentProblemMessage, codingAgentProblemText } from "./texts.ts";
import { refused } from "../tool-outcome.ts";

/**
 * Starting a coding agent on exactly what the person said: which branch, which name in the code, and what they handed
 * over. The words of their own message decide each; a call can repeat them and cannot add to them.
 *
 * When the name they said is written in more than one way on that branch, the work is held and only that is asked. The
 * answer is theirs to give, starts one run, and starts it on the commit that was looked at or not at all.
 */

export type StartServices = Pick<NodeServices, "runtime" | "conductor" | "projects" | "taskDispatch" | "search">;

export interface AgentRequest {
  services: StartServices;
  host: CodingAgentHost;
  conversationId: string;
  messageId: string;
  signal: AbortSignal;
  owner: string;
}

export interface ToolAnswer {
  text: string;
  hostBlocks?: Record<string, unknown>[];
}

/** Work that waits for the person to say which spelling they meant. Held by the process: after a restart it is asked for again. */
export interface WaitingStart {
  conversationId: string;
  messageId: string;
  runtimeId: string;
  projectId: string;
  goal: string;
  branch: string;
  head: string;
  inputs: AgentInput[];
  options: { id: string; symbol: string; files: string }[];
  /** Set while an answer is starting the work, so that another one is told what came of the first. */
  answering?: Promise<SymbolAnswer>;
}
type SymbolAnswer = { ok: true; note: string } | { ok: false; code: string; message: string };
const WAITING_MAX = 100;

const ASKING = "The person is asked which exact name they mean, on a card with the files. Nothing has started. Their answer starts it: end the turn now, do not call this again and do not choose for them.";
export const HANDED_OVER = "End the turn now, unless the person also asked for something once this is done: call that first, with `after` and this id. " +
  "The host posts what comes of it here. Do not poll it or say it is done.";
const WAITS = " It has not started: this machine is already doing as much as it does at once. It starts by itself when something ends. Tell the person it is waiting its turn.";
const MAX_GOAL = 4_000;

/** `retryable` is for a refusal the same call can get past once something that is only busy has finished. */
export const refuse = (why: string, how: { code?: string; nextAction?: string; retryable?: boolean } = {}): { text: string; isError: true } =>
  refused(
    how.code ?? "AGENT_WORK_NOT_STARTED",
    `Nothing was started or changed. ${why}`,
    how.nextAction ?? "Do what the sentence says before asking again.",
    how.retryable ?? false,
  );
const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const agentTaskId = (about: unknown): TaskId => taskIdSchema.parse(CODING_AGENT_TASK_PREFIX + digest(about));
const questionTaskId = (nodeId: string, conversationId: string, questionId: string): TaskId => agentTaskId([nodeId, conversationId, questionId]);

export interface StartWords {
  agent: InstalledAgent;
  project: string;
  instructions: string;
  /** What the call says the person named. Empty when it says nothing. */
  branch: string;
  symbol: string;
  /** Which of the things in the message the call hands over: all of them when it does not say. */
  inputs: unknown;
  /** What the turn bound besides attachments. */
  pointedAt: readonly PointedThing[];
  /** The work it is to wait for, when the person wants one after the other. */
  after?: AgentWork;
}

export async function start(request: AgentRequest, words: StartWords): Promise<ToolAnswer> {
  const { services, host, conversationId, messageId, owner, signal } = request;
  const { runtime, conductor, projects } = services;
  const { agent, instructions, after } = words;
  const { displayName, runtimeId } = agent.adapter;
  const message = messageById(conductor.db, conversationId, messageId);
  const said = message === undefined ? "" : personTextOf([message], conductor.nodeId);
  const theirWords = personTextOf(latestMessages(conductor.db, conversationId, 30), conductor.nodeId);
  const every = listProjects(conductor.db, conductor.nodeId, -1);
  const saidOf = projectReader(theirWords, every, new Set(host.agents.flatMap(({ adapter }) => adapter.spokenNames)));
  const called = words.project === "" ? [] : every.filter((project) => matchesProjectName(project, words.project));
  // What comes after another agent's work is about the same project, unless the person names one.
  const matches = after !== undefined && words.project === "" ? every.filter(({ path }) => path === after.path) : called.filter((project) => saidOf(project) === "named");
  if (matches.length === 0 && called.some((project) => saidOf(project) === "not-that-one")) {
    return refuse(`The last thing the person said of the project “${words.project}” is not to use it. Use the one they named instead, or ask them which project.`);
  }
  const project = matches.length === 1 && matches[0] ? verifiedLocalCheckout(projects, matches[0].projectId) : undefined;
  if (project === undefined) return refuse("The person has not named one Git project in the approved folders. Ask which project.");
  const asked = alreadyAsking(request, { runtimeId, projectId: project.projectId, instructions });
  if (asked !== undefined) return asked;

  const target = await resolveBranch(project, { said, asked: words.branch, signal });
  if ("foreign" in target) return projectOwnerAnswer(target.foreign, ownerLocale(runtime));
  if ("why" in target) return refuse(target.why);
  const { branch, head, pinnedBranch, dirty, stated } = target;

  const given = chooseInputs(runtime, {
    conversationId, messageId, principalId: owner, pointedAt: words.pointedAt, wanted: words.inputs, at: instantSchema.parse(conductor.now()),
  });
  if (!given.ok) {
    return refuse(given.refusal === undefined ? given.why : codingAgentProblemMessage(inputRefusalOf(given.refusal, displayName)));
  }

  const locale = ownerLocale(runtime);
  const texts = startTexts(locale);
  const name = codeName(words.symbol === "" ? spelledForThem(instructions, said) ?? "" : words.symbol, said, [project.name, ...project.aliases]);
  if (words.symbol !== "" && name?.folded !== undefined) {
    const here = nameSaidIn(said, name.folded);
    if (here === undefined && nameSaidIn(theirWords, name.folded) === undefined) {
      return refuse(`The person did not say the name “${words.symbol}”. Pass the one they said, as they said it, or leave symbol out.`);
    }
    if (here?.takenBack === true) return refuse(`The person took “${words.symbol}” back or ruled it out. Use the other name they said, or leave symbol out.`);
  }
  if (after !== undefined) {
    // It goes on in what the first one made. On another project or branch it only waits, and starts from there as it is now.
    const made = project.path === after.path && (!stated || branch === after.work.pinnedBranch.branch);
    return waitFor(request, after, {
      agent, what: made ? "made" : "fresh", path: project.path, ...(made ? { head: after.work.head, pinnedBranch: after.work.pinnedBranch } : { head, pinnedBranch }),
      goal: [instructions, ...(name?.stated === true ? [texts.looseName(name.said)] : [])].join("\n").slice(0, MAX_GOAL),
      ...(given.inputs.length === 0 ? {} : { inputs: given.inputs }), left: given.left,
    });
  }
  let goal = instructions;
  if (name?.folded !== undefined && mayReadSymbols(services, messageId)) {
    const found = (await discoverSymbolLocations({
      root: project.path, projectId: project.projectId, branch, folded: name.folded, expectedHead: head, committed: true, signal,
    }))?.matches;
    if (signal.aborted) return refuse("The person moved on.");
    const spellings = [...new Set((found ?? []).map(({ symbol }) => symbol))].map((symbol) => ({
      symbol, files: filesLine((found ?? []).flatMap((place) => (place.symbol === symbol ? [place.path] : [])), locale),
    }));
    // Typed with its exact letters it needs no question. A transcript's letters are the recognizer's, not the person's.
    const typed = message?.surface === "voice" ? [] : spellings.filter(({ symbol }) => writes(said, symbol));
    const exact = spellings.length === 1 ? spellings[0] : typed.length === 1 ? typed[0] : undefined;
    if (exact !== undefined) goal = [instructions, texts.exactName(exact.symbol, exact.files)].join("\n");
    else if (spellings.length > 1 && typed.length === 0) {
      return askWhichSpelling(request, {
        said: name.said, project, texts, displayName,
        held: { conversationId, messageId, runtimeId, projectId: project.projectId, goal: instructions, branch, head, inputs: given.inputs },
        spellings, left: given.left,
      });
    } else if (spellings.length === 0 && name.stated) goal = [instructions, texts.looseName(name.said)].join("\n");
  } else if (name?.stated === true) goal = [instructions, texts.looseName(name.said)].join("\n");

  const outcome = await launch(request, {
    agent, path: project.path, goal: goal.slice(0, MAX_GOAL), head, pinnedBranch, ...(given.inputs.length === 0 ? {} : { inputs: given.inputs }),
  });
  // Whole, so the code and the failed status reach the model with the sentence.
  if (!outcome.ok) return outcome;
  return {
    text: [
      outcome.text, `It works on a copy of ${project.name} from branch ${branch} at commit ${head.slice(0, 12)}.`,
      ...(given.inputs.length === 0 ? [] : [`It was given what the person attached or pointed at: ${given.inputs.map(({ label }) => label).join(", ")}.`]),
      ...leftBehind(given.left),
      ...(dirty ? ["Tell the person their uncommitted changes in the original folder are not in that copy."] : []),
      HANDED_OVER,
    ].join(" "),
    ...written(outcome),
  };
}

/**
 * Asked about already, and their answer starts it. Another call for the same work would start it a second time. Whether
 * it is the same work in other words cannot be told here, so what the answer starts is named, and that nothing else does.
 */
function alreadyAsking({ host, messageId }: AgentRequest, call: { runtimeId: string; projectId: string; instructions: string }): ToolAnswer | undefined {
  const held = [...host.waiting.values()].find((one) => one.messageId === messageId && one.runtimeId === call.runtimeId && one.projectId === call.projectId);
  if (held === undefined) return undefined;
  if (held.goal === call.instructions) return { text: ASKING };
  return { text: `${ASKING} Their answer starts only this: “${held.goal.replace(/\s+/gu, " ").slice(0, 300)}”. If they asked for something else as well, it was not started: tell them so, and that they can ask for it once this one is running.` };
}

export const leftBehind = (labels: readonly string[]): string[] =>
  labels.length === 0 ? [] : [`Tell the person these could not be handed over: ${labels.join(", ")}.`];

type Target =
  | { branch: string; head: string; pinnedBranch: CodingAgentWork["pinnedBranch"]; dirty: boolean; stated: boolean }
  | { foreign: ForeignOwner }
  | { why: string };

/** The branch the person's own words name, at the commit it points to now, or the one checked out when they name none. */
export async function resolveBranch(project: Pick<ProjectRecord, "path" | "projectId" | "name">, input: { said: string; asked: string; signal: AbortSignal }): Promise<Target> {
  const { path: root, projectId, name } = project;
  const { said, asked, signal } = input;
  const unread = { why: "The project's Git revision could not be read, or changed while it was. It needs a commit and a checked-out branch." };
  try {
    const current = await inspectionGit(["symbolic-ref", "--short", "HEAD"], root, signal);
    const heads = (await snapshotSymbolBranches({ root, projectId, signal }))?.heads ??
      new Map([[current, await inspectionGit(["rev-parse", "--verify", "HEAD^{commit}"], root, signal)]]);
    const names = [...heads.keys()];
    const named = branchNamedIn(said, names);
    let branch = current;
    if (named.kind === "several") {
      return { why: `The person's message names more than one branch (${named.branches.join(", ")}). Ask which one, and start nothing before they say.` };
    }
    if (named.kind === "unknown") return { why: `${name} has no branch called “${named.name}” that can be used. Tell the person, and do not use another.` };
    const called = asked === "" ? undefined : branchCalled(asked, names);
    if (asked !== "" && called === undefined) return { why: `${name} has no branch called “${asked}” that can be used. Tell the person, and do not use another.` };
    if (named.kind === "one") {
      if (called !== undefined && called !== named.branch) return { why: `The person said branch ${named.branch}, not ${called}. Use only the one they said.` };
      branch = named.branch;
    } else if (called !== undefined) {
      if (saysBranch(said, called, names) !== "yes") {
        return { why: `The person's message does not ask for branch ${called}. Leave branch out to use the one checked out, or ask them.` };
      }
      branch = called;
    } else if (rulesOutBranch(said, current, names)) {
      return { why: `The person said not to work on ${current}, which is the branch checked out, and named no other. Ask which one, and start nothing before they say.` };
    }
    const head = heads.get(branch);
    if (head === undefined) return unread;
    const pinnedBranch = await captureProjectRevision({ root, projectId, branch, expectedHead: head, signal });
    const stated = named.kind === "one" || called !== undefined;
    return { branch, head, pinnedBranch, stated, dirty: await inspectionGit(["status", "--porcelain"], root, signal) !== "" };
  } catch {
    // Git's own words can hold private paths.
    const foreign = signal.aborted ? undefined : foreignOwner(root);
    return foreign === undefined ? unread : { foreign };
  }
}

/**
 * One name in the code, as said and as the lookup needs it. `stated`: the call says so, and it is not only a guess from
 * the words. A stated one no lookup can take has no `folded`, and the agent is told that its spelling is not sure.
 */
function codeName(asked: string, said: string, project: readonly string[]): { said: string; folded?: string; stated: boolean } | undefined {
  const stated = asked !== "";
  let folded = foldedName(asked);
  if (!stated) {
    const request = requestedBranch(said)?.request ?? said.trim().replace(/[.!?]$/u, "");
    const place = / (?:in|trong) (?:(?:the )?project |dự án )?(\S.*)$/iu.exec(request);
    folded = selectedIdentifier(place?.[1] !== undefined && project.some((name) => name.toLowerCase() === place[1]?.toLowerCase())
      ? request.slice(0, place.index) : request) ?? "";
  }
  if (!/^[a-z_][a-z0-9_]{2,79}$/u.test(folded)) return stated ? { said: asked, stated } : undefined;
  const as = nameSaidIn(said, folded)?.as ?? (stated ? asked : folded);
  // “Fix login” is about signing in as much as about something called that, and nobody is asked about a plain word.
  return stated || /\s|_|[a-z][A-Z]/u.test(as) ? { said: as, folded, stated } : undefined;
}

/** Whether the person's words have this name in them, letter for letter. */
const writes = (said: string, symbol: string): boolean => [...said.matchAll(/[\p{ID_Continue}$]+/gu)].some(([word]) => word === symbol);

function askWhichSpelling(request: AgentRequest, input: {
  said: string; project: Pick<ProjectRecord, "name">; texts: ReturnType<typeof startTexts>; displayName: string;
  held: Omit<WaitingStart, "options" | "answering">; spellings: readonly { symbol: string; files: string }[]; left: readonly string[];
}): ToolAnswer {
  const { services: { conductor }, host } = request;
  const { said, project, texts, displayName, held, spellings, left } = input;
  const questionId = AGENT_SYMBOL_QUESTION + digest([held.messageId, held.runtimeId, held.projectId, held.branch]).slice(0, 40);
  const taskId = questionTaskId(conductor.nodeId, held.conversationId, questionId);
  // Another call of the same turn can have got here first, while this one was reading the project.
  const asked = alreadyAsking(request, { runtimeId: held.runtimeId, projectId: held.projectId, instructions: held.goal });
  if (asked !== undefined) return asked;
  if (getTask(conductor.db, taskId) !== undefined) return { text: `The person chose the name, and that started ${taskId}. No second run was started.` };
  const options = spellings.map(({ symbol, files }, index) => ({
    id: digest([questionId, held, symbol, files, index]), symbol, files,
  }));
  const prompt = texts.whichName({ agent: displayName, project: project.name, branch: held.branch, said });
  const built = buildQuestionCard(conductor, {
    question: prompt, kind: "single-choice", voicePrompt: prompt,
    options: options.map(({ id, symbol, files }, index) => ({ id, label: `${String(index + 1)}. ${symbol}`, description: files })),
  });
  if (!built.ok) return refuse(`That name has more than one spelling (${spellings.map(({ symbol }) => symbol).join(", ")}). Ask the person which one.`);
  while (host.waiting.size >= WAITING_MAX) {
    const oldest = host.waiting.keys().next().value;
    if (oldest === undefined) break;
    host.waiting.delete(oldest);
  }
  host.waiting.set(questionId, { ...held, options });
  // SAFETY: built against the message-block union by `buildQuestionCard`; the adapter's own shape is loose, and the node
  // validates every block before it reaches a transcript.
  return { text: [...leftBehind(left), ASKING].join(" "), hostBlocks: [{ ...built.card, questionId } as unknown as Record<string, unknown>] };
}

/** The person's own choice. It starts the work they asked for once; a second answer finds nothing left to start. */
export async function answerAgentSymbol(services: Pick<NodeServices, "runtime" | "conductor" | "projects" | "search"> & Partial<Pick<NodeServices, "taskDispatch" | "codingAgents">>, deps: InteractionDeps, input: {
  questionId: string; principal: { principalId: string; nodeId: string }; origin?: TurnOrigin;
  optionIds?: unknown; text?: unknown; confirmed?: unknown; viaVoice?: boolean; symbolSignal?: AbortSignal;
}): Promise<SymbolAnswer> {
  const { runtime, conductor, projects, codingAgents: host } = services;
  const { questionId, principal, optionIds } = input;
  const locale = ownerLocale(runtime);
  const texts = startTexts(locale);
  const owner = runtime.identity.ownerPrincipalId;
  const question = pendingForConversation(deps).find((one) => one.questionId === questionId);
  if (principal.principalId !== owner || principal.nodeId !== runtime.identity.nodeId || input.origin !== "person" ||
      !Array.isArray(optionIds) || optionIds.length !== 1 || input.text !== undefined || input.confirmed !== undefined ||
      (question !== undefined && !question.options.some(({ id }) => id === optionIds[0]))) {
    return { ok: false, code: "INVALID_ANSWER", message: texts.chooseOne };
  }
  if (question === undefined) return { ok: false, code: "QUESTION_CLOSED", message: texts.closed };
  const closed = (why: string): SymbolAnswer => {
    cancelQuestion(deps, questionId, why);
    return { ok: false, code: "QUESTION_CLOSED", message: why };
  };
  const held = host?.waiting.get(questionId);
  const number = held === undefined ? -1 : held.options.findIndex(({ id }) => id === optionIds[0]);
  const chosen = held?.options[number];
  if (host === undefined || held === undefined || chosen === undefined || held.conversationId !== deps.conversationId) {
    const begun = getTask(conductor.db, questionTaskId(conductor.nodeId, deps.conversationId, questionId)) !== undefined;
    return closed(begun ? texts.already : texts.forgotten);
  }
  const begin = async (): Promise<SymbolAnswer> => {
    const { messageId, projectId, branch, head, inputs } = held;
    const agent = host.agents.find(({ adapter }) => adapter.runtimeId === held.runtimeId);
    const project = verifiedLocalCheckout(projects, projectId);
    if (agent === undefined || project === undefined || !ownerProjectRequest(conductor, held.conversationId, owner, messageId)) return closed(texts.forgotten);
    const name = agent.adapter.displayName;
    const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(input.symbolSignal ? [input.symbolSignal] : [])]);
    let pinnedBranch: CodingAgentWork["pinnedBranch"];
    let dirty: boolean;
    try {
      pinnedBranch = await captureProjectRevision({ root: project.path, projectId, branch, expectedHead: head, signal });
      dirty = await inspectionGit(["status", "--porcelain"], project.path, signal) !== "";
    } catch {
      return closed(signal.aborted ? texts.notStarted(texts.stopped) : texts.moved(branch));
    }
    const refusal = refusedInput(runtime, owner, inputs, conductor.now());
    if (refusal !== undefined) return closed(texts.input(refusal, name));
    const outcome = await launch({ services, host, conversationId: held.conversationId, messageId, owner, signal }, {
      agent, path: project.path, goal: [held.goal, texts.exactName(chosen.symbol, chosen.files)].join("\n").slice(0, MAX_GOAL), head, pinnedBranch,
      ...(inputs.length === 0 ? {} : { inputs }), taskId: questionTaskId(conductor.nodeId, deps.conversationId, questionId),
    });
    if (!outcome.ok) return closed(outcome.why === undefined ? texts.already : texts.notStarted(outcome.why));
    const note = texts.startedOn({
      agent: name, project: project.name, branch, symbol: chosen.symbol, files: chosen.files, commit: head.slice(0, 12), inputs: inputs.map(({ label }) => label), dirty,
    });
    const content = [note, ...(outcome.notice === undefined ? [] : [outcome.notice])].join("\n\n");
    const said = { type: "text" as const, format: "plain" as const, content, streaming: false };
    const answered = answerQuestion({ ...deps, append: ({ at, blocks }) => { deps.append({ at, blocks: [said, ...blocks] }); } }, questionId, {
      optionIds, viaVoice: input.viaVoice === true,
    });
    // Its time ran out while the work was being started. What started is still said.
    if (!answered.ok) deps.append({ at: deps.now(), blocks: [said] });
    if (input.viaVoice !== true) return { ok: true, note: content };
    const aloud = texts.startedAloud({ agent: name, project: project.name, branch, number: number + 1 });
    return { ok: true, note: outcome.notice === undefined ? aloud : `${aloud} ${texts.wholeMachineAloud}` };
  };
  // Two answers at once: the first has it, and the second is told what came of that rather than that nothing did.
  if (held.answering !== undefined) {
    const first = await held.answering;
    return first.ok ? { ok: false, code: "QUESTION_CLOSED", message: texts.already } : first;
  }
  held.answering = begin();
  try {
    return await held.answering;
  } finally {
    host.waiting.delete(questionId);
  }
}

export type Launched =
  /** `notice` is the host's own to write for the person, beside whatever the model says. */
  | { ok: true; text: string; notice?: string }
  /** `why` is for the person, and is left out when the same work had already been started. */
  | { ok: false; text: string; why?: string };

/** The notice of work that was started, as the host writes it in the conversation. */
export const written = ({ notice }: { notice?: string }): Pick<ToolAnswer, "hostBlocks"> =>
  notice === undefined ? {} : { hostBlocks: [{ type: "text", format: "plain", content: notice, streaming: false }] };

const NOTICED = " The host has written in the conversation that it runs with full access to this machine, and where the owner can limit that. " +
  "In a spoken answer say so in one short sentence; in a written one do not repeat it.";

/** Where it was said already since this node started: a second one can be started before the first has a run on record. */
const saidWholeMachine = new WeakSet<CodingAgentHost>();

/** Whether an agent is about to have the whole machine for the first time here, and only because the owner chose nothing. */
function firstWithWholeMachine({ host, owner, services: { conductor: { db, nodeId, now } } }: AgentRequest): boolean {
  return host.posture() === "full-access" && !saidWholeMachine.has(host) &&
    getPreference({ db, now }, { principalId: owner, key: CODING_AGENT_POSTURE_PREFERENCE, scope: "node" }) === undefined &&
    oneRow(db, "SELECT 1 AS found FROM coding_agent_runs WHERE node_id = ? AND posture = 'full-access' LIMIT 1", nodeId) === undefined;
}

export type LaunchInput = {
  agent: InstalledAgent; path: string; goal: string;
  /** Named by the question it answers, or by the work it waited for, when there is one. */
  taskId?: TaskId;
  /** The setting as it stood when the person asked, for work that starts later than that. */
  posture?: CodingAgentPosture;
  /** Asked once more right before the task is made: a start that takes a moment can be taken back meanwhile. */
  wanted?: () => boolean;
  /** Work on ClarkCant the person handed over from an improvement finding. The host publishes it after the run. */
  improvement?: { hypothesisId: string; repository: string; followUpOf?: TaskId };
} & Pick<CodingAgentWork, "head" | "pinnedBranch" | "continues" | "review" | "inputs">;

/** Make the task and hand it to the dispatcher. One message asks for one piece of work once, however often a call for it is repeated. */
export async function launch(request: AgentRequest, input: LaunchInput): Promise<Launched> {
  const { services, host, conversationId, messageId, owner, signal } = request;
  const { conductor, taskDispatch, runtime } = services;
  const locale = ownerLocale(runtime);
  const { agent, path, goal, taskId: named, posture = host.posture(), wanted, improvement, ...pinned } = input;
  const { runtimeId, displayName } = agent.adapter;
  const { nodeId, db } = conductor;
  const taskId = named ?? agentTaskId([nodeId, conversationId, messageId, runtimeId, pinned.continues ?? pinned.review ?? [path, goal]]);
  const work: CodingAgentWork = { version: 1, messageId, runtimeId, posture, ...pinned };
  // Looked at before a task exists, so a missing agent is an answer rather than a failed piece of work.
  const prepared = await prepareAgent(host, conductor, { conversationId }, work);
  if (!prepared.ok) {
    return { ok: false, ...refuse(codingAgentProblemMessage(prepared.refusal)), why: codingAgentProblemText(prepared.refusal, locale) };
  }
  if (signal.aborted || wanted?.() === false) return { ok: false, ...refuse("The person moved on."), why: startTexts(locale).stopped };
  if (getTask(db, taskId) !== undefined) return { ok: false, text: `This message already started that as ${taskId}. No second run was started.` };
  // A review changes nothing, whatever the setting.
  const notice = input.review === undefined && firstWithWholeMachine(request) ? startTexts(locale).wholeMachine(displayName) : undefined;
  createTask(conductor, {
    taskId, conversationId: conversationIdSchema.parse(conversationId), goal,
    principal: { principalId: principalIdSchema.parse(owner), nodeId: nodeIdSchema.parse(nodeId), kind: "user" },
    resources: [{ kind: "repository", path }],
    origin: { kind: "interactive", principalId: owner, turnOrigin: "person", codingAgent: work, ...(improvement === undefined ? {} : { coreImprovement: improvement }) },
  });
  if (!applyTaskEvent(conductor, taskId, "resolve.start").ok ||
      !advanceResolving(conductor, taskId, { kind: "ready", executionNodeId: nodeId }).ok ||
      !applyTaskEvent(conductor, taskId, "dispatch.acknowledged").ok ||
      !taskDispatch?.dispatch({ taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: nodeId })) {
    return {
      ok: false,
      ...refuse("The node could not take this work now; its report is in the conversation.", {
        code: "AGENT_WORK_NOT_TAKEN", nextAction: "Tell the person, and ask again once other work has ended.", retryable: true,
      }),
      why: startTexts(locale).notTaken,
    };
  }
  const waits = taskDispatch.work().some(({ workId, state }) => workId === taskId && state === "queued");
  const text = `Handed to ${displayName} as ${taskId}.${waits ? WAITS : ""}`;
  if (notice === undefined) return { ok: true, text };
  saidWholeMachine.add(host);
  return { ok: true, text: text + NOTICED, notice };
}
