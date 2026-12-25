import { machineSurfaceOf, nowInstant, personOnlyRefusal } from "@clarkcant/contracts";
import { listInstalledPackages } from "@clarkcant/core";

import { readNodeDirectory } from "../application/widget-dev-store.ts";
import { placeInstalledWidget } from "../application/widget-placement.ts";
import { installedManifest } from "../package-resources.ts";
import type { NodeServices } from "../services.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, fail, json, readJson } from "./http.ts";

/**
 * POST /packages/widgets/place `{ conversationId, widgetId, packageId, requestId }`
 *
 * The person's own Add to conversation in the widget library. Person-only: a machine surface that wants a widget placed
 * asks Clark, whose `place_widget` it already has.
 */
export function handleWidgetPlacementRoute({
  services,
  request,
  segments,
}: {
  services: Pick<NodeServices, "runtime" | "conductor" | "serviceHost" | "search">;
  request: GatewayRequest;
  segments: string[];
}): GatewayResponse | undefined {
  if (segments.length !== 3 || segments[0] !== "packages" || segments[1] !== "widgets" || segments[2] !== "place") return undefined;
  if (request.method !== "POST") return undefined;
  const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
  if (surface !== undefined) {
    const refusal = personOnlyRefusal(surface, request.method, request.path);
    return fail(403, refusal.code, refusal.message, { surface });
  }
  const parsed = readJson(request);
  if (!parsed.ok) return parsed.response;
  const text = (value: unknown, max: number): string => (typeof value === "string" && value.length <= max ? value : "");
  const conversationId = text(parsed.value.conversationId, 128);
  const widgetId = text(parsed.value.widgetId, 200);
  const packageId = text(parsed.value.packageId, 1024);
  const requestId = text(parsed.value.requestId, 128);
  if (conversationId === "" || widgetId === "" || packageId === "" || requestId === "") {
    return fail(400, "INVALID_SCHEMA", "placing a widget needs conversationId, widgetId, packageId and requestId");
  }

  // The widget is titled with the package's own name, read from the copy that runs.
  const installed = listInstalledPackages({
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    now: nowInstant,
    newId: services.conductor.newId,
  }).find((candidate) => candidate.packageId === packageId);
  const manifest =
    installed === undefined
      ? "unreadable"
      : installedManifest(installed, services.runtime.dataDir, readNodeDirectory(services.runtime.dataDir));
  const name = manifest === "unreadable" ? widgetId : manifest.displayName;

  const outcome = placeInstalledWidget(services, { conversationId, widgetId, packageId, requestId, name });
  if (!outcome.ok) return fail(outcome.status, outcome.code, outcome.message);
  return json(outcome.created ? 201 : 200, {
    conversationId,
    messageId: outcome.messageId,
    instanceId: outcome.instanceId,
  });
}
