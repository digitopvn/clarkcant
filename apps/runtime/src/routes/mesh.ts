import { type Instant, type MeshTaskRequest, meshTaskRequestSchema, sceneItemIdSchema, taskIdSchema } from "@clarkcant/contracts";
import { getConversation, getTask, getTaskRoute } from "@clarkcant/storage";

import { askPeerSceneItem } from "../mesh-peer-client.ts";
import { placementOf, placementsIn, reconcileTask } from "../mesh-reconcile.ts";
import { type MeshServices, type PlaceOutcome, placeTask, previewPlacement } from "../mesh-tasks.ts";
import { appendHostReply } from "./conversations.ts";
import { type GatewayRequest, type GatewayResponse, fail, json, readJson } from "./http.ts";

/**
 * Where a task runs among the person's machines.
 *
 * Asking where one would go, and where one is, reads; asking a machine what became of one reads there too. Starting one
 * is the person's act: it may use another machine of theirs and send files to it, so a machine surface cannot relay it
 * (`isPersonOnlyRoute`), and a request that names a file's digest is the person's own choice of that file.
 */
export interface MeshRouteDeps {
  services: MeshServices;
  now: () => Instant;
  request: GatewayRequest;
  segments: string[];
  fetchImpl?: typeof fetch;
}

export async function handleMeshRoutes(deps: MeshRouteDeps): Promise<GatewayResponse | undefined> {
  const { services, now, request, segments } = deps;
  if (segments[0] !== "mesh") return undefined;
  const { db } = services.runtime;
  const client = deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl };
  const [, section, id, action] = segments;

  if (request.method === "POST" && segments.length === 2 && (section === "route" || section === "tasks")) {
    const asked = readRequest(request);
    if (!asked.ok) return asked.response;
    if (getConversation(db, asked.request.conversationId) === undefined) {
      return fail(404, "CONVERSATION_NOT_FOUND", `no conversation ${asked.request.conversationId}`);
    }
    if (section === "route") {
      const preview = await previewPlacement(services, now, asked.request, client);
      return preview.ok ? json(200, { decision: preview.decision }) : fail(409, preview.refused.code, preview.refused.text);
    }
    return started(deps, asked.request, await placeTask(services, now, { request: asked.request, filesApproved: true }, client));
  }

  if (section !== "tasks") return undefined;
  if (request.method === "GET" && segments.length === 2) {
    const conversationId = request.query["conversationId"] ?? "";
    if (getConversation(db, conversationId) === undefined) return fail(404, "CONVERSATION_NOT_FOUND", "say which conversation's tasks to look at");
    return json(200, { tasks: placementsIn(services, now, conversationId) });
  }

  const taskId = taskIdSchema.safeParse(id);
  if (!taskId.success || getTask(db, taskId.data) === undefined) return fail(404, "TASK_NOT_FOUND", "this node has no such task");
  if (request.method === "GET" && segments.length === 3) return json(200, placementOf(services, now, taskId.data));

  if (request.method === "POST" && segments.length === 4 && action === "reconcile") {
    const learned = await reconcileTask(services, now, taskId.data, client);
    return json(200, { text: learned.text, answered: learned.answered, ...(learned.settled === undefined ? {} : { settled: learned.settled }), placement: placementOf(services, now, taskId.data) });
  }
  if (request.method === "GET" && segments.length === 4 && action === "scene-item") return sceneItem(deps, taskId.data);
  return undefined;
}

function readRequest(request: GatewayRequest): { ok: true; request: MeshTaskRequest } | { ok: false; response: GatewayResponse } {
  const parsed = readJson(request);
  if (!parsed.ok) return parsed;
  const read = meshTaskRequestSchema.safeParse(parsed.value);
  if (read.success) return { ok: true, request: read.data };
  const [issue] = read.error.issues;
  return { ok: false, response: fail(400, "INVALID_SCHEMA", `${issue?.path.join(".") || "request"}: ${issue?.message ?? "not a task request"}`) };
}

function started(deps: MeshRouteDeps, request: MeshTaskRequest, outcome: PlaceOutcome): GatewayResponse {
  const { services, now } = deps;
  const { db } = services.runtime;
  // A task that ended before it left was told by its own settlement; anything else is said here, once.
  const told = outcome.kind === "refused" && outcome.taskId !== undefined && getTask(db, outcome.taskId)?.state === "failed";
  if (!told) appendHostReply(services, { conversationId: request.conversationId, text: outcome.text, at: now() });
  if (outcome.kind === "refused") {
    return fail(409, outcome.code, outcome.text, {
      ...(outcome.decision === undefined ? {} : { decision: outcome.decision }),
      ...(outcome.taskId === undefined ? {} : { taskId: outcome.taskId }),
    });
  }
  return json(outcome.kind === "started" ? 201 : 202, {
    outcome: outcome.kind,
    taskId: outcome.taskId,
    text: outcome.text,
    decision: outcome.decision,
    ...(outcome.kind === "asked" ? { approvalId: outcome.approvalId } : {}),
    placement: placementOf(services, now, outcome.taskId),
  });
}

/** On the machine that runs the work: how the item it was started from stands in the workspace it belongs to. */
async function sceneItem(deps: MeshRouteDeps, taskId: string): Promise<GatewayResponse> {
  const { db, identity } = deps.services.runtime;
  const route = getTaskRoute(db, taskId);
  const itemId = route?.role === "executor" ? sceneItemIdSchema.safeParse(route.document.routing.sceneItemId) : undefined;
  if (route === undefined || itemId?.success !== true) return fail(404, "NO_SCENE_ITEM", "that task was not started from an item of another machine's workspace");
  const answer = await askPeerSceneItem({ db, identity, ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }) }, route.nodeId, itemId.data);
  return answer.ok ? json(200, answer.answer) : fail(answer.code === "UNREACHABLE" ? 504 : 409, answer.code, answer.message);
}
