import {
  WEB_SESSION_ERRORS,
  WEB_SESSION_PROTOCOL,
  WEB_SIGN_IN_FRAGMENT,
  type WebSignInCode,
  formatSignInCode,
  isPersonOnlyRoute,
  machineSurfaceOf,
  personOnlyRefusal,
  webSessionExchangeSchema,
  webSessionProtocolFit,
  webSignInCodeRequestSchema,
} from "@clarkcant/contracts";

import { type AuthorizationServices, type Caller, readCookie, sessionCookieName } from "../authorization.ts";
import { clientAddress, pageAddress } from "../exposure.ts";
import { reachableEndpoint } from "../pairing-join.ts";
import { type GatewayRequest, type GatewayResponse, SURFACE_HEADER, bearer, fail, json, readJson } from "./http.ts";

/**
 * Signing a browser in and out, and the list of browsers that are.
 *
 * Before the bearer check, because the browser asking has nothing yet (`handleWebSessionRoute`):
 *
 *   GET    /web-session           whether this browser is signed in; hands a signed-in page its proof
 *   POST   /web-session           trade a single-use code for a session (`{ version, code, label? }`)
 *   DELETE /web-session           sign this browser out
 *
 * After it, for the person (`handleWebSessionsRoutes`):
 *
 *   GET    /web-sessions          every browser signed in to this node, and for the owner where a phone could open it
 *   DELETE /web-sessions/:id      end one, and close what it has open
 *   DELETE /web-sessions          end all of them; `?keep=current` spares the one asking
 *   POST   /web-sessions/codes    issue a sign-in code. The owner's bearer only: a browser session cannot let in another
 *   GET    /web-sessions/codes/:ref  whether it was used yet, for whoever is showing it
 *   DELETE /web-sessions/codes/:ref  take it back while nobody has used it
 */

const COOKIE_FLAGS = "Path=/; HttpOnly; SameSite=Strict";

type RouteServices = AuthorizationServices;

function setCookie(name: string, value: string, input: { secure: boolean; maxAgeSeconds: number }): string {
  return `${name}=${value}; ${COOKIE_FLAGS}; Max-Age=${String(input.maxAgeSeconds)}${input.secure ? "; Secure" : ""}`;
}

export function handleWebSessionRoute(deps: { services: RouteServices; request: GatewayRequest }): GatewayResponse | undefined {
  const { services, request } = deps;
  if (request.path !== "/web-session") return undefined;

  const address = pageAddress(services.exposure, request.headers);
  if (!address.ok) {
    return address.why === "host"
      ? fail(403, WEB_SESSION_ERRORS.hostRefused, "this node does not answer browsers at that address; start it with --public-origin https://<host> or open it on a loopback address")
      : fail(403, WEB_SESSION_ERRORS.originRefused, "a browser session can only be used by a page this node served itself");
  }
  const cookieName = sessionCookieName(services.runtime.identity.nodeId, address.secure);
  const cookieValue = readCookie(request.headers, cookieName);

  if (request.method === "GET") {
    const found = services.webAccess.byCookie(cookieValue);
    const mine = found.ok ? services.webAccess.describe(found.session.sessionId) : undefined;
    if (mine === undefined) {
      return { ...json(200, { signedIn: false, protocol: WEB_SESSION_PROTOCOL, ended: found.ok ? "expired" : found.ended }), cache: "no-store" };
    }
    return { ...json(200, { signedIn: true, protocol: WEB_SESSION_PROTOCOL, ...mine }), cache: "no-store" };
  }

  if (request.method === "POST") {
    if (machineSurfaceOf(request.headers[SURFACE_HEADER]) !== undefined) return refuseSurface(request);
    const body = readJson(request);
    if (!body.ok) return body.response;
    /*
     * The version is read on its own first. A page from another build may send a shape this one does not know, and
     * "the fields are wrong" would say nothing about the one thing the person can do, which is reload or upgrade.
     */
    const version = body.value["version"];
    if (typeof version === "number" && webSessionProtocolFit({ min: version, max: version }, WEB_SESSION_PROTOCOL) !== "ok") {
      return fail(
        409,
        WEB_SESSION_ERRORS.versionUnsupported,
        version > WEB_SESSION_PROTOCOL.max
          ? "this page is newer than the node it is talking to; upgrade the node, then reload the page"
          : "this page is older than the node it is talking to; reload the page",
        { protocol: WEB_SESSION_PROTOCOL },
      );
    }
    const parsed = webSessionExchangeSchema.safeParse(body.value);
    if (!parsed.success) return fail(400, "INVALID_SCHEMA", "signing in needs { version, code } and an optional label");

    const outcome = services.webAccess.signIn({
      typed: parsed.data.code,
      label: parsed.data.label,
      client: clientAddress(services.exposure, { remoteAddress: request.remoteAddress, headers: request.headers }),
    });
    if (!outcome.ok) {
      if (outcome.reason === "throttled") {
        return fail(429, WEB_SESSION_ERRORS.tooManyAttempts, `too many attempts; try again in ${String(outcome.retryAfterSeconds)} seconds`, {
          retryAfterSeconds: outcome.retryAfterSeconds,
        });
      }
      const refused = {
        unknown: [WEB_SESSION_ERRORS.codeUnknown, "that is not a code this node issued; check it, or ask for a new one"],
        used: [WEB_SESSION_ERRORS.codeUsed, "that code was already used; if it was not you, run `clarkcant web revoke --all`"],
        expired: [WEB_SESSION_ERRORS.codeExpired, "that code has expired; ask for a new one"],
      }[outcome.reason];
      return fail(403, refused[0] ?? "", refused[1] ?? "");
    }
    // Signing in again from a browser that already was replaces that session instead of leaving it behind, unlisted by anyone.
    const previous = services.webAccess.byCookie(cookieValue);
    if (previous.ok) services.webAccess.end(previous.session.sessionId, "signed-out");
    const lifetime = Math.floor((Date.parse(outcome.session.expiresAt) - Date.parse(outcome.session.createdAt)) / 1000);
    return {
      ...json(201, { signedIn: true, protocol: WEB_SESSION_PROTOCOL, proof: outcome.proof, session: outcome.session }),
      cache: "no-store",
      setCookie: setCookie(cookieName, outcome.cookieValue, { secure: address.secure, maxAgeSeconds: lifetime }),
    };
  }

  if (request.method === "DELETE") {
    const found = services.webAccess.check({ cookieValue, proof: bearer(request.headers) });
    if (!found.ok) return fail(401, "UNAUTHENTICATED", "this browser is not signed in");
    services.webAccess.end(found.session.sessionId, "signed-out");
    return {
      ...json(200, { signedIn: false, protocol: WEB_SESSION_PROTOCOL, ended: "signed-out" }),
      cache: "no-store",
      setCookie: setCookie(cookieName, "", { secure: address.secure, maxAgeSeconds: 0 }),
    };
  }

  return fail(405, "METHOD_NOT_ALLOWED", "use GET, POST or DELETE");
}

function refuseSurface(request: GatewayRequest): GatewayResponse {
  const surface = machineSurfaceOf(request.headers[SURFACE_HEADER]);
  const refusal = personOnlyRefusal(surface ?? "relay", request.method, request.path);
  return fail(403, refusal.code, refusal.message, { surface: refusal.surface });
}

export function handleWebSessionsRoutes(deps: {
  services: RouteServices;
  request: GatewayRequest;
  segments: string[];
  caller: Caller;
  /** Whether this node has a page to open. A link to a node that serves none would open nothing. */
  servesPage: boolean;
}): GatewayResponse | undefined {
  const { services, request, segments, caller } = deps;
  if (segments[0] !== "web-sessions") return undefined;
  if (machineSurfaceOf(request.headers[SURFACE_HEADER]) !== undefined && isPersonOnlyRoute(request.method, request.path)) {
    return refuseSurface(request);
  }
  const currentId = caller.kind === "web-session" ? caller.session.sessionId : undefined;

  if (segments.length === 1 && request.method === "GET") {
    const openAt = deps.servesPage ? (reachableEndpoint(services.exposure, request.headers.host) ?? null) : null;
    return { ...json(200, { sessions: services.webAccess.list(currentId), ...(currentId === undefined ? { openAt } : {}) }), cache: "no-store" };
  }
  if (segments.length === 1 && request.method === "DELETE") {
    const ended = services.webAccess.endAll(request.query.keep === "current" ? { except: currentId } : {});
    return json(200, { ended });
  }
  if (segments.length === 2 && segments[1] === "codes") {
    if (request.method !== "POST") return fail(405, "METHOD_NOT_ALLOWED", "use POST");
    const body = readJson(request);
    if (!body.ok) return body.response;
    const parsed = webSignInCodeRequestSchema.safeParse(body.value);
    if (!parsed.success) return fail(400, "INVALID_SCHEMA", "a code may carry a label of up to 80 characters and nothing else");
    const { code, ref, expiresAt } = services.webAccess.mintCode({ label: parsed.data.label });
    const answer: WebSignInCode = {
      code: formatSignInCode(code),
      ref,
      expiresAt,
      workspaceId: services.webAccess.workspaceId,
      links: deps.servesPage ? pageOrigins(services, request).map((origin) => `${origin}/#${WEB_SIGN_IN_FRAGMENT}=${formatSignInCode(code)}`) : [],
    };
    return { ...json(201, answer), cache: "no-store" };
  }
  if (segments.length === 3 && segments[1] === "codes") {
    if (request.method !== "GET" && request.method !== "DELETE") return fail(405, "METHOD_NOT_ALLOWED", "use GET or DELETE");
    const ref = segments[2] ?? "";
    const state = request.method === "GET" ? services.webAccess.codeState(ref) : services.webAccess.withdrawCode(ref);
    return state === undefined ? fail(404, "CODE_NOT_FOUND", "no sign-in code is known by that name") : { ...json(200, { state }), cache: "no-store" };
  }
  if (segments.length === 2 && request.method === "DELETE") {
    return services.webAccess.end(segments[1] ?? "", "revoked")
      ? json(200, { ended: 1 })
      : fail(404, "SESSION_NOT_FOUND", "no browser is signed in under that id");
  }
  return fail(405, "METHOD_NOT_ALLOWED", "browsers are listed with GET and ended with DELETE");
}

/** Where the page can be opened: the declared public origin, and the address this request came in on when a browser may use it. */
function pageOrigins(services: RouteServices, request: GatewayRequest): string[] {
  const here = pageAddress(services.exposure, { host: request.headers.host });
  const origins = [services.exposure.publicOrigin, here.ok ? here.origin : undefined];
  return [...new Set(origins.filter((origin): origin is string => origin !== undefined))];
}
