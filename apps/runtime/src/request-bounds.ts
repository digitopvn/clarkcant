import type { GatewayRequest, GatewayResponse } from "./routes/http.ts";
import { bearer, fail } from "./routes/http.ts";
import { routeAccess } from "./routes/access.ts";
import { type AuthorizationServices, identifyCaller, sessionEnded } from "./authorization.ts";
import { type PairingDeps, authenticatePeer } from "./peers.ts";

/**
 * What the transport decides about a request before any route sees it, for a caller that has not shown who it is.
 */

/**
 * How much of a body the node holds for a caller it does not know: 256 KiB.
 *
 * A sign-in, a pairing claim and every other thing a stranger may send fit in a few of these. A caller with a credential
 * is held to its route's own ceiling (`bodyLimitForPath`), which is what lets a signed-in person upload a file.
 */
export const UNKNOWN_CALLER_BODY_LIMIT = 256 * 1024;

/**
 * The address a request line names, or nothing for one that names no path here. `//` names a host and no path, and a
 * path behind another host's name would not be the one a proxy in front of this node decided about.
 */
export function requestTarget(raw: string | undefined, origin = "http://localhost"): URL | undefined {
  const target = raw ?? "/";
  if (target.startsWith("//")) return undefined;
  try {
    return new URL(target, origin);
  } catch {
    return undefined;
  }
}

export function badRequestTarget(): GatewayResponse {
  return fail(400, "BAD_REQUEST_TARGET", "the request line names no path on this node");
}

/** In the shape the transport has always answered a body over a route's ceiling with. */
export function bodyTooLarge(path: string, limit: number): GatewayResponse {
  return { status: 413, body: { error: { code: "PAYLOAD_TOO_LARGE", message: `a request to ${path} may carry at most ${limit} bytes` } } };
}

/**
 * The answer for a body past `UNKNOWN_CALLER_BODY_LIMIT` from a caller that shows no credential, or nothing when it does.
 *
 * It is what the route would have said once the whole body had arrived: a browser whose session ended is told that, not
 * that its file is too large. A signed delivery proves itself by a signature over the body, so its route's own ceiling
 * (`ownCeiling`) is the bound there.
 */
export function refuseUnknownCaller(
  services: AuthorizationServices & { runtime: Pick<PairingDeps, "db"> },
  request: { path: string; headers: GatewayRequest["headers"]; ownCeiling: boolean },
): GatewayResponse | undefined {
  const access = routeAccess(request.path);
  if (access === "own-credential" && request.ownCeiling) return undefined;
  const presented = bearer(request.headers);
  const who = identifyCaller(services, request.headers, presented);
  if (who.ok) return undefined;
  if (access === "own-credential" && authenticatePeer({ db: services.runtime.db }, presented) !== undefined) return undefined;
  return access === "public" || access === "own-credential"
    ? bodyTooLarge(request.path, UNKNOWN_CALLER_BODY_LIMIT)
    : sessionEnded(who.ended);
}
