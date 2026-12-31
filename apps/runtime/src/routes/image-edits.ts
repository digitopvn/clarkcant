import {
  imageEditDecisionRequestSchema,
  imageEditKeyRequestSchema,
  imageEditRequestSchema,
  machineSurfaceOf,
  personOnlyRefusal,
  usesCopiesOrParts,
} from "@clarkcant/contracts";
import type { z } from "zod";

import { removeImageEditKey, storeImageEditKey } from "../application/credential-vault.ts";
import {
  checkImageEdit,
  decideOnImageEdit,
  imageEditProviderOf,
  imageEditSetup,
  imageEditView,
  readImageEdit,
  readImageEditResult,
  readImageEdits,
  submitImageEdit,
} from "../application/image-edits.ts";
import type { NodeServices } from "../services.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail, json, readJson } from "./http.ts";

/**
 * Photo edits an image service carries out: what the photo editor calls.
 *
 *   GET    /image-edits/provider           who the service is, what it is sent, what it lists as its price, and whether a
 *                                          key is saved and the owner has allowed it. Never anything of the key. With
 *                                          `?copies=1` also that this node takes a PNG copy and a part of a version.
 *   PUT    /image-edits/key                { provider, value }: save that service's key, for its adapter only.
 *   DELETE /image-edits/key                remove it.
 *   POST   /image-edits                    an `ImageEditRequest`. 202 when it was written down and is being sent; 200 with
 *                                          what became of it when the same request was sent before. Never sent twice.
 *   GET    /image-edits?conversation=|attachment=   the owner's edits there, newest first. Without `copies=1` those a page
 *                                          from before copies and parts could not read are left out, not sent to break it.
 *   GET    /image-edits/:id                one edit, with its lineage.
 *   GET    /image-edits/:id/result         the finished picture.
 *   POST   /image-edits/:id/check          ask the service what became of an edit whose outcome is unknown.
 *   POST   /image-edits/:id/decision       { decision }: what the person did with the outcome.
 *
 * The allowance itself is the registered preference `images.editProvider`, written through `PUT /preferences/…`. Every
 * write here is person-only (`isPersonOnlyRoute`): an AI client that could send a photo, or repeat one, would be
 * spending the person's money and handing out their picture on its own say.
 */
export interface ImageEditRouteDeps {
  services: NodeServices;
  request: GatewayRequest;
  segments: string[];
}

function parsed<T extends z.ZodType>(request: GatewayRequest, schema: T): { ok: true; value: z.infer<T> } | { ok: false; response: GatewayResponse } {
  const body = readJson(request);
  if (!body.ok) return body;
  const result = schema.safeParse(body.value);
  if (result.success) return { ok: true, value: result.data };
  // The path and the rule, never the value: a field here can hold a whole picture or a key.
  const issue = result.error.issues[0];
  return { ok: false, response: fail(400, "INVALID_SCHEMA", `${issue?.path.join(".") || "request"}: ${issue?.message ?? "invalid"}`) };
}

export function handleImageEditRoutes(deps: ImageEditRouteDeps): GatewayResponse | undefined {
  const { services, request, segments } = deps;
  if (segments[0] !== "image-edits") return undefined;
  const { method } = request;
  // The relay and the MCP server already refuse these paths; refusing them here too keeps the press the person's own.
  const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
  if (method !== "GET" && surface !== undefined) {
    const refusal = personOnlyRefusal(surface, method, request.path);
    return fail(403, refusal.code, refusal.message);
  }

  // Read only where it is used, so no other route of this family looks at the query.
  const takesCopies = (): boolean => request.query["copies"] === "1";
  if (segments.length === 1) {
    if (method === "GET") {
      const conversationId = request.query["conversation"];
      const attachmentId = request.query["attachment"];
      if (!conversationId && !attachmentId) return fail(400, "INVALID_SCHEMA", "name a conversation or an attachment");
      const edits = readImageEdits(services, { ...(conversationId ? { conversationId } : {}), ...(attachmentId ? { attachmentId } : {}) });
      return json(200, { edits: takesCopies() ? edits : edits.filter((edit) => !usesCopiesOrParts(edit)) });
    }
    if (method !== "POST") return fail(405, "METHOD_NOT_ALLOWED", "an edit is sent with POST");
    const body = parsed(request, imageEditRequestSchema);
    if (!body.ok) return body.response;
    const sent = submitImageEdit(services, body.value);
    return sent.ok ? json(sent.created ? 202 : 200, { edit: sent.edit }) : fail(sent.status, sent.code, sent.message);
  }

  if (segments[1] === "provider" && segments.length === 2) {
    return method === "GET" ? json(200, { ...imageEditSetup(services), ...(takesCopies() && { copies: true }) }) : fail(405, "METHOD_NOT_ALLOWED", "the image service is only read here");
  }
  if (segments[1] === "key" && segments.length === 2) return keyRoute(deps);

  const record = readImageEdit(services, segments[1] ?? "");
  if (record === undefined) return fail(404, "IMAGE_EDIT_NOT_FOUND", "no such photo edit");
  if (segments.length === 2) {
    return method === "GET" ? json(200, { edit: imageEditView(services, record) }) : fail(405, "METHOD_NOT_ALLOWED", "an edit is read with GET");
  }
  if (segments.length !== 3) return fail(404, "NOT_FOUND", `no photo edit handler for ${method} ${request.path}`);
  switch (`${method} ${segments[2] ?? ""}`) {
    case "GET result": {
      const bytes = readImageEditResult(services, record);
      if (bytes === undefined) return fail(404, "IMAGE_EDIT_NO_RESULT", "this node holds no result for that edit");
      return { status: 200, body: null, binary: { bytes, contentType: "image/png", cache: "private", headers: { "x-content-type-options": "nosniff" } } };
    }
    case "POST check": {
      const checked = checkImageEdit(services, record);
      return checked.ok ? json(202, { edit: checked.edit }) : fail(checked.status, checked.code, checked.message);
    }
    case "POST decision": {
      const body = parsed(request, imageEditDecisionRequestSchema);
      if (!body.ok) return body.response;
      const decided = decideOnImageEdit(services, record, body.value.decision);
      return decided.ok ? json(200, { edit: decided.edit }) : fail(decided.status, decided.code, decided.message);
    }
    default:
      return fail(404, "NOT_FOUND", `no photo edit handler for ${method} ${request.path}`);
  }
}

function keyRoute(deps: ImageEditRouteDeps): GatewayResponse {
  const { runtime, conductor } = deps.services;
  const { offer } = imageEditProviderOf(deps.services);
  const vault = { db: runtime.db, ownerPrincipalId: runtime.identity.ownerPrincipalId, nodeId: runtime.identity.nodeId, newId: conductor.newId };
  switch (deps.request.method) {
    case "PUT": {
      const body = parsed(deps.request, imageEditKeyRequestSchema);
      if (!body.ok) return body.response;
      const value = body.value.value.trim();
      if (body.value.provider !== offer.id) return fail(409, "IMAGE_EDIT_PROVIDER_CHANGED", "this node offers a different image service");
      if (value === "" || /\s/u.test(value)) return fail(400, "INVALID_SCHEMA", "value: a key is one word without spaces");
      storeImageEditKey(vault, { provider: offer.id, company: offer.company, host: offer.host, value });
      return json(200, imageEditSetup(deps.services));
    }
    case "DELETE":
      removeImageEditKey(vault, offer.id);
      return json(200, imageEditSetup(deps.services));
    default:
      return fail(405, "METHOD_NOT_ALLOWED", "the image service's key is entered or removed");
  }
}
