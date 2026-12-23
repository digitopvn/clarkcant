import { createHash } from "node:crypto";

import { WEB_SESSION_ERRORS, type WebSessionEnd } from "@clarkcant/contracts";

import { type Exposure, pageAddress } from "./exposure.ts";
import { routeAccess } from "./routes/access.ts";
import { type GatewayRequest, type GatewayResponse, bearer, fail, tokenMatches } from "./routes/http.ts";
import type { WebAccess, WebSessionIdentity } from "./web-sessions.ts";

/**
 * Who is calling.
 *
 * One decision for HTTP and for every socket. The owner's bearer is a program on the owner's machine or the desktop
 * app, and reaches everything. A browser session is a cookie and a page proof together, at a name this node answers
 * browsers on, and reaches what `routes/access.ts` says a person may reach. Anything else is nobody.
 */
export type Caller = { kind: "owner-token" } | { kind: "web-session"; session: WebSessionIdentity };

export interface AuthorizationServices {
  runtime: { identity: { localToken: string; nodeId: string } };
  webAccess: WebAccess;
  exposure: Exposure;
}

type Headers = GatewayRequest["headers"];

/**
 * The cookie's name, for this node and this kind of address.
 *
 * Cookies are shared by every port on a host name, so two nodes on one machine would overwrite each other's under one
 * name: the node's id is in it. `__Host-` is the browser's own promise that the cookie came over TLS from exactly this
 * host, which only an https address can have.
 */
export function sessionCookieName(nodeId: string, secure: boolean): string {
  const suffix = createHash("sha256").update(nodeId).digest("hex").slice(0, 10);
  return `${secure ? "__Host-" : ""}clarkcant_web_${suffix}`;
}

export function readCookie(headers: Headers, name: string): string | undefined {
  const raw = headers["cookie"];
  for (const part of (Array.isArray(raw) ? raw.join("; ") : (raw ?? "")).split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

export type CallerVerdict = { ok: true; caller: Caller } | { ok: false; ended: WebSessionEnd };

/**
 * The caller behind a credential presented with a set of headers: a request's own, or a socket's upgrade.
 *
 * `presented` is the bearer of a request or the token of a socket's first frame. For the owner it is the node's token;
 * for a browser it is the page proof, and the cookie comes in the headers, where the page's script never saw it.
 */
export function identifyCaller(services: AuthorizationServices, headers: Headers, presented: string | undefined): CallerVerdict {
  if (tokenMatches(services.runtime.identity.localToken, presented)) return { ok: true, caller: { kind: "owner-token" } };
  const address = pageAddress(services.exposure, headers);
  if (!address.ok) return { ok: false, ended: "none" };
  const cookieValue = readCookie(headers, sessionCookieName(services.runtime.identity.nodeId, address.secure));
  const found = services.webAccess.check({ cookieValue, proof: presented });
  return found.ok ? { ok: true, caller: { kind: "web-session", session: found.session } } : { ok: false, ended: found.ended };
}

const ENDED: Record<Exclude<WebSessionEnd, "none">, string> = {
  expired: "this browser's session expired; sign in again with a new code from `clarkcant web code`",
  revoked: "this browser's session was revoked; sign in again with a new code from `clarkcant web code`",
  "signed-out": "this browser signed out; sign in again with a new code from `clarkcant web code`",
  "wrong-workspace": "this browser is signed in to another workspace; sign in to this one with a new code",
};

export function sessionEnded(reason: WebSessionEnd): GatewayResponse {
  if (reason === "none") {
    // Identical for a missing and a wrong credential: distinguishing them would tell an attacker which half to work on.
    return fail(401, "UNAUTHENTICATED", "a valid bearer token is required for every command");
  }
  return fail(401, WEB_SESSION_ERRORS.ended, ENDED[reason], { reason });
}

/** Who an HTTP request is from, by the credential in its own headers. */
export function identifyRequest(services: AuthorizationServices, request: GatewayRequest): CallerVerdict {
  return identifyCaller(services, request.headers, bearer(request.headers));
}

/** The refusal for a route a browser session does not reach, or `undefined` for one it does. */
export function refusedToBrowsers(path: string): GatewayResponse | undefined {
  const access = routeAccess(path);
  if (access === "person" || access === "public") return undefined;
  return fail(403, WEB_SESSION_ERRORS.notForBrowsers, "this route answers the owner's own token, not a browser session");
}
