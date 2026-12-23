import {
  machineSurfaceOf,
  personOnlyRefusal,
  screenReportSchema,
  screenTakeOverSchema,
  workspaceClientIdSchema,
  type Instant,
} from "@clarkcant/contracts";

import type { NodeServices } from "../services.ts";
import { screensOf } from "../workspace-screens.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail, json, readJson } from "./http.ts";

/**
 * The person's open screens.
 *
 *   PUT    /workspace/screens/:clientId            this screen is here, and what the others are doing
 *   POST   /workspace/screens/:clientId/take-over  the person goes on talking here
 *   DELETE /workspace/screens/:clientId            this page was closed
 *
 * Bodies and answers are in `packages/contracts/src/workspace-screens.ts`. The dependency is the node's memory of its
 * screens and no more: moving the voice from one screen to another starts no turn, sends no message and approves
 * nothing. The screen that is told to let go does so itself, and the one that takes over opens its own microphone,
 * with its own browser's permission.
 */
export function handleWorkspaceScreenRoutes(deps: {
  services: Pick<NodeServices, "runtime">;
  request: GatewayRequest;
  segments: string[];
  at: () => string;
}): GatewayResponse | undefined {
  const { request, segments } = deps;
  if (segments[0] !== "workspace" || segments[1] !== "screens") return undefined;
  const { method } = request;
  // The relays refuse this before it gets here; a request a machine surface marked is refused here too.
  const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
  if (surface !== undefined) {
    const refusal = personOnlyRefusal(surface, method, request.path);
    return fail(403, refusal.code, refusal.message, { surface });
  }
  const clientId = workspaceClientIdSchema.safeParse(segments[2]);
  if (!clientId.success) return fail(400, "INVALID_SCHEMA", `clientId: ${clientId.error.issues[0]?.message ?? "invalid"}`);
  const screens = screensOf(deps.services.runtime);
  // SAFETY: the gateway's clock is `nowInstant` or a test's injected instant.
  const at = deps.at() as Instant;

  if (segments.length === 3 && method === "DELETE") {
    screens.leave(clientId.data);
    return json(200, { v: 1 });
  }
  if (segments.length === 3 && method === "PUT") {
    const body = readJson(request);
    if (!body.ok) return body.response;
    const report = screenReportSchema.safeParse(body.value);
    return report.success ? json(200, screens.report(clientId.data, report.data, at)) : invalid(report.error);
  }
  if (segments.length === 4 && segments[3] === "take-over" && method === "POST") {
    const body = readJson(request);
    if (!body.ok) return body.response;
    const asked = screenTakeOverSchema.safeParse(body.value);
    return asked.success ? json(200, screens.takeOver(clientId.data, asked.data.shape, at)) : invalid(asked.error);
  }
  if (segments.length === 3 || (segments.length === 4 && segments[3] === "take-over")) {
    return fail(405, "METHOD_NOT_ALLOWED", "a screen reports with PUT, takes over with POST /take-over and leaves with DELETE");
  }
  return fail(404, "NOT_FOUND", "no such screen route");
}

function invalid(error: { issues: readonly { path: PropertyKey[]; message: string }[] }): GatewayResponse {
  const issue = error.issues[0];
  return fail(400, "INVALID_SCHEMA", `${issue?.path.map(String).join(".") || "request"}: ${issue?.message ?? "invalid"}`);
}
