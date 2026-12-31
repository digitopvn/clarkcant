import { type Instant, automationStateRequestSchema, signalInputSchema } from "@clarkcant/contracts";
import { ingestSignal, listAutomations } from "@clarkcant/core";
import { getPersistentIntent } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "../app-intents.ts";
import { changeAutomation } from "../automation-tools.ts";
import { ownedResources } from "../preflight.ts";

import type { NodeServices } from "../services.ts";
import { type GatewayRequest, type GatewayResponse, fail, json, readJson } from "./http.ts";

/**
 * Signals in, and the standing requests they answer.
 *
 *   POST /signals        one signal: { source, topic, subject?, payload, occurredAt, dedupeKey, provenance? }
 *   GET  /automations    the owner's automations, each with what it did lately
 *   POST /automations/:id/state    { state: "active" | "paused" | "removed" }, the person's own buttons
 *
 * A signal is recorded and answered `202` before anything is matched: the source is told it was heard, and the node
 * does the work durably afterwards. The same `(source.sourceId, dedupeKey)` sent again is `200` with the signal that was
 * already recorded, never a second one — every source delivers at least once, and that is not an error.
 *
 * Behind the gateway's bearer check like every route after it. Timer and system signals are the node's own and are
 * refused here, so nothing outside the node can fire an automation's timer or claim to be the node.
 */
export interface SignalRouteDeps {
  services: Pick<NodeServices, "runtime" | "conductor" | "automation" | "projects" | "peerDelivery" | "taskDispatch">;
  request: GatewayRequest;
  segments: string[];
  at: () => string;
}

export function handleSignalRoutes(deps: SignalRouteDeps): GatewayResponse | undefined {
  const { services, request, segments } = deps;
  if (segments[0] !== "signals" && segments[0] !== "automations") return undefined;
  if (segments[0] === "automations" && segments.length === 3 && segments[2] === "state") return setAutomationState(deps, decodeURIComponent(segments[1] ?? ""));
  if (segments.length !== 1) return fail(404, "NOT_FOUND", `no handler for ${request.method} ${request.path}`);

  if (segments[0] === "automations") {
    if (request.method !== "GET") return fail(405, "METHOD_NOT_ALLOWED", "automations are read with GET");
    const principalId = services.runtime.identity.ownerPrincipalId;
    return json(200, { automations: listAutomations({ db: services.runtime.db }, principalId) });
  }

  if (request.method !== "POST") return fail(405, "METHOD_NOT_ALLOWED", "a signal is sent with POST");
  const body = readJson(request);
  if (!body.ok) return body.response;
  const parsed = signalInputSchema.safeParse(body.value);
  if (!parsed.success) {
    return fail(
      400,
      "INVALID_SCHEMA",
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  if (parsed.data.source.kind === "timer" || parsed.data.source.kind === "system") {
    return fail(403, "SOURCE_RESERVED", `${parsed.data.source.kind} signals come from this node itself and cannot be sent to it`);
  }
  const recorded = ingestSignal(
    {
      db: services.runtime.db,
      nodeId: services.runtime.identity.nodeId,
      // SAFETY: the gateway's clock is `nowInstant` or a test's injected instant, typed as a string for every family.
      now: () => deps.at() as Instant,
      newId: services.conductor.newId,
    },
    parsed.data,
  );
  if (!recorded.ok) return fail(recorded.code === "SIGNAL_TOO_LARGE" ? 413 : 400, recorded.code, recorded.message);
  services.automation?.kick();
  return json(recorded.created ? 202 : 200, { signalId: recorded.signalId, duplicate: !recorded.created });
}

/** The person's own pause, resume or removal, through the same function the agent's `update_automation` calls. */
function setAutomationState(deps: SignalRouteDeps, intentId: string): GatewayResponse {
  const { services, request } = deps;
  if (request.method !== "POST") return fail(405, "METHOD_NOT_ALLOWED", "an automation's state is set with POST");
  const body = readJson(request);
  if (!body.ok) return body.response;
  const parsed = automationStateRequestSchema.safeParse(body.value);
  if (!parsed.success) return fail(400, "INVALID_SCHEMA", "state must be active, paused or removed");
  const { identity, db, dataDir } = services.runtime;
  const now = (): Instant => deps.at() as Instant;
  const en = preferredAppIntentLocale({ db, now }, identity.ownerPrincipalId) === "en";
  const intent = getPersistentIntent(db, intentId);
  if (intent === undefined || intent.principalId !== identity.ownerPrincipalId || intent.state === "removed") {
    return fail(404, "AUTOMATION_NOT_FOUND", en ? "That automation is no longer here." : "Việc tự động đó không còn nữa.");
  }
  const changed = changeAutomation(
    {
      db,
      nodeId: identity.nodeId,
      principalId: identity.ownerPrincipalId,
      ownerPrincipalId: identity.ownerPrincipalId,
      conversationId: intent.conversationId,
      now,
      newId: services.conductor.newId,
      ownedRoots: () => ownedResources([...services.projects.roots(), dataDir, process.cwd()]).roots,
      kick: () => services.automation?.kick(),
      kickDelivery: () => services.peerDelivery?.kick(),
      taskDispatch: () => services.taskDispatch,
      dataDir,
      fingerprint: identity.fingerprint,
    },
    intentId,
    { state: parsed.data.state },
    { personPressed: true },
  );
  if (!changed.ok) {
    console.error(`automation ${intentId} was not changed: ${changed.text}`);
    return fail(409, "AUTOMATION_UNCHANGED", en
      ? "Couldn't change that from here. Ask Clark in the conversation where you set it up."
      : "Không đổi được từ đây. Hãy nhờ Clark trong cuộc trò chuyện nơi bạn đã tạo nó.");
  }
  return json(200, { intentId, state: parsed.data.state });
}
