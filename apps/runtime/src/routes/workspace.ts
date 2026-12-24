import type { z } from "zod";

import {
  CODE_SYMBOL_KIND,
  resourceHandleIdSchema,
  resourceReferenceRequestSchema,
  resourceReferenceUseSchema,
  sceneCommandRequestSchema,
  sceneConflictIdSchema,
  sceneCursorSchema,
  sceneIdSchema,
  sceneResolutionRequestSchema,
  sceneViewStateSchema,
  workspaceClientIdSchema,
  machineSurfaceOf,
  personOnlyRefusal,
  type Instant,
  type ResourceRefusalCode,
  type SceneCursor,
  type SceneDelta,
  type SceneResolutionCode,
} from "@clarkcant/contracts";
import {
  applySceneCommands,
  ensureDefaultWorkspace,
  readSceneChanges,
  readSceneSnapshot,
  readSceneView,
  resolveStoredSceneConflict,
  writeSceneView,
  type SceneRefusal,
} from "@clarkcant/storage";

import { sceneContentsOf } from "../application/scene-contents.ts";
import { widgetPackageState } from "../application/widget-package-state.ts";
import { withLinesSeen } from "../code-symbols.ts";
import { checkSceneTarget } from "../resource-readers.ts";
import { resourceReferencesOf } from "../resource-references.ts";
import { newId, type NodeServices } from "../services.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail, json, readJson } from "./http.ts";

/**
 * The person's workspace: what is on its scenes, and where each screen is looking.
 *
 *   GET    /workspace                                              the workspace and its default scene
 *   GET    /workspace/scenes/:sceneId                              a fresh snapshot
 *   GET    /workspace/scenes/:sceneId/changes?after=<cursor>       what is different since then
 *   GET    /workspace/scenes/:sceneId/contents                     a name, a line and a state for each item
 *   POST   /workspace/scenes/:sceneId/commands                     apply edits
 *   POST   /workspace/scenes/:sceneId/conflicts/:conflictId/resolve   the person's choice, from their own surface
 *   GET    /workspace/scenes/:sceneId/views/:clientId              where one screen was looking
 *   PUT    /workspace/scenes/:sceneId/views/:clientId
 *   GET    /workspace/references                                   the references the person kept
 *   POST   /workspace/references                                   point at something
 *   POST   /workspace/references/check                             may this reference be used for that, now
 *   POST   /workspace/references/:handle/keep
 *   DELETE /workspace/references/:handle                           revoke
 *
 * Bodies and answers are the schemas in `packages/contracts/src/workspace.ts` and `resource-references.ts`; the
 * behaviour is described in docs/open-interfaces.md. The dependency is the node's storage and identity and no more:
 * nothing reachable from here can start, stop or send anything, so no scene edit, replay or repeat can either.
 */
export interface WorkspaceRouteDeps {
  services: Pick<NodeServices, "runtime"> & Partial<Pick<NodeServices, "taskDispatch">>;
  request: GatewayRequest;
  segments: string[];
  at: () => string;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; response: GatewayResponse };

function parseBody<S extends z.ZodType>(request: GatewayRequest, schema: S): Parsed<z.output<S>> {
  const body = readJson(request);
  if (!body.ok) return body;
  const parsed = schema.safeParse(body.value);
  if (parsed.success) return { ok: true, value: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, response: fail(400, "INVALID_SCHEMA", `${issue?.path.join(".") || "request"}: ${issue?.message ?? "invalid"}`) };
}

const notAllowed = (message: string) => fail(405, "METHOD_NOT_ALLOWED", message);
const noScene = () => fail(404, "SCENE_NOT_FOUND", "there is no such scene in this workspace");

export function handleWorkspaceRoutes(deps: WorkspaceRouteDeps): GatewayResponse | undefined {
  const { request, segments } = deps;
  if (segments[0] !== "workspace") return undefined;
  if (segments.length === 1) {
    if (request.method !== "GET") return notAllowed("the workspace is read with GET");
    return openWorkspace(deps);
  }
  if (segments[1] === "scenes" && segments.length >= 3) return sceneRoutes(deps);
  return fail(404, "NOT_FOUND", "no such workspace route");
}

function openWorkspace(deps: WorkspaceRouteDeps): GatewayResponse {
  const { db, identity } = deps.services.runtime;
  const workspace = ensureDefaultWorkspace(db, {
    homeNodeId: identity.nodeId,
    ownerPrincipalId: identity.ownerPrincipalId,
    workspaceId: newId("ws"),
    sceneId: newId("scene"),
    at: instant(deps),
  });
  const scene = readSceneSnapshot(db, { sceneId: workspace.defaultSceneId, ownerPrincipalId: identity.ownerPrincipalId });
  if (scene === undefined) return noScene();
  return json(200, { workspace, scene });
}

// SAFETY: the gateway's clock is `nowInstant` or a test's injected instant.
const instant = (deps: WorkspaceRouteDeps): Instant => deps.at() as Instant;

/* ------------------------------------------------------------------ *
 * Scenes
 * ------------------------------------------------------------------ */

function sceneRoutes(deps: WorkspaceRouteDeps): GatewayResponse {
  const { request, segments } = deps;
  const { method } = request;
  const { db, identity } = deps.services.runtime;
  const sceneId = sceneIdSchema.safeParse(segments[2]);
  if (!sceneId.success) return noScene();
  const scope = { sceneId: sceneId.data, ownerPrincipalId: identity.ownerPrincipalId };
  const action = segments[3];

  if (segments.length === 3) {
    if (method !== "GET") return notAllowed("a scene is read with GET and changed with commands");
    const scene = readSceneSnapshot(db, scope);
    return scene === undefined ? noScene() : json(200, scene);
  }

  if (action === "changes" && segments.length === 4) {
    if (method !== "GET") return notAllowed("changes are read with GET");
    const after = sceneCursorSchema.safeParse(request.query.after);
    if (!after.success) return fail(400, "INVALID_SCHEMA", "after: must be the cursor of the scene you hold");
    const changes = readSceneChanges(db, { ...scope, after: after.data });
    if (changes.ok) return json(200, changes.delta);
    if (changes.code === "SCENE_UNKNOWN") return noScene();
    return fail(410, "CURSOR_EXPIRED", "the changes since then are not in the history kept here; take a fresh snapshot of the scene", {
      revision: changes.revision,
      retainedFrom: changes.retainedFrom,
      snapshot: `/workspace/scenes/${scope.sceneId}`,
    });
  }

  if (action === "contents" && segments.length === 4) {
    if (method !== "GET") return notAllowed("what the items show is read with GET");
    const scene = readSceneSnapshot(db, scope);
    if (scene === undefined) return noScene();
    const { runtime } = deps.services;
    const contents = sceneContentsOf(
      { db, nodeId: identity.nodeId, principalId: identity.ownerPrincipalId, at: instant(deps), packageState: (id) => widgetPackageState(runtime, id) },
      scene,
    );
    // Added for the screen only. What Clark is told of the canvas comes from the same reading, and has no agent's words in it.
    const tasks = new Map(scene.items.flatMap(({ itemId, target }) => (target.kind === "task" ? [[itemId, target.taskId] as const] : [])));
    return json(200, {
      ...contents,
      items: contents.items.map((item) => {
        const taskId = item.activity === "running" ? tasks.get(item.itemId) : undefined;
        const agentWords = taskId === undefined ? undefined : deps.services.taskDispatch?.agentWords?.(taskId);
        return agentWords === undefined ? item : { ...item, agentWords };
      }),
    });
  }

  if (action === "commands" && segments.length === 4) {
    if (method !== "POST") return notAllowed("commands are sent with POST");
    const body = parseBody(request, sceneCommandRequestSchema);
    if (!body.ok) return body.response;
    const at = instant(deps);
    const target = { db, nodeId: identity.nodeId, principalId: identity.ownerPrincipalId, at };
    const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
    const result = applySceneCommands(db, {
      ...scope,
      nodeId: identity.nodeId,
      clientId: body.value.clientId,
      at,
      commands: body.value.commands,
      checkTarget: (wanted) => checkSceneTarget(target, wanted),
      // Settling a conflict is the person's, by an ordinary edit as much as by the route below.
      keepDrafts: surface !== undefined,
    });
    if (!result.ok && result.code === "DRAFT_WAITS") {
      return fail(403, "PERSON_ONLY", "this would let go of an edit that waits for the person's choice, so nothing sent was applied", { surface });
    }
    if (!result.ok) return refusedWrite(result);
    return json(200, { outcomes: result.outcomes, revision: result.revision, delta: deltaSince(deps, scope, body.value.after) });
  }

  if (action === "conflicts" && segments[5] === "resolve" && segments.length === 6) {
    if (method !== "POST") return notAllowed("a conflict is resolved with POST");
    // Whose words stay is the person's to say (`isPersonOnlyRoute`). The relays refuse this before it gets here; a
    // request a machine surface marked is refused here too, so it does not rest on each of them remembering.
    const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
    if (surface !== undefined) {
      const refusal = personOnlyRefusal(surface, method, request.path);
      return fail(403, refusal.code, refusal.message, { surface });
    }
    const conflictId = sceneConflictIdSchema.safeParse(segments[4]);
    if (!conflictId.success) return fail(404, "CONFLICT_UNKNOWN", "there is no such conflict on this scene");
    const body = parseBody(request, sceneResolutionRequestSchema);
    if (!body.ok) return body.response;
    const { clientId, commandId, expectedRevision, choice, after } = body.value;
    const result = resolveStoredSceneConflict(db, {
      ...scope, nodeId: identity.nodeId, clientId, at: instant(deps), conflictId: conflictId.data, commandId, after, expectedRevision, choice,
    });
    if (result.ok) {
      const delta = deltaSince(deps, scope, after);
      const revision = delta?.revision ?? readSceneSnapshot(db, scope)?.revision ?? result.resolvedRevision;
      const { resolvedRevision, resolvedCursor } = result;
      return json(200, { conflictId: conflictId.data, resolvedRevision, resolvedCursor, revision, delta });
    }
    if (result.code === "SCENE_UNKNOWN" || result.code === "AUTHORITY_HELD_ELSEWHERE") return refusedWrite(result);
    return fail(RESOLUTION_STATUS[result.code], result.code, result.message);
  }

  if (action === "views" && segments.length === 5) {
    const clientId = workspaceClientIdSchema.safeParse(segments[4]);
    if (!clientId.success) return fail(400, "INVALID_SCHEMA", `clientId: ${clientId.error.issues[0]?.message ?? "invalid"}`);
    if (method === "PUT") {
      const body = parseBody(request, sceneViewStateSchema);
      if (!body.ok) return body.response;
      if (!writeSceneView(db, { ...scope, clientId: clientId.data, view: body.value, at: instant(deps) })) return noScene();
    } else if (method !== "GET") {
      return notAllowed("a view is read with GET and kept with PUT");
    }
    const view = readSceneView(db, { ...scope, clientId: clientId.data });
    return view === undefined ? noScene() : json(200, view);
  }

  return fail(404, "NOT_FOUND", "no such scene route");
}

const RESOLUTION_STATUS: Record<SceneResolutionCode, number> = {
  IDEMPOTENCY_KEY_REUSED: 409,
  CONFLICT_UNKNOWN: 404,
  CONFLICT_ALREADY_RESOLVED: 409,
  CONFLICT_CHANGED: 409,
  CHOICE_NOT_POSSIBLE: 400,
  SCENE_FULL: 409,
};

function refusedWrite(refusal: SceneRefusal): GatewayResponse {
  if (refusal.code === "SCENE_UNKNOWN") return noScene();
  return fail(409, refusal.code, "another computer is this workspace's home; change it there", { homeNodeId: refusal.homeNodeId });
}

/** What the caller is missing, or `null` when the scene it holds is not in the history kept here. */
function deltaSince(deps: WorkspaceRouteDeps, scope: { sceneId: string; ownerPrincipalId: string }, after: SceneCursor): SceneDelta | null {
  const changes = readSceneChanges(deps.services.runtime.db, { ...scope, after });
  return changes.ok ? changes.delta : null;
}

/* ------------------------------------------------------------------ *
 * References
 * ------------------------------------------------------------------ */

const REFERENCE_STATUS: Record<ResourceRefusalCode | "RESOURCE_NOT_FOUND" | "REFERENCES_FULL", number> = {
  REFERENCE_WRONG_NODE: 409,
  REFERENCE_UNKNOWN: 404,
  REFERENCE_REVOKED: 410,
  REFERENCE_EXPIRED: 410,
  REFERENCE_NOT_ALLOWED: 403,
  REFERENCE_GONE: 410,
  REFERENCE_STALE: 409,
  REFERENCE_KIND_UNSUPPORTED: 400,
  RESOURCE_NOT_FOUND: 404,
  REFERENCES_FULL: 409,
};

export interface ReferenceRouteDeps extends WorkspaceRouteDeps {
  services: Pick<NodeServices, "runtime" | "projects">;
}

/** Everything under `/workspace/references`. Apart from the rest because what a commit held has to be asked of Git. */
export async function handleReferenceRoutes(deps: ReferenceRouteDeps): Promise<GatewayResponse | undefined> {
  const { request, segments } = deps;
  if (segments[0] !== "workspace" || segments[1] !== "references") return undefined;
  const { method } = request;
  const { runtime } = deps.services;
  const principalId = runtime.identity.ownerPrincipalId;
  const references = resourceReferencesOf(runtime);
  const at = instant(deps);
  const refused = (refusal: { code: keyof typeof REFERENCE_STATUS; message: string }) =>
    fail(REFERENCE_STATUS[refusal.code], refusal.code, refusal.message);

  if (segments.length === 2) {
    if (method === "GET") return json(200, { references: references.kept(principalId) });
    if (method !== "POST") return notAllowed("references are listed with GET and made with POST");
    const body = parseBody(request, resourceReferenceRequestSchema);
    if (!body.ok) return body.response;
    // "Fix this function" acts on the code pointed at last, so pointing at code is part of what the person says.
    const surface = body.value.kind === CODE_SYMBOL_KIND ? machineSurfaceOf(request.headers[SURFACE_HEADER]) : undefined;
    if (surface !== undefined) {
      const refusal = personOnlyRefusal(surface, method, request.path);
      return fail(403, refusal.code, refusal.message, { surface });
    }
    const seen = await withLinesSeen(deps.services.projects, body.value);
    if (seen === undefined) return refused({ code: "REFERENCE_GONE", message: "that commit, or that file in it, is not in this project here" });
    const issued = references.issue({ principalId, request: seen, at });
    return issued.ok ? json(201, { reference: issued.reference, kept: false }) : refused(issued);
  }

  if (segments.length === 3 && segments[2] === "check") {
    if (method !== "POST") return notAllowed("a reference is checked with POST");
    const body = parseBody(request, resourceReferenceUseSchema);
    if (!body.ok) return body.response;
    const resolved = references.resolve({ principalId, use: body.value, at });
    return resolved.ok ? json(200, { reference: resolved.reference, kept: resolved.reference.ttlMs === null }) : refused(resolved);
  }

  const handle = resourceHandleIdSchema.safeParse(segments[2]);
  const unknown = () => fail(404, "REFERENCE_UNKNOWN", "this node does not know that reference");
  if (!handle.success) return unknown();
  if (segments.length === 3) {
    if (method !== "DELETE") return notAllowed("a reference is revoked with DELETE");
    return references.revoke({ principalId, handle: handle.data, at }) ? json(200, { handle: handle.data, revoked: true }) : unknown();
  }
  if (segments.length === 4 && segments[3] === "keep") {
    if (method !== "POST") return notAllowed("a reference is kept with POST");
    const kept = references.keep({ principalId, handle: handle.data, at });
    return kept.ok ? json(200, { reference: kept.reference, kept: true }) : refused(kept);
  }
  return fail(404, "NOT_FOUND", "no such reference route");
}
