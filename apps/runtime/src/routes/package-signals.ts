import type { Instant } from "@clarkcant/contracts";
import { ingestSignal } from "@clarkcant/core";
import { createDeclaredAdapter, type SourceDelivery } from "@clarkcant/signal-sources";

import { packageSignalSources } from "../package-signal-sources.ts";
import { createSecretBroker } from "../secret-broker.ts";
import { AttemptThrottle } from "../sign-in-throttle.ts";
import type { NodeServices } from "../services.ts";
import { type GatewayRequest, type GatewayResponse, fail, json } from "./http.ts";

/**
 * A delivery to a signal source an installed package declares.
 *
 *   POST /signals/package/<packageId>/<source>    the provider's own JSON, signed as the package declares
 *
 * Answered before the node's token check, like the other signed webhooks: the shared secret stands in for the token.
 * A source that is not installed, not hosted or has no secret set is not found, alike, and records nothing.
 */

export const PACKAGE_SIGNAL_PATH_PREFIX = "/signals/package/";

export interface PackageSignalRouteDeps {
  services: Pick<NodeServices, "runtime" | "conductor" | "automation">;
  request: GatewayRequest;
  at: () => string;
}

/** Refused deliveries one address may make in a minute. A sender with the right secret never adds to it. */
export const PACKAGE_SIGNAL_REFUSALS_PER_MINUTE = 30;
const throttles = new WeakMap<object, AttemptThrottle>();

export function handlePackageSignalRoute(deps: PackageSignalRouteDeps): GatewayResponse | undefined {
  const { services, request } = deps;
  if (!request.path.startsWith(PACKAGE_SIGNAL_PATH_PREFIX)) return undefined;
  const [packageId, facetId, ...rest] = request.path.slice(PACKAGE_SIGNAL_PATH_PREFIX.length).split("/");
  if (!packageId || !facetId || rest.length > 0) return fail(404, "NOT_FOUND", `no handler for ${request.method} ${request.path}`);
  if (request.method !== "POST") return fail(405, "METHOD_NOT_ALLOWED", "a webhook delivers with POST");

  const { runtime } = services;
  // SAFETY: the gateway's clock is `nowInstant` or a test's injected instant, typed as a string for every family.
  const now = (): Instant => deps.at() as Instant;
  // Only refusals are counted and limited: behind one proxy or tunnel every sender shares an address, so a correctly
  // signed delivery is verified and accepted however many others were refused. The source cache bounds the cost.
  let throttle = throttles.get(runtime.db);
  if (throttle === undefined) throttles.set(runtime.db, (throttle = new AttemptThrottle(PACKAGE_SIGNAL_REFUSALS_PER_MINUTE)));
  const client = request.remoteAddress ?? "unknown";
  const atMs = Date.parse(deps.at());
  const refused = (response: GatewayResponse): GatewayResponse => {
    const wait = throttle.waitSeconds(client, atMs);
    if (wait > 0) return fail(429, "TOO_MANY_REFUSED", `too many refused deliveries; try again in ${String(wait)} seconds`);
    throttle.failed(client, atMs);
    return response;
  };
  const unknown = () => refused(fail(404, "SIGNAL_SOURCE_UNKNOWN", "no signal source is set up under this name"));
  const source = packageSignalSources(
    { db: runtime.db, nodeId: runtime.identity.nodeId, dataDir: runtime.dataDir },
    packageId,
  ).find((candidate) => candidate.facetId === facetId);
  // A polled source takes no delivery: nothing it says could be checked.
  if (source === undefined || source.document.verify === undefined) return unknown();

  const adapter = createDeclaredAdapter(source, deps.at);
  const delivery: SourceDelivery = { headers: request.headers, rawBody: request.rawBody ?? Buffer.from(request.body, "utf8") };
  // The secret goes from the store into the comparison and nowhere else; the package never holds it.
  const checked = createSecretBroker({ db: runtime.db, principalId: runtime.identity.ownerPrincipalId, now }).withSecret(
    { name: source.secretName, consumer: source.consumer },
    (secret) => adapter.verify(delivery, secret),
  );
  if (!checked.ok) {
    return checked.code === "SECRET_NOT_FOUND"
      ? unknown()
      : fail(503, "WEBHOOK_NOT_USABLE", `this node cannot use the secret for this source to check deliveries (${checked.code})`);
  }
  if (!checked.result.ok) return refused(fail(401, "SIGNATURE_INVALID", checked.result.reason));

  const normalized = adapter.normalize(delivery, { selfLogins: [], now: () => deps.at() });
  if (normalized.kind !== "signal") {
    return normalized.kind === "invalid" ? fail(400, "DELIVERY_INVALID", normalized.reason) : json(200, { ignored: true });
  }
  const recorded = ingestSignal(
    { db: runtime.db, nodeId: runtime.identity.nodeId, now, newId: services.conductor.newId },
    normalized.signal,
  );
  if (!recorded.ok) return fail(recorded.code === "SIGNAL_TOO_LARGE" ? 413 : 400, recorded.code, recorded.message);
  services.automation?.kick();
  return json(recorded.created ? 202 : 200, { signalId: recorded.signalId, duplicate: !recorded.created });
}
