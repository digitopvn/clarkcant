import { createHash } from "node:crypto";
import { posix, win32 } from "node:path";

import {
  type EffectCategory,
  type Instant,
  type MeshInput,
  type TaskPlacement,
  type TaskResource,
  type TurnOrigin,
  MESH_INPUTS_MAX,
  isTerminal,
  meshTaskRequestSchema,
} from "@clarkcant/contracts";
import type { ToolDefinition } from "@clarkcant/pi-adapter";
import { getTask, latestMessages, messageById } from "@clarkcant/storage";

import { personTextOf } from "./browser-task-tool.ts";
import { heldRevision } from "./delegated-inputs.ts";
import { ownerHostText } from "./host-text.ts";
import { workOf } from "./machine-names.ts";
import { placementOf, placementsIn, reconcileTask } from "./mesh-reconcile.ts";
import { type MeshClient, type MeshServices, knownMachines, ownerMeshTexts, placeTask, projectNames } from "./mesh-tasks.ts";
import { asksToStop, machineNamed, machinesGivenAsPlace, namesMachine } from "./mesh-words.ts";
import { ownerProjectRequest } from "./scheduled-project-scope.ts";
import { stopTaskForPerson } from "./task-stop.ts";
import { refused } from "./tool-outcome.ts";

/**
 * "Run this on the GPU machine" and "which machine is doing this?", typed or spoken.
 *
 * Both go through the same path as a request from the screen. What a call may add to the person's words is small: it
 * can put a task on another machine only when the person asked for work, on a machine they named themselves or on the
 * one that turns out to have what the task needs, and files it wants to send are shown to them first. Where a task is
 * is read from what this node recorded, never worked out by the model.
 */
export interface MeshToolDeps {
  services: () => MeshServices;
  conversationId: string;
  principalId: string;
  origin: () => TurnOrigin | undefined;
  userMessageId: () => string | undefined;
  client?: MeshClient;
}

/** The effects a request may give a task. Spending, credentials and anything irreversible are asked about when they come up. */
const GIVABLE_EFFECTS: readonly EffectCategory[] = ["read", "local-write", "external-write", "communication"];

/** How far back the person's own words are read for the machine they mean: far enough for "yes, there". */
const NAMED_WITHIN_MESSAGES = 12;

const HANDED_OVER = "End the turn now: the result is posted here when it comes. Do not poll, and never say it is done or start it again.";
const refuse = (why: string): { text: string; isError: true } =>
  refused("MACHINE_WORK_NOT_STARTED", `Nothing was started. ${why}`, "Do what the sentence says before asking again.");
const words = (value: unknown): string => (typeof value === "string" ? value.normalize().trim() : "");
const now = (): Instant => new Date().toISOString() as Instant;

export function createMeshTools(deps: MeshToolDeps): ToolDefinition[] {
  return [
    {
      name: "run_on_machine",
      label: "Chạy việc trên một máy của bạn",
      description:
        "Run a task in the background on one of the person's paired machines, when they name a machine for it, or when the folder " +
        "or the ability it needs may be on another one. The node picks the machine and says why; a task this machine can do stays " +
        "here unless the person named another. Pass `machine` only as the person said it. Folders and repositories are absolute " +
        "paths on the machine that has them; ask the person when you do not know them. Files are sent only after the person agrees. " +
        "Pictures for a README are put in a draft in a copy of its own there, not previewed and without Undo; say so. " +
        "Pass keepHere when they said their files must not leave this machine. If it is refused, tell them the reason as given; " +
        "do not try another machine they did not name.",
      promptSnippet: "run_on_machine — run a task on a paired machine the person names, or on the one that has the data",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["goal"],
        properties: {
          goal: { type: "string", maxLength: 2_000, description: "What to do, complete on its own." },
          machine: { type: "string", maxLength: 128, description: "The machine as the person named it. Omit when they named none." },
          folders: {
            type: "array",
            maxItems: 8,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["path", "access"],
              properties: { path: { type: "string" }, access: { type: "string", enum: ["read", "write"] } },
            },
          },
          repositories: { type: "array", maxItems: 8, items: { type: "string" }, description: "Repositories to change; the task works in its own copy." },
          allowedEffects: { type: "array", maxItems: 4, items: { type: "string", enum: [...GIVABLE_EFFECTS] } },
          files: {
            type: "array",
            maxItems: MESH_INPUTS_MAX,
            description: "Files of this conversation to send along, by their ids.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["id"],
              properties: {
                id: { type: "string", maxLength: 128 },
                placeIn: { type: "string", maxLength: 240, description: "Where to put it inside the task's folder, as a relative path." },
              },
            },
          },
          keepHere: { type: "boolean", description: "The person's files must not leave this machine." },
        },
      },
      execute: async (params) => run(deps, params),
    },
    {
      name: "where_is_work",
      label: "Xem việc chạy trên máy nào",
      description:
        "Which machine is doing a task, why it is there, and the last thing that machine said about it with how long ago. Use it " +
        "when the person asks which machine runs something, or what became of work on a machine that went quiet. Answer from what " +
        "it returns. askNow asks that machine once what became of the task; it never starts the task again. stop asks for work on " +
        "another machine to be stopped, when the person says so; stop_work does not reach it. Say machines and work by name, never " +
        "by id.",
      promptSnippet: "where_is_work — which machine is running this and the last thing it said; also stops work on another machine",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          task: { type: "string", maxLength: 128, description: "A task id. Omit for this conversation's work." },
          askNow: { type: "boolean", description: "Ask the other machine now, when the person wants to know what became of it." },
          stop: { type: "boolean", description: "Stop this work on the other machine. Only when the person asks for it to stop." },
        },
      },
      execute: async (params) => where(deps, params),
    },
  ];
}

async function run(deps: MeshToolDeps, params: Record<string, unknown>): Promise<{ text: string }> {
  const services = deps.services();
  const { conductor } = services;
  const { conversationId } = deps;
  const messageId = ownersOwnMessage(deps);
  if (messageId === undefined) {
    return refuse("Only the owner, typing or speaking to this machine, can start work on one of their machines.");
  }
  const goal = words(params.goal);
  if (goal === "") return refuse("Say what the task should do.");

  // Which machine work goes to is the person's to say. A name only the model came up with is not theirs, and one they
  // gave is not the model's to leave out: another machine would then be chosen, or this one.
  const machine = words(params.machine);
  const machines = knownMachines(services);
  const answered = messageById(conductor.db, conversationId, messageId);
  const asked = answered === undefined ? "" : personTextOf([answered], conductor.nodeId);
  const given = machinesGivenAsPlace(asked, machines, projectNames(services));
  const givenNames = given.map((one) => one.label).join(", ");
  if (machine === "") {
    if (given.length > 0) return refuse(`The person named a machine for this: ${givenNames}. Pass it as machine, or ask them which one they want. Tell them if it cannot take the work.`);
  } else {
    const found = machineNamed(machine, machines);
    if (found.kind === "one") {
      const { machine: one } = found;
      if (given.length > 0 && !given.includes(one)) return refuse(`The person did not name ${one.label} for this but ${givenNames}. Pass that, or ask them which one they want.`);
      const spoken = latestMessages(conductor.db, conversationId, NAMED_WITHIN_MESSAGES).map((message) => personTextOf([message], conductor.nodeId));
      if (!spoken.some((text) => namesMachine(text, one, machines))) return refuse(`The person did not name ${one.label}. Ask them which machine they want, or leave machine out when they named none.`);
    }
  }
  const resources = readResources(params);
  if (!resources.ok) return refuse(resources.why);
  const effects = Array.isArray(params.allowedEffects) ? params.allowedEffects : undefined;
  if (effects?.some((effect) => !GIVABLE_EFFECTS.includes(effect as EffectCategory)) === true) {
    return refuse(`A task may be given ${GIVABLE_EFFECTS.join(", ")}. Anything else is asked about when it comes up.`);
  }
  const files = readFiles(services, conversationId, params);
  if (!files.ok) return refuse(files.why);
  // Work for a README stops at a draft, and it is known by its goal.
  if (files.inputs.length > 0 && /readme/iu.test(asked) && !/readme/iu.test(goal)) return refuse("The person asked about their README. Say README.md in the goal.");

  const request = meshTaskRequestSchema.safeParse({
    conversationId,
    goal,
    resources: resources.resources,
    ...(machine === "" ? {} : { node: machine }),
    ...(effects === undefined ? {} : { allowedCategories: effects }),
    ...(files.inputs.length === 0 ? {} : { inputs: files.inputs }),
    ...(params.keepHere === true ? { keepHere: true } : {}),
  });
  if (!request.success) {
    const [issue] = request.error.issues;
    return refuse(`${issue?.path.join(".") || "The request"}: ${issue?.message ?? "not a task"}`);
  }
  // One message asks for one piece of work once, however often a call for it is repeated.
  const about = JSON.stringify([conductor.nodeId, conversationId, messageId, goal, resources.resources, files.inputs]);
  const taskId = `task_mesh_${createHash("sha256").update(about).digest("hex").slice(0, 40)}`;
  if (getTask(conductor.db, taskId) !== undefined) return refuse(`This message already started that as ${taskId}. Use where_is_work for it.`);

  // The files are the model's choice until the person has seen them.
  const outcome = await placeTask(
    services,
    now,
    {
      request: request.data,
      filesApproved: false,
      taskId,
      // A stop made while answering this message is the model's own, unless the message asks for one.
      ...(answered === undefined || asksToStop(asked) ? {} : { stoppedBefore: answered.createdAt }),
    },
    deps.client,
  );
  switch (outcome.kind) {
    case "started":
      return { text: `${outcome.text} ${HANDED_OVER} Its id, for where_is_work only: ${outcome.taskId}.` };
    case "asked":
      return { text: `${outcome.text} The question is waiting in their inbox. Say that nothing has started yet, and end the turn. Its id, for where_is_work only: ${outcome.taskId}.` };
    case "refused":
      return refused("MACHINE_WORK_NOT_STARTED", `Nothing was started. Tell the person this, as it is: ${outcome.text}`, "Tell the person; do not retry unchanged.");
  }
}

async function where(deps: MeshToolDeps, params: Record<string, unknown>): Promise<{ text: string }> {
  const services = deps.services();
  const { db, identity } = services.runtime;
  const { say } = ownerMeshTexts(services);
  const taskId = words(params.task);
  if (taskId !== "") {
    const task = getTask(db, taskId);
    // Another conversation's work is only its owner's to ask about.
    if (task === undefined || (task.conversationId !== deps.conversationId && deps.principalId !== identity.ownerPrincipalId)) return refused("TASK_NOT_FOUND", say.noSuchTask, "Call where_is_work without an id to list the tasks.");
  }
  const shown = taskId === "" ? placementsIn(services, now, deps.conversationId) : [placementOf(services, now, taskId)].flatMap((one) => one ?? []);
  if (shown.length === 0) return { text: "No task of this conversation is running or was run on any machine." };
  if (params.stop === true) return stopThere(deps, shown);
  if (params.askNow !== true) return { text: shown.map(describe).join("\n") };

  // Asked only about work another machine still has: anything else is already known here.
  const open = shown.filter((one) => !one.runsOn.here && one.options.length > 0);
  const [one, ...others] = open.length > 0 ? open : shown.filter((placement) => placement.answering !== undefined);
  if (one === undefined) return { text: shown.map(describe).join("\n") };
  if (others.length > 0) return { text: ["Ask the person which one, then pass its id:", ...[one, ...others].map(describe)].join("\n") };
  const learned = await reconcileTask(services, now, one.taskId, deps.client);
  return { text: `${one.taskId}: ${learned.text}` };
}

/** The message this turn answers, when the owner wrote or said it themselves to this machine. */
function ownersOwnMessage(deps: MeshToolDeps): string | undefined {
  const { conductor, runtime } = deps.services();
  const messageId = deps.userMessageId();
  const own =
    deps.origin() === "person" && messageId !== undefined && deps.principalId === runtime.identity.ownerPrincipalId &&
    ownerProjectRequest(conductor, deps.conversationId, deps.principalId, messageId);
  return own ? messageId : undefined;
}

/** Stop the one task another machine has, or was about to get: the same stop as the button, and as honest about it. */
function stopThere(deps: MeshToolDeps, shown: readonly TaskPlacement[]): { text: string } {
  const services = deps.services();
  if (ownersOwnMessage(deps) === undefined) return refused("OWNER_ONLY", "Nothing was stopped. Only the owner, typing or speaking to this machine, can stop work on one of their machines.", "Ask the owner to say it themselves.");
  const open = shown.filter((one) => !one.runsOn.here && !isTerminal(one.state));
  const [one, ...others] = open;
  if (one === undefined) {
    const { say } = ownerMeshTexts(services);
    return { text: `${say.nothingToStop} Work on this machine is stopped with stop_work.` };
  }
  if (others.length > 0) return { text: ["Nothing was stopped. Ask the person which one, then pass its id:", ...open.map(describe)].join("\n") };
  const outcome = stopTaskForPerson(services, now, one.taskId);
  if (!outcome.ok) return refused("STOP_UNCONFIRMED", `Nothing was stopped: how it ended is not known. ${one.sentence}`, "Ask again later with where_is_work.", true);
  const { tasks } = ownerHostText(services.runtime);
  const about = workOf(services.runtime.db, one.taskId);
  return { text: outcome.confirmed ? tasks.stopped(about) : tasks.stopRequested(about) };
}

function describe(placement: TaskPlacement): string {
  const { taskId, sentence, decision, files, options } = placement;
  return [
    `- ${taskId}: ${sentence}`,
    ...(decision === undefined ? [] : [`  why there: ${decision.reason}`]),
    ...(files.length === 0 ? [] : [`  files: ${files.map((file) => `${file.name} (${file.direction}, ${file.state})`).join(", ")}`]),
    ...(options.length === 0 ? [] : [`  the person may: ${options.join(", ")} (reconcile is askNow, and stop is stop, on this tool)`]),
  ].join("\n");
}

function readResources(params: Record<string, unknown>): { ok: true; resources: TaskResource[] } | { ok: false; why: string } {
  const resources: TaskResource[] = [];
  for (const folder of Array.isArray(params.folders) ? params.folders : []) {
    const { path, access } = (typeof folder === "object" && folder !== null ? folder : {}) as Record<string, unknown>;
    if (typeof path !== "string" || (access !== "read" && access !== "write")) return { ok: false, why: "Each folder is { path, access: read | write }." };
    resources.push({ kind: "folder", path, access });
  }
  for (const repository of Array.isArray(params.repositories) ? params.repositories : []) {
    if (typeof repository !== "string") return { ok: false, why: "Each repository is a path." };
    resources.push({ kind: "repository", path: repository });
  }
  if (resources.length === 0) return { ok: false, why: "Name the folders or repositories the task may use. Ask the person when you do not know them." };
  // The path may be on a machine of another system, so either form of absolute counts.
  const relative = resources.find(({ path }) => !posix.isAbsolute(path) && !win32.isAbsolute(path));
  return relative === undefined ? { ok: true, resources } : { ok: false, why: `${relative.path} is not an absolute path.` };
}

function readFiles(services: MeshServices, conversationId: string, params: Record<string, unknown>): { ok: true; inputs: MeshInput[] } | { ok: false; why: string } {
  const inputs: MeshInput[] = [];
  const { say } = ownerMeshTexts(services);
  for (const file of Array.isArray(params.files) ? params.files : []) {
    const { id, placeIn } = (typeof file === "object" && file !== null ? file : {}) as Record<string, unknown>;
    const fileId = words(id);
    const digest = heldRevision({ db: services.runtime.db, ownerPrincipalId: services.runtime.identity.ownerPrincipalId }, conversationId, fileId);
    if (digest === undefined) return { ok: false, why: say.fileUnknown(fileId) };
    inputs.push({ artifactId: fileId, digest, ...(typeof placeIn === "string" ? { placeIn } : {}) });
  }
  return { ok: true, inputs };
}
