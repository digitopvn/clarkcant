import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import {
  type AppIntentLocale,
  type CapabilityRef,
  type ConversationId,
  type DataClass,
  type DelegationBrief,
  type EffectCategory,
  type Instant,
  type MeshInput,
  type MeshTaskRequest,
  type PeerReadiness,
  type PeerReadinessRequest,
  type RouteCost,
  type RouteDecision,
  type RouteRejectionCode,
  type RunRecord,
  type TaskRecord,
  type TaskResource,
  DELEGATED_ARTIFACTS_MAX_TOTAL_BYTES,
  MESH_ROUTING_VERSION,
  NODELINK_VERSIONS,
  costExceeds,
  dataClassOfText,
  defaultCategoriesFor,
  isTerminal,
  maxDataClass,
  nodeIdSchema,
  protocolsOverlap,
  sceneItemSchema,
} from "@clarkcant/contracts";
import {
  type RouteCandidate,
  type RouteOutcome,
  type RouteRequest,
  type TaskServiceDeps,
  advanceResolving,
  applyTaskEvent,
  automationCapabilityFor,
  canRunHere,
  createTask,
  getCapability,
  requestApproval,
  routeTask,
  settleDispatchedTask,
  startTaskHere,
} from "@clarkcant/core";
import {
  type HomeRouteDocument,
  type HomeTaskRoute,
  appendAuditEvent,
  getTask,
  getTaskRoute,
  insertTaskArtifact,
  latestMessages,
  listOpenHandOvers,
  listPeers,
  listProjects,
  oneRow,
  putTaskRoute,
  recordRun,
  storedSceneItem,
  taskEventDocuments,
} from "@clarkcant/storage";

import { personTextOf } from "./browser-task-tool.ts";
import { fitHead } from "./card-text.ts";
import { INPUTS_LIFETIME_MS, approvedInputs, readmeDraftResources } from "./delegated-inputs.ts";
import { type DelegationDeps, queueBrief, taskGrant, writeGrant } from "./delegation.ts";
import { ownerHostText, ownerLocale } from "./host-text.ts";
import { machineName, machineNameAt, peerName, quotedWork } from "./machine-names.ts";
import { type PeerAnswer, type PeerClientDeps, askPeerReadiness, askPeerTask } from "./mesh-peer-client.ts";
import { taskCostHere } from "./mesh-readiness.ts";
import { type MeshTexts, meshTexts } from "./mesh-texts.ts";
import { type NamedMachine, carriesSource, foldWords, keepsFilesHere, machineNamed } from "./mesh-words.ts";
import { containingRoot, ownedResources } from "./preflight.ts";
import type { NodeServices } from "./services.ts";
import { taskDispatchReports } from "./task-reporting.ts";

/**
 * Running a task on whichever of the person's machines suits it.
 *
 * This node, the one the person is talking to, decides: it asks the paired nodes that could be meant what they can do
 * for this one task, routes on their answers (`routeTask`), and writes down what was asked, what was decided and why
 * before anything happens. A task that stays runs like any other task here. One that goes elsewhere is handed over once,
 * under a grant written for it alone, and is from then on known by the id it was handed over under: nothing here ever
 * sends it a second time or gives it to another node.
 *
 * Before a task leaves on terms the person has not seen — it would cost more than running it here, or files go with it
 * they did not pick themselves — it waits for their answer. What they are shown is what is bound: an answer to other
 * terms is no answer, and terms that got worse in the meantime are asked about again.
 */

/** How long a question about the terms of a hand-over stands. They are looked at again when it is answered. */
const TERMS_TTL_MS = 60 * 60_000;

/** How long the grant for one task lasts: long enough for a machine that is off over a weekend to still take it. */
const TASK_ROUTE_GRANT_LIFETIME_MS = 7 * 24 * 60 * 60_000;

/** How much of a conversation is read for what the person said about their files. */
const SPOKEN_MESSAGES = 200;

export const MESH_TERMS_PREFIX = "sha256:mesh-terms:";

export type MeshServices = NodeServices;

/** How the paired nodes are reached; injected so a test can lose an answer. */
export type MeshClient = Pick<PeerClientDeps, "fetchImpl" | "timeoutMs">;

export type PlaceOutcome =
  /** It runs, or waits its turn, on the node named. */
  | { kind: "started"; taskId: string; decision: RouteDecision; text: string }
  /** It waits for the person to agree to the terms; nothing has left. */
  | { kind: "asked"; taskId: string; approvalId: string; decision: RouteDecision; text: string }
  /** It runs nowhere. `taskId` when it had become a task, which has then failed. */
  | { kind: "refused"; code: RouteRejectionCode | "NODE_AMBIGUOUS" | "NOT_STARTED"; text: string; decision?: RouteDecision; taskId?: string };

function coordinationOf(services: MeshServices, now: () => Instant): TaskServiceDeps {
  return { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now, newId: services.conductor.newId };
}

function clientOf(services: MeshServices, client: MeshClient): PeerClientDeps {
  return { db: services.runtime.db, identity: services.runtime.identity, ...client };
}

/** This node and every node it is paired with, by the names the person knows them by. */
export function knownMachines(services: Pick<MeshServices, "runtime">): NamedMachine[] {
  const { db, identity } = services.runtime;
  const say = ownerHostText(services.runtime);
  const peers = listPeers(db).filter((peer) => peer.trustedAt !== null && peer.revokedAt === null);
  const names = [identity.label, ...peers.map((peer) => machineName(peer, say))].map(foldWords);
  return [
    { nodeId: identity.nodeId, label: identity.label, here: true },
    ...peers.map((peer) => {
      const called = machineName(peer, say);
      // Two of one name are shown with where they answer, or the person could not say which they mean.
      const shared = names.filter((name) => name === foldWords(called)).length > 1;
      return shared ? { nodeId: peer.peerNodeId, label: machineNameAt(peer, say), called, here: false } : { nodeId: peer.peerNodeId, label: called, here: false };
    }),
  ];
}

function labelOf(services: Pick<MeshServices, "runtime">, nodeId: string): { nodeId: string; label: string; here: boolean } {
  const { db, identity } = services.runtime;
  if (nodeId === identity.nodeId) return { nodeId, label: identity.label, here: true };
  const known = knownMachines(services).find((machine) => machine.nodeId === nodeId);
  return { nodeId, label: known?.label ?? peerName(db, nodeId, ownerHostText(services.runtime)), here: false };
}

/** What the person's projects are called, which may be what a server of theirs goes by too. */
export function projectNames(services: Pick<MeshServices, "runtime">): string[] {
  const { db, identity } = services.runtime;
  return listProjects(db, identity.nodeId, -1).flatMap(({ name, aliases }) => [name, ...aliases]);
}

/** What the person said about their files in this conversation, or asked for with this request. */
export function filesKeptHere(services: Pick<MeshServices, "runtime">, conversationId: string, asked: boolean | undefined): boolean {
  if (asked === true) return true;
  const { db, identity } = services.runtime;
  const said = latestMessages(db, conversationId, SPOKEN_MESSAGES).map((message) => personTextOf([message], identity.nodeId));
  return keepsFilesHere(said, knownMachines(services), projectNames(services));
}

/* ------------------------------------------------------------------ *
 * Deciding
 * ------------------------------------------------------------------ */

/** One task, as everything about it that decides where it may run. */
interface TaskShape {
  goal: string;
  resources: TaskResource[];
  allowedCategories: EffectCategory[];
  capabilityRef: CapabilityRef;
  dataClass: DataClass;
  sendsFiles: boolean;
  keepHere: boolean;
  namedNodeId?: string;
  /** Whether the node was settled on earlier, so the task goes there and waits its turn if that node is busy now. */
  settledOn?: true;
}

interface Placement {
  outcome: RouteOutcome;
  decision: RouteDecision;
  /** What the chosen node answered; absent when it is this one. */
  readiness?: PeerReadiness;
}

const resourceIds = (resources: readonly TaskResource[]): string[] => resources.map((_, index) => String(index));

/** How sensitive what a task says is, without the folders it names: a path is on the other machine, not a secret. */
function classOfGoal(goal: string, resources: readonly TaskResource[]): DataClass {
  let text = goal;
  for (const { path } of [...resources].sort((a, b) => b.path.length - a.path.length)) text = text.replaceAll(path, " ");
  return dataClassOfText(text);
}

function candidateHere(services: MeshServices, now: () => Instant, shape: TaskShape, waits: boolean): RouteCandidate {
  const { db, identity, dataDir } = services.runtime;
  const node = { db, nodeId: identity.nodeId, now };
  const registered = getCapability(node, shape.capabilityRef, identity.nodeId) !== undefined;
  const owned = ownedResources([...services.projects.roots(), dataDir, process.cwd()]);
  return {
    nodeId: identity.nodeId,
    here: true,
    compatible: true,
    capabilities: registered ? [{ ref: shape.capabilityRef, ready: waits || canRunHere(node, shape.capabilityRef) }] : [],
    resourceIds: resourceIds(shape.resources).filter((_, index) => {
      const path = shape.resources[index]?.path;
      return path !== undefined && existsSync(path) && containingRoot(owned, path) !== undefined;
    }),
    allowedDataClasses: [shape.dataClass],
    reachable: true,
    // A task here waits its turn; being busy never sends it somewhere else.
    atCapacity: false,
    cost: taskCostHere(services),
  };
}

function candidateFrom(shape: TaskShape, nodeId: string, answer: PeerAnswer<PeerReadiness>, heardAt: Instant): RouteCandidate {
  const silent = { nodeId, here: false, capabilities: [], resourceIds: [], allowedDataClasses: [], atCapacity: false, cost: "unknown" as const };
  if (!answer.ok) {
    return {
      ...silent,
      ...(answer.code === "NODE_UNKNOWN" ? { authority: "NODE_UNKNOWN" as const } : {}),
      compatible: answer.code !== "PROTOCOL_INCOMPATIBLE",
      reachable: answer.code !== "UNREACHABLE",
    };
  }
  const { answer: said } = answer;
  const refused = said.authority === "not-allowed" ? "NOT_ALLOWED" : said.authority === "revoked" ? "GRANT_REVOKED" : said.authority === "expired" ? "GRANT_EXPIRED" : undefined;
  return {
    nodeId,
    here: false,
    ...(refused === undefined ? {} : { authority: refused }),
    compatible: protocolsOverlap(said.protocol, NODELINK_VERSIONS),
    capabilities: said.capability === "missing" ? [] : [{ ref: shape.capabilityRef, ready: said.capability === "ready" }],
    resourceIds: said.resources.length === shape.resources.length ? resourceIds(shape.resources).filter((_, index) => said.resources[index] === true) : [],
    allowedDataClasses: said.dataClassAllowed ? [shape.dataClass] : [],
    reachable: true,
    // By this node's own clock: two machines rarely agree on the time.
    answeredAt: heardAt,
    atCapacity: said.atCapacity,
    cost: said.cost,
  };
}

/** The decision as it is kept and shown: names instead of ids, and a sentence for each node passed over. */
function recorded(services: MeshServices, outcome: RouteOutcome, cost: RouteCost, at: Instant): RouteDecision {
  const say = meshTexts(ownerLocale(services.runtime));
  const rejected = outcome.rejected.map(({ nodeId, code }) => {
    const { label, here } = labelOf(services, nodeId);
    return { nodeId, label, code, why: say.rejected(code, label, here) };
  });
  if (outcome.ok) {
    const { nodeId, label, here } = labelOf(services, outcome.nodeId);
    return { chosen: { nodeId: nodeIdSchema.parse(nodeId), label, here }, code: outcome.reason, reason: say.chosen(outcome.reason, label, here), cost, rejected, decidedAt: at };
  }
  const about = labelOf(services, outcome.nodeId ?? services.runtime.identity.nodeId);
  return { code: outcome.code, reason: say.rejected(outcome.code, about.label, about.here), cost, rejected, decidedAt: at };
}

/** Where a task goes, on what every node that could be meant says now. Nothing is written and nothing but the question leaves. */
async function decide(services: MeshServices, now: () => Instant, shape: TaskShape, client: MeshClient): Promise<Placement> {
  const { identity } = services.runtime;
  const request: RouteRequest = {
    requiredCapabilityRefs: [shape.capabilityRef],
    requiredResourceIds: resourceIds(shape.resources),
    dataClass: shape.dataClass,
    sendsFiles: shape.sendsFiles,
    keepHere: shape.keepHere,
    ...(shape.namedNodeId === undefined ? {} : { namedNodeId: shape.namedNodeId }),
    at: now(),
  };
  const mayBeHere = shape.namedNodeId === undefined || shape.namedNodeId === identity.nodeId;
  const here = candidateHere(services, now, shape, false);
  if (mayBeHere) {
    // A task this node can run stays, so no other node is asked, or told that there is one.
    const alone = routeTask(request, [here]);
    if (alone.ok) return { outcome: alone, decision: recorded(services, alone, here.cost, request.at) };
  }

  const asked = knownMachines(services).filter((machine) => !machine.here && (shape.namedNodeId === undefined || machine.nodeId === shape.namedNodeId));
  const question: PeerReadinessRequest = {
    v: MESH_ROUTING_VERSION,
    protocol: { ...NODELINK_VERSIONS },
    capabilityRef: shape.capabilityRef,
    resources: shape.resources,
    allowedCategories: shape.allowedCategories,
    dataClass: shape.dataClass,
  };
  const answers = await Promise.all(
    asked.map(async ({ nodeId }) => {
      const answer = await askPeerReadiness(clientOf(services, client), nodeId, question);
      return { nodeId, answer, candidate: { ...candidateFrom(shape, nodeId, answer, now()), ...(shape.settledOn === true && { atCapacity: false }) } };
    }),
  );
  const at = now();
  const candidates = [here, ...answers.map((entry) => entry.candidate)];
  let outcome = routeTask({ ...request, at }, candidates);
  if (!outcome.ok && mayBeHere && outcome.rejected.some((entry) => entry.nodeId === identity.nodeId && entry.code === "CAPABILITY_NOT_READY")) {
    // Nobody can run it now, and this node will once what it needs is loaded: it waits here, as any task here does.
    outcome = routeTask({ ...request, at }, [candidateHere(services, now, shape, true), ...answers.map((entry) => entry.candidate)]);
  }
  const chosenId = outcome.ok ? outcome.nodeId : outcome.nodeId;
  const chosen = answers.find((entry) => entry.nodeId === chosenId);
  const cost = candidates.find((candidate) => candidate.nodeId === chosenId)?.cost ?? "unknown";
  return {
    outcome,
    decision: recorded(services, outcome, cost, at),
    ...(chosen?.answer.ok === true ? { readiness: chosen.answer.answer } : {}),
  };
}

/* ------------------------------------------------------------------ *
 * What was asked for
 * ------------------------------------------------------------------ */

type Refused = Extract<PlaceOutcome, { kind: "refused" }>;

/** The request, read against this node: the node named, the files checked, and how sensitive it all is. */
async function readRequest(
  services: MeshServices,
  request: MeshTaskRequest,
): Promise<{ ok: true; shape: TaskShape; inputs: HomeRouteDocument["inputs"]; keepHere: boolean } | { ok: false; refused: Refused }> {
  const { db, dataDir, identity } = services.runtime;
  const say = meshTexts(ownerLocale(services.runtime));
  const refuse = (code: Refused["code"], text: string): { ok: false; refused: Refused } => ({ ok: false, refused: { kind: "refused", code, text } });

  if (request.sceneItemId !== undefined) {
    const stored = storedSceneItem(db, { homeNodeId: identity.nodeId, itemId: request.sceneItemId });
    const item = sceneItemSchema.safeParse(stored?.document);
    const shown = item.success && item.data.target.kind === "task" ? getTask(db, item.data.target.taskId) : undefined;
    // An item that shows another node's work stands for that node's request: it is run here and not handed on.
    if (shown?.origin?.kind === "delegated") return refuse("ONWARD_ROUTING", say.rejected("ONWARD_ROUTING", identity.label, true));
  }
  const machines = knownMachines(services);
  let namedNodeId: string | undefined;
  if (request.node !== undefined) {
    const match = machineNamed(request.node, machines);
    if (match.kind === "none") return refuse("NODE_UNKNOWN", say.unknownName(request.node, machines.filter((machine) => !machine.here).map((machine) => machine.label)));
    if (match.kind === "several") return refuse("NODE_AMBIGUOUS", say.ambiguousName(request.node, match.machines.map((machine) => machine.label)));
    namedNodeId = match.machine.nodeId;
  }
  const files = await approvedInputs({ db, dataDir, ownerPrincipalId: identity.ownerPrincipalId, say }, request.conversationId, request.inputs ?? []);
  if (!files.ok) return refuse(files.code, files.message);

  // A folder of this machine is named the way its owner allowed it; one elsewhere is that machine's to read.
  const resources = request.resources.map((resource) => (existsSync(resource.path) ? { ...resource, path: resolve(resource.path) } : resource));
  const keepHere = filesKeptHere(services, request.conversationId, request.keepHere);
  return {
    ok: true,
    inputs: files.inputs,
    keepHere,
    shape: {
      goal: request.goal,
      resources,
      allowedCategories: request.allowedCategories ?? defaultCategoriesFor(resources),
      capabilityRef: automationCapabilityFor({ kind: "task", goal: request.goal, resources, allowedCategories: [] }),
      dataClass: files.inputs.length === 0 ? classOfGoal(request.goal, resources) : maxDataClass([classOfGoal(request.goal, resources), files.dataClass]),
      sendsFiles: files.inputs.length > 0 || carriesSource(request.goal),
      keepHere,
      ...(namedNodeId === undefined ? {} : { namedNodeId }),
    },
  };
}

/** The same work: the same words and the same folders, in any order. */
function workKey(goal: string, resources: readonly TaskResource[]): string {
  return JSON.stringify([goal.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase(), placesKey(resources)]);
}
function placesKey(resources: readonly TaskResource[]): string {
  return JSON.stringify(resources.map((resource) => [resource.kind, resource.path, resource.kind === "folder" ? resource.access : "write"].join("\u0000")).sort());
}

interface WorkToPlace {
  goal: string;
  resources: readonly TaskResource[];
  conversationId: string;
  stoppedBefore?: Instant;
}

/**
 * Work already handed to another node that may have been done there, or may still be: asking for it again would do it
 * twice. The same request while it is open; or, in the same conversation, anything on the same folders while how the
 * earlier one ended is not known — however the request is worded this time. A stop request alone cannot clear a
 * possible charge: the executor's report may have been lost.
 */
function earlierRun(services: MeshServices, request: WorkToPlace, checkedStop?: HomeTaskRoute): HomeTaskRoute | undefined {
  const { db, identity } = services.runtime;
  const wanted = workKey(request.goal, request.resources);
  const places = placesKey(request.resources);
  return listOpenHandOvers(db, identity.nodeId, { includeUnsettledEffects: true }).find((route) => {
    const task = getTask(db, route.taskId);
    // One still waiting for the person's answer has not left.
    if (task?.activeRunId === undefined) return false;
    const earlier = route.document.request;
    // Ended tasks only appear here if one of their effects still needs reconciliation.
    const unknown = task.state === "uncertain" || task.state === "reconciling" || task.state === "cancel_requested" ||
      route.silentSince !== undefined || isTerminal(task.state);
    const overlaps = unknown && task.conversationId === request.conversationId && placesKey(earlier.resources) === places;
    if (!overlaps && workKey(earlier.goal, earlier.resources) !== wanted) return false;
    const checked = checkedStop?.taskId === task.taskId && checkedStop.lastKnown?.observation === route.lastKnown?.observation;
    return !checked || !canCheckStop(route, task.state) || !askedToStop(db, task, request.stoppedBefore);
  });
}

/** A local-only worker may still have asked for something paid. Check the executor before honouring Stop and repeat. */
async function checkStoppedWork(services: MeshServices, route: HomeTaskRoute | undefined, client: MeshClient): Promise<HomeTaskRoute | undefined> {
  if (!route || !canCheckStop(route, getTask(services.runtime.db, route.taskId)?.state)) return undefined;
  // Stop and repeat can be one utterance. Delivery starts on the next turn, and a read can overtake it once.
  await new Promise<void>((resolve) => setImmediate(resolve));
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const reply = await askPeerTask(clientOf(services, client), route.nodeId, route.taskId);
    if (!reply.ok || !reply.answer.known || !reply.answer.effects) return undefined;
    const { submitted, unknown, confirmed } = reply.answer.effects;
    if (submitted + unknown + confirmed > 0) return undefined;
    // A request to stop may still have a command awaiting review. Only the final stop follows worker and broker exit.
    if (reply.answer.state === "cancelled") return route;
  }
  return undefined;
}

/** A stop in this turn must be the person's own. An uncertain hand-over never proves nothing was sent. */
function askedToStop(db: MeshServices["runtime"]["db"], task: TaskRecord, before?: Instant): boolean {
  return taskEventDocuments(db, { taskId: task.taskId, kind: "task.state_changed", limit: 50, ...(before === undefined ? {} : { before }) }).some((change) => {
    const event = change as { state?: unknown } | null;
    return event?.state === "cancel_requested";
  });
}

/** A cancelled result envelope has no final effect counts. A live check can supply them even after it arrived. */
function canCheckStop(route: HomeTaskRoute, state: TaskRecord["state"] | undefined): boolean {
  return (state === "cancel_requested" || state === "cancelled") && unmeteredLocalWork(route);
}

function unmeteredLocalWork(route: HomeTaskRoute): boolean {
  const { decision, request } = route.document;
  const effects = route.lastKnown?.effects;
  return decision.cost === "none" && (request.acceptedCost ?? "none") === "none" &&
    request.allowedCategories.every((category) => category === "read" || category === "local-write") &&
    (effects === undefined || effects.submitted + effects.unknown + effects.confirmed === 0);
}

function refusedEarlier(services: MeshServices, route: HomeTaskRoute): Refused {
  const say = meshTexts(ownerLocale(services.runtime));
  const label = labelOf(services, route.nodeId).label;
  const refused = say.rejected("EARLIER_RUN_UNSETTLED", label, false);
  const state = getTask(services.runtime.db, route.taskId)?.state;
  const offerRepeat = state === "running" && route.silentSince === undefined && unmeteredLocalWork(route);
  const text = `${refused} ${offerRepeat ? say.stopToRepeat : say.checkBeforeRepeating(label)}`;
  return { kind: "refused", code: "EARLIER_RUN_UNSETTLED", text, taskId: route.taskId };
}

/** Work no node could be given is written down with the reason, since no task exists to carry it. */
function auditRefusal(services: MeshServices, at: Instant, refused: Refused): Refused {
  try {
    appendAuditEvent(services.runtime.db, {
      auditId: services.conductor.newId("audit"),
      principalId: services.runtime.identity.ownerPrincipalId,
      nodeId: services.runtime.identity.nodeId,
      kind: "peer",
      summary: `work was not placed on any node: ${refused.code}`,
      outcome: "refused",
      ...(refused.taskId === undefined ? {} : { ref: refused.taskId }),
      origin: "person",
      at,
    });
  } catch {
    // The person is told either way; a trail that cannot be written changes nothing about the answer.
  }
  return refused;
}

/** Where a task would run, and why, without starting it. */
export async function previewPlacement(services: MeshServices, now: () => Instant, request: MeshTaskRequest, client: MeshClient = {}): Promise<{ ok: true; decision: RouteDecision } | { ok: false; refused: Refused }> {
  const read = await readRequest(services, request);
  if (!read.ok) return read;
  const about = { ...read.shape, conversationId: request.conversationId };
  const checkedStop = await checkStoppedWork(services, earlierRun(services, about), client);
  const earlier = earlierRun(services, about, checkedStop);
  if (earlier !== undefined) return { ok: false, refused: refusedEarlier(services, earlier) };
  return { ok: true, decision: (await decide(services, now, read.shape, client)).decision };
}

/**
 * Place one task the person asked for: decide where it runs, write the decision down, and start it there or hand it
 * over. `filesApproved` says the person picked the exact files themselves; otherwise they are asked before any leaves.
 * `stoppedBefore` is when the person asked, where a later stop of the same work is not their word for running it again.
 *
 * Called with the person's own request only. A turn some program or peer started never reaches this, so no node can
 * use another as a way to a third.
 */
export async function placeTask(
  services: MeshServices,
  now: () => Instant,
  input: { request: MeshTaskRequest; filesApproved: boolean; taskId?: string; stoppedBefore?: Instant },
  client: MeshClient = {},
): Promise<PlaceOutcome> {
  const { request } = input;
  const { db, identity } = services.runtime;
  const read = await readRequest(services, request);
  if (!read.ok) return auditRefusal(services, now(), read.refused);
  const { shape } = read;
  const about = { ...shape, conversationId: request.conversationId, ...(input.stoppedBefore === undefined ? {} : { stoppedBefore: input.stoppedBefore }) };
  const checkedStop = await checkStoppedWork(services, earlierRun(services, about), client);
  const before = earlierRun(services, about, checkedStop);
  if (before !== undefined) return auditRefusal(services, now(), refusedEarlier(services, before));

  const placed = await decide(services, now, shape, client);
  if (!placed.outcome.ok) {
    return auditRefusal(services, now(), {
      kind: "refused",
      code: placed.outcome.code,
      text: meshTexts(ownerLocale(services.runtime)).notHandedOver(placed.decision.reason),
      decision: placed.decision,
    });
  }
  // Asked for twice at once: the one that was written down while the nodes were answering is the one there is.
  const meanwhile = earlierRun(services, about, checkedStop);
  if (meanwhile !== undefined) return auditRefusal(services, now(), refusedEarlier(services, meanwhile));

  const taskId = (input.taskId ?? services.conductor.newId("task")) as TaskRecord["taskId"];
  if (getTask(db, taskId) !== undefined) {
    return { kind: "refused", code: "NOT_STARTED", text: meshTexts(ownerLocale(services.runtime)).alreadyStarted, taskId, decision: placed.decision };
  }
  const document: HomeRouteDocument = {
    decision: placed.decision,
    request: {
      goal: shape.goal,
      resources: shape.resources,
      allowedCategories: shape.allowedCategories,
      ...(shape.namedNodeId === undefined ? {} : { namedNodeId: shape.namedNodeId }),
      keepHere: shape.keepHere,
      ...(request.maxArtifactBytes === undefined ? {} : { maxArtifactBytes: request.maxArtifactBytes }),
      ...(request.acceptedCost === undefined ? {} : { acceptedCost: request.acceptedCost }),
      filesApproved: input.filesApproved,
    },
    dataClass: shape.dataClass,
    inputs: read.inputs,
    ...(request.sceneItemId === undefined ? {} : { sceneItemId: request.sceneItemId }),
  };
  // Before the task, so a task never exists without the reason it was put where it is.
  putTaskRoute(db, { taskId, role: "home", nodeId: placed.outcome.nodeId, document, at: now() });
  createTask(coordinationOf(services, now), {
    taskId,
    conversationId: request.conversationId as ConversationId,
    goal: shape.goal,
    principal: { principalId: identity.ownerPrincipalId as never, kind: "user", nodeId: nodeIdSchema.parse(identity.nodeId) },
    origin: { kind: "interactive", principalId: identity.ownerPrincipalId, turnOrigin: "person" },
    // The other node makes the same of its own copy of the task, by its own reading.
    resources: placed.outcome.nodeId === identity.nodeId ? readmeDraftResources(shape.goal, read.inputs, shape.resources) : shape.resources,
  });
  return placed.outcome.nodeId === identity.nodeId
    ? startHere(services, now, taskId, shape.capabilityRef, placed.decision)
    : goOn(services, now, taskId, client, placed);
}

/** What the person hears when a task could not start for a reason of this node's own, which goes to its log. */
function notStarted(services: MeshServices, taskId: string, detail: string): string {
  process.stderr.write(`mesh: task ${taskId} was not started — ${detail}\n`);
  return meshTexts(ownerLocale(services.runtime)).couldNotStart;
}

function startHere(services: MeshServices, now: () => Instant, taskId: string, capabilityRef: CapabilityRef, decision: RouteDecision): PlaceOutcome {
  const say = meshTexts(ownerLocale(services.runtime));
  const started = startTaskHere(coordinationOf(services, now), taskId, capabilityRef, { park: true });
  if (!started.ok) return { kind: "refused", code: "NOT_STARTED", text: notStarted(services, taskId, started.reason), decision, taskId };
  if (!started.parked) services.conductor.runTask?.({ taskId, capabilityRef, executionNodeId: services.runtime.identity.nodeId });
  return { kind: "started", taskId, decision, text: say.startedHere(quotedWork(getTask(services.runtime.db, taskId)?.goal ?? ""), decision.reason) };
}

/* ------------------------------------------------------------------ *
 * Handing it over
 * ------------------------------------------------------------------ */

function homeRoute(services: MeshServices, taskId: string): HomeTaskRoute | undefined {
  const route = getTaskRoute(services.runtime.db, taskId);
  return route?.role === "home" ? route : undefined;
}

/** The task ends here, having never left: said in its conversation, with why. */
function failBeforeLeaving(services: MeshServices, now: () => Instant, route: HomeTaskRoute, code: Refused["code"], reason: string, decision: RouteDecision): PlaceOutcome {
  const { db } = services.runtime;
  // Work that did leave, under another task, is not called handed to nobody.
  const text = code === "EARLIER_RUN_UNSETTLED" ? reason : meshTexts(ownerLocale(services.runtime)).notHandedOver(reason);
  const deps = coordinationOf(services, now);
  putTaskRoute(db, { taskId: route.taskId, role: "home", nodeId: route.nodeId, document: { ...route.document, decision }, at: now() });
  if (getTask(db, route.taskId)?.state === "queued") applyTaskEvent(deps, route.taskId, "resolve.start");
  if (getTask(db, route.taskId)?.state === "resolving") applyTaskEvent(deps, route.taskId, "resolve.failed");
  else settleDispatchedTask(services.conductor, route.taskId, { kind: "api-receipt", summary: text.slice(0, 1000), verified: false });
  const task = getTask(db, route.taskId);
  if (task !== undefined) taskDispatchReports(services).onSettled({ taskId: task.taskId, conversationId: task.conversationId, outcome: "failed", message: text, ran: false });
  return auditRefusal(services, now(), { kind: "refused", code, text, decision, taskId: route.taskId });
}

/**
 * Take a task meant for another node as far as it goes: ask that node again whether it still can, wait for the person
 * where the terms need them, and hand it over.
 *
 * Safe to call again for the same task from any point before it left, which is how a node that stopped halfway goes on.
 * Once it has left there is nothing here to call: what became of it is asked by its id.
 */
async function goOn(services: MeshServices, now: () => Instant, taskId: string, client: MeshClient, decided?: Placement): Promise<PlaceOutcome> {
  const { db, dataDir, identity } = services.runtime;
  const deps = coordinationOf(services, now);
  const say = meshTexts(ownerLocale(services.runtime));
  const route = homeRoute(services, taskId);
  if (route === undefined) return { kind: "refused", code: "NOT_STARTED", text: say.noSuchTask };
  const { request } = route.document;
  if (getTask(db, taskId)?.state === "queued") applyTaskEvent(deps, taskId, "resolve.start");

  const shape: TaskShape = {
    goal: request.goal,
    resources: request.resources,
    allowedCategories: request.allowedCategories,
    capabilityRef: automationCapabilityFor({ kind: "task", goal: request.goal, resources: request.resources, allowedCategories: [] }),
    dataClass: route.document.dataClass,
    sendsFiles: route.document.inputs.length > 0 || carriesSource(request.goal),
    // What they said since counts too: a person may think again while the question is open.
    keepHere: request.keepHere || filesKeptHere(services, getTask(db, taskId)?.conversationId ?? "", undefined),
    // The node was chosen, and an answer is about that node: any other would be a new decision.
    namedNodeId: route.nodeId,
    settledOn: true,
  };
  const placed = decided ?? (await decide(services, now, shape, client));
  const wanted: MeshInput[] = route.document.inputs.map(({ artifactId, digest, placeIn }) => ({ artifactId, digest, ...(placeIn === undefined ? {} : { placeIn }) }));
  const conversationId = getTask(db, taskId)?.conversationId ?? "";
  const files = await approvedInputs({ db, dataDir, ownerPrincipalId: identity.ownerPrincipalId, say }, conversationId, wanted);
  const about = { goal: request.goal, resources: request.resources, conversationId };
  const checkedStop = await checkStoppedWork(services, earlierRun(services, about), client);
  const task = getTask(db, taskId);
  // Stopped, or gone on by another call, while the node was answering or the files were read.
  if (task?.state !== "resolving" && task?.state !== "dispatched") return { kind: "refused", code: "NOT_STARTED", text: say.noLongerWaiting, taskId };
  // The same work asked for twice waits on two questions. Once it left on the answer to one, the other starts nothing.
  const earlier = earlierRun(services, about, checkedStop);
  if (earlier !== undefined) return failBeforeLeaving(services, now, route, "EARLIER_RUN_UNSETTLED", refusedEarlier(services, earlier).text, route.document.decision);
  const decision: RouteDecision = decided === undefined && placed.outcome.ok ? { ...route.document.decision, cost: placed.decision.cost, decidedAt: placed.decision.decidedAt } : placed.decision;
  if (!placed.outcome.ok) return failBeforeLeaving(services, now, route, placed.outcome.code, decision.reason, decision);
  if (placed.readiness === undefined) return failBeforeLeaving(services, now, route, "UNREACHABLE", say.rejected("UNREACHABLE", labelOf(services, route.nodeId).label, false), decision);

  if (!files.ok) return failBeforeLeaving(services, now, route, files.code, files.message, decision);

  const { cost } = placed.readiness;
  const costRises = costExceeds(cost, request.acceptedCost ?? costWithoutAsking(services));
  if (costRises || (files.inputs.length > 0 && !request.filesApproved)) {
    if (task.state === "dispatched") return failBeforeLeaving(services, now, route, "TERMS_CHANGED", say.rejected("TERMS_CHANGED", labelOf(services, route.nodeId).label, false), decision);
    return askTerms(services, now, route, { cost, costRises, decision });
  }
  return handOver(services, now, route, { ...route.document, decision }, placed.readiness);
}

/**
 * What a hand-over may cost without a question: as much as running the task here would. A node that runs a model nobody
 * told it the price of is already spending on those terms, so another one like it is no change; a node that runs none
 * spends nothing, so any cost is one.
 */
function costWithoutAsking(services: MeshServices): RouteCost {
  return services.taskDispatch?.workersRunAModel() === true ? taskCostHere(services) : "none";
}

/** Exactly what the person is asked to agree to. Any other node, cost, file or work is another question. */
function termsDigestOf(route: HomeTaskRoute, cost: RouteCost): string {
  const { request, inputs, dataClass } = route.document;
  return createHash("sha256")
    .update(JSON.stringify([route.nodeId, cost, dataClass, request.goal, request.resources, request.allowedCategories, inputs.map((file) => [file.artifactId, file.digest, file.placeIn ?? null])]))
    .digest("hex");
}

function askTerms(services: MeshServices, now: () => Instant, route: HomeTaskRoute, terms: { cost: RouteCost; costRises: boolean; decision: RouteDecision }): PlaceOutcome {
  const { db } = services.runtime;
  const deps = coordinationOf(services, now);
  const say = meshTexts(ownerLocale(services.runtime));
  const { label } = labelOf(services, route.nodeId);
  const termsDigest = termsDigestOf(route, terms.cost);
  const files = route.document.inputs.map((file) => file.name);
  const again = route.document.termsDigest !== undefined;
  let approvalId = "";
  const parked = applyTaskEvent(deps, route.taskId, "resolve.need_approval", { parkedReason: say.waitsForTerms(label).slice(0, 500) }, () => {
    putTaskRoute(db, { taskId: route.taskId, role: "home", nodeId: route.nodeId, document: { ...route.document, decision: terms.decision, termsDigest }, at: now() });
    approvalId = requestApproval(deps, {
      taskId: route.taskId,
      operationDigest: `${MESH_TERMS_PREFIX}${route.taskId}:${termsDigest}`,
      operationDescription: say.terms({ label, goal: fitHead(route.document.request.goal, 400), cost: terms.cost, costRises: terms.costRises, files }),
      effectCategory: terms.costRises ? "financial" : "external-write",
      targetNodeId: route.nodeId,
      ttlMs: TERMS_TTL_MS,
    }).approvalId;
  });
  if (!parked.ok) return { kind: "refused", code: "NOT_STARTED", text: notStarted(services, route.taskId, parked.message), taskId: route.taskId };
  const text = say.termsAsked(label, quotedWork(route.document.request.goal));
  return { kind: "asked", taskId: route.taskId, approvalId, decision: terms.decision, text: again ? `${say.termsChangedAgain(label)} ${text}` : text };
}

function handOver(services: MeshServices, now: () => Instant, route: HomeTaskRoute, document: HomeRouteDocument, readiness: PeerReadiness): PlaceOutcome {
  const { db, identity } = services.runtime;
  const deps = coordinationOf(services, now);
  const delegation: DelegationDeps = { db, identity, now, newId: services.conductor.newId };
  const say = meshTexts(ownerLocale(services.runtime));
  const { taskId, nodeId } = route;
  const { request, inputs } = document;
  const at = now();
  const later = (ms: number): Instant => new Date(Date.parse(at) + ms).toISOString() as Instant;
  const granted = taskGrant({
    grantId: services.conductor.newId("grant"),
    ownerPrincipalId: identity.ownerPrincipalId,
    senderNodeId: identity.nodeId,
    receiverNodeId: nodeId,
    resources: request.resources,
    allowedCategories: request.allowedCategories,
    expiresAt: later(TASK_ROUTE_GRANT_LIFETIME_MS),
    maxArtifactBytes: request.maxArtifactBytes ?? DELEGATED_ARTIFACTS_MAX_TOTAL_BYTES,
    maxRuns: 1,
  });
  const { decision } = document;
  if (!granted.ok) return failBeforeLeaving(services, now, route, "NOT_STARTED", notStarted(services, taskId, granted.message), decision);
  const { grant } = granted;
  if (getTask(db, taskId)?.state === "resolving") {
    const ready = advanceResolving(deps, taskId, { kind: "ready", executionNodeId: nodeId });
    if (!ready.ok) return failBeforeLeaving(services, now, route, "NOT_STARTED", notStarted(services, taskId, ready.message), decision);
  }
  const task = getTask(db, taskId);
  if (task?.state !== "dispatched") return { kind: "refused", code: "NOT_STARTED", text: say.noLongerWaiting, taskId };

  const inputsUntil = inputs.length === 0 ? undefined : later(INPUTS_LIFETIME_MS);
  const runId = services.conductor.newId("run") as RunRecord["runId"];
  const brief: DelegationBrief = {
    goal: request.goal,
    summary: request.goal.replace(/\s+/gu, " ").trim().slice(0, 300) || taskId,
    resources: request.resources,
    allowedCategories: request.allowedCategories,
    routing: {
      revision: readiness.revision,
      acceptedCost: request.acceptedCost ?? readiness.cost,
      returnTo: task.conversationId,
      ...(document.sceneItemId === undefined ? {} : { sceneItemId: document.sceneItemId as never }),
      ...(inputsUntil === undefined ? {} : { inputs, inputsUntil }),
    },
  };
  try {
    // Everything that makes it a hand-over, in one write: the run that names it, the grant for it alone, the files it
    // may fetch and the message itself. A node that stops before this finds a task that never left; after it, one that did.
    const acknowledged = applyTaskEvent(deps, taskId, "dispatch.acknowledged", { activeRunId: runId }, () => {
      recordRun(db, { runId, taskId: task.taskId, taskRevision: task.revision, executionNodeId: nodeIdSchema.parse(nodeId), leaseEpoch: 0, startedAt: at, evidence: [] });
      putTaskRoute(db, { taskId, role: "home", nodeId, grantId: grant.grantId, document: { ...document, ...(inputsUntil === undefined ? {} : { inputsUntil }) }, at });
      for (const file of inputs) {
        insertTaskArtifact(db, {
          taskId,
          direction: "offered",
          peerArtifactId: file.artifactId,
          peerNodeId: nodeId,
          name: file.name,
          digest: file.digest,
          sizeBytes: file.sizeBytes,
          mimeType: file.mimeType,
          state: "offered",
          at,
        });
      }
      const written = writeGrant(delegation, grant);
      if (!written.ok) throw new Error(written.message);
      queueBrief(delegation, { task, grant, brief, dataClass: document.dataClass });
    });
    if (!acknowledged.ok) return { kind: "refused", code: "NOT_STARTED", text: notStarted(services, taskId, acknowledged.message), taskId };
  } catch (cause) {
    return failBeforeLeaving(services, now, route, "NOT_STARTED", notStarted(services, taskId, cause instanceof Error ? cause.message : String(cause)), decision);
  }
  services.peerDelivery?.kick();
  return { kind: "started", taskId, decision, text: say.handedOver(labelOf(services, nodeId).label, quotedWork(request.goal), decision.reason) };
}

/* ------------------------------------------------------------------ *
 * After the person answered, and after a restart
 * ------------------------------------------------------------------ */

/**
 * The person agreed to the terms of a hand-over: go on with it. Nothing when the approval was about something else.
 *
 * What they agreed to is written down as accepted, and the node is asked once more: it may cost more by now, and then
 * they are asked again rather than taken at their word for something else.
 */
export async function goOnAfterTerms(services: MeshServices, now: () => Instant, taskId: string, operationDigest: string, client: MeshClient = {}): Promise<PlaceOutcome | undefined> {
  if (!operationDigest.startsWith(MESH_TERMS_PREFIX)) return undefined;
  const { db } = services.runtime;
  const route = homeRoute(services, taskId);
  const agreed = route?.document.termsDigest;
  if (route === undefined || agreed === undefined || operationDigest !== `${MESH_TERMS_PREFIX}${taskId}:${agreed}`) return undefined;
  const cost = route.document.decision.cost;
  const resumed = applyTaskEvent(coordinationOf(services, now), taskId, "approval.granted", {}, () => {
    putTaskRoute(db, {
      taskId,
      role: "home",
      nodeId: route.nodeId,
      document: { ...route.document, request: { ...route.document.request, acceptedCost: cost, filesApproved: true } },
      at: now(),
    });
  });
  if (!resumed.ok) return undefined;
  return goOn(services, now, taskId, client);
}

/**
 * Go on with every task that was meant for another node and had not left when this one last stopped: one being
 * prepared, or one whose terms the person had just agreed to. Answers how many there were.
 */
export async function resumeHandOvers(services: MeshServices, now: () => Instant, tell: (conversationId: string, text: string) => void, client: MeshClient = {}): Promise<number> {
  const { db, identity } = services.runtime;
  let resumed = 0;
  for (const route of listOpenHandOvers(db, identity.nodeId)) {
    const task = getTask(db, route.taskId);
    if (task === undefined || route.grantId !== undefined) continue;
    let outcome: PlaceOutcome | undefined;
    if (task.state === "queued" || task.state === "resolving" || task.state === "dispatched") outcome = await goOn(services, now, task.taskId, client);
    else if (task.state === "waiting_approval" && route.document.termsDigest !== undefined) {
      const digest = `${MESH_TERMS_PREFIX}${task.taskId}:${route.document.termsDigest}`;
      const granted = oneRow<{ one: number }>(db, "SELECT 1 AS one FROM approvals WHERE task_id = ? AND operation_digest = ? AND decision = 'granted' LIMIT 1", task.taskId, digest);
      if (granted !== undefined) outcome = await goOnAfterTerms(services, now, task.taskId, digest, client);
    }
    if (outcome === undefined) continue;
    resumed += 1;
    // One that ended is told by its own settlement.
    if (outcome.kind !== "refused") tell(task.conversationId, outcome.text);
  }
  return resumed;
}

/** The words this module's callers share, in the owner's language. */
export function ownerMeshTexts(services: Pick<MeshServices, "runtime">): { say: MeshTexts; locale: AppIntentLocale } {
  const locale = ownerLocale(services.runtime);
  return { say: meshTexts(locale), locale };
}
