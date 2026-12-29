import type { z } from "zod";

import {
  savedToolCloneRequestSchema,
  savedToolCreateRequestSchema,
  savedToolDraftRequestSchema,
  savedToolEditRequestSchema,
  savedToolImportRequestSchema,
  savedToolOfferRequestSchema,
  savedToolOpenRequestSchema,
  savedToolPreviewRequestSchema,
  savedToolRestoreRequestSchema,
  savedToolUndoRequestSchema,
  savedToolVariantRequestSchema,
} from "@clarkcant/contracts";
import { getConversation, messageById } from "@clarkcant/storage";

import {
  type SavedToolDeps,
  type SavedToolResult,
  cloneTool,
  compareVersions,
  createTool,
  deleteTool,
  draftTool,
  editTool,
  exportTool,
  importTool,
  inspectFile,
  listTools,
  openTool,
  previewTool,
  restoreVersion,
  saveVariant,
  toolDetail,
  undoTool,
} from "../saved-tools/service.ts";
import { addOfferedTool, readPackageTools, toolOffers } from "../saved-tools/offers.ts";
import type { NodeServices } from "../services.ts";
import { appendHostReply } from "./conversations.ts";
import { type GatewayRequest, type GatewayResponse, fail, json, readJson } from "./http.ts";

/**
 * The person's saved tools.
 *
 *   GET    /saved-tools                            the tools, newest first
 *   POST   /saved-tools/draft                      what saving a mini-app would keep, and what it would leave out
 *   POST   /saved-tools                            save it
 *   POST   /saved-tools/import/check               read a file and say what is in it, keeping nothing
 *   POST   /saved-tools/import                     keep the tool a file holds
 *   GET    /saved-tools/offers                     the tools installed packages carry, not yet added
 *   POST   /saved-tools/offers                     add one of them as the person's own
 *   GET    /saved-tools/:id[?version=]             one version, its history and whether this node can open it
 *   DELETE /saved-tools/:id                        and POST /saved-tools/:id/undelete
 *   GET    /saved-tools/:id/diff?from=&to=
 *   GET    /saved-tools/:id/export[?version=][&withoutSample=1]
 *   POST   /saved-tools/:id/versions               change it; the version before stays
 *   POST   /saved-tools/:id/restore                bring an earlier version back
 *   POST   /saved-tools/:id/undo                   take the last change back
 *   POST   /saved-tools/:id/clone
 *   POST   /saved-tools/:id/preview                how new data would fit
 *   POST   /saved-tools/:id/open                   a new view in a conversation
 *   POST   /saved-tools/:id/variant                a new tool as this one was fitted
 *
 * Bodies and answers are the schemas in `packages/contracts/src/saved-tools.ts`. Every write and every file is the
 * person's own (`isPersonOnlyRoute`): Clark opens the panel and the person decides what is kept, fitted and allowed.
 */
export interface SavedToolRouteDeps {
  services: Pick<NodeServices, "runtime" | "conductor" | "search" | "compose">;
  request: GatewayRequest;
  segments: string[];
}

const answer = <T>(result: SavedToolResult<T>, status = 200): GatewayResponse =>
  result.ok ? json(status, result.value) : fail(result.status, result.code, result.message, result.extra);

/** Parse the body with a schema and answer with what `then` makes of it. */
function withBody<S extends z.ZodType>(request: GatewayRequest, schema: S, then: (value: z.output<S>) => GatewayResponse): GatewayResponse {
  const body = readJson(request);
  if (!body.ok) return body.response;
  const parsed = schema.safeParse(body.value);
  if (parsed.success) return then(parsed.data);
  const issue = parsed.error.issues[0];
  return fail(400, "INVALID_SCHEMA", `${issue?.path.join(".") || "request"}: ${issue?.message ?? "invalid"}`);
}

/** A version number from the address, `undefined` when it was not given and `null` when it is not one. */
function versionIn(value: string | undefined): number | undefined | null {
  if (value === undefined) return undefined;
  return /^[1-9]\d{0,8}$/u.test(value) ? Number(value) : null;
}

const badVersion = () => fail(400, "INVALID_SCHEMA", "a version is a whole number from 1");
const notAllowed = () => fail(405, "METHOD_NOT_ALLOWED", "a saved tool does not answer that method here");

export function handleSavedToolRoutes({ services, request, segments }: SavedToolRouteDeps): GatewayResponse | undefined {
  if (segments[0] !== "saved-tools") return undefined;
  const { db, identity } = services.runtime;
  const deps: SavedToolDeps = {
    compose: services.compose,
    ...(services.conductor.compositionHost === undefined ? {} : { compositionHost: services.conductor.compositionHost }),
    principalId: identity.ownerPrincipalId,
    appendReply: (input) => { appendHostReply(services, input); },
    hasMessage: (conversationId, messageId) => messageById(db, conversationId, messageId) !== undefined,
    hasConversation: (conversationId) => getConversation(db, conversationId) !== undefined,
  };
  const { method, query } = request;
  const [, first, second] = segments;
  if (segments.length > 3) return undefined;

  if (first === undefined) {
    if (method === "GET") return json(200, { tools: listTools(deps) });
    if (method === "POST") return withBody(request, savedToolCreateRequestSchema, (body) => answer(createTool(deps, body), 201));
    return notAllowed();
  }
  if (first === "draft" && second === undefined) {
    return method === "POST" ? withBody(request, savedToolDraftRequestSchema, (body) => answer(draftTool(deps, body.instanceId))) : notAllowed();
  }
  if (first === "offers" && second === undefined) {
    const carried = (): ReturnType<typeof readPackageTools> =>
      readPackageTools({ db, nodeId: identity.nodeId, dataDir: services.runtime.dataDir, newId: services.conductor.newId });
    if (method === "GET") return json(200, toolOffers(deps, carried()));
    if (method !== "POST") return notAllowed();
    return withBody(request, savedToolOfferRequestSchema, (body) => answer(addOfferedTool(deps, carried(), body), 201));
  }
  if (first === "import") {
    if (method !== "POST") return notAllowed();
    if (second === undefined) return withBody(request, savedToolImportRequestSchema, (body) => answer(importTool(deps, body.text), 201));
    return second === "check" ? withBody(request, savedToolImportRequestSchema, (body) => json(200, inspectFile(deps, body.text))) : undefined;
  }

  const version = versionIn(query.version);
  if (version === null) return badVersion();
  if (second === undefined) {
    if (method === "GET") return answer(toolDetail(deps, first, version));
    return method === "DELETE" ? answer(deleteTool(deps, first, true)) : notAllowed();
  }
  if (method === "GET") {
    if (second === "export") {
      return answer(exportTool(deps, first, { ...(version === undefined ? {} : { version }), withoutSample: query.withoutSample === "1" }));
    }
    if (second !== "diff") return undefined;
    const from = versionIn(query.from);
    const to = versionIn(query.to);
    return typeof from === "number" && typeof to === "number" ? answer(compareVersions(deps, first, from, to)) : badVersion();
  }
  if (method !== "POST") return notAllowed();
  switch (second) {
    case "versions": return withBody(request, savedToolEditRequestSchema, (body) => answer(editTool(deps, first, body)));
    case "restore": return withBody(request, savedToolRestoreRequestSchema, (body) => answer(restoreVersion(deps, first, body.version, body.expectedVersion)));
    case "undo": return withBody(request, savedToolUndoRequestSchema, (body) => answer(undoTool(deps, first, body.expectedVersion)));
    case "clone": return withBody(request, savedToolCloneRequestSchema, (body) => answer(cloneTool(deps, first, body.name), 201));
    case "undelete": return answer(deleteTool(deps, first, false));
    case "preview": return withBody(request, savedToolPreviewRequestSchema, (body) => answer(previewTool(deps, first, body)));
    case "open": return withBody(request, savedToolOpenRequestSchema, (body) => answer(openTool(deps, first, body), 201));
    case "variant": return withBody(request, savedToolVariantRequestSchema, (body) => answer(saveVariant(deps, first, body), 201));
    default: return undefined;
  }
}
