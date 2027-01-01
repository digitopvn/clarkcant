/**
 * Who may call each family of routes.
 *
 * The gateway has one check for the owner's bearer, and it covers every route behind it whether anyone thought about
 * the route or not. A browser session is different: it is a second kind of caller, and a new route should not become
 * reachable from a signed-in browser because nobody decided. So every family is listed here with who it answers, and a
 * family that is not listed is refused to browsers. A test reads the route modules and fails when one matches a
 * family this table does not name.
 *
 * The longest matching prefix decides, so a family can be open to browsers while one route in it is not.
 */

export type RouteAccess =
  /** Answered to anyone. Says nothing about this node or its owner. */
  | "public"
  /** Answered before the bearer check to a caller that proves itself another way, which the route checks itself. */
  | "own-credential"
  /** The person: the owner's bearer, or a browser they signed in. */
  | "person"
  /** The owner's bearer only: what would let a browser session outgrow itself, or is a program's surface. */
  | "owner-token";

export interface RouteRule {
  prefix: string;
  access: RouteAccess;
}

const family = (access: RouteAccess, ...prefixes: string[]): RouteRule[] => prefixes.map((prefix) => ({ prefix, access }));

export const ROUTE_ACCESS: readonly RouteRule[] = [
  ...family(
    "public",
    "/health",
    "/.well-known/clarkcant.json",
    "/openapi.json",
    // The node's own web build: public code, with no data in it.
    "/",
    "/index.html",
    "/favicon.svg",
    "/theme-init.js",
    "/widget-runtime.js",
    "/assets",
  ),
  ...family(
    "own-credential",
    // A browser signing in, asking whether it is, and signing out: a code, or its cookie and proof.
    "/web-session",
    // Another node: a token derived for that pairing.
    "/peers/claim",
    "/peers/messages",
    "/peers/capabilities",
    "/peers/artifacts",
    "/peers/readiness",
    "/peers/tasks",
    "/peers/scene-items",
    "/peers/ended",
    // Names the invitation the pairing came from.
    "/peers/withdrawn",
    // A signature over the delivery.
    "/signals/github",
    "/signals/webhook",
    "/signals/package",
    // A provider sending the person back: the single-use state this node issued.
    "/connections/callback",
    // A package's own files, by a grant naming that package. The grant is minted for a signed-in page.
    "/frame",
  ),
  ...family(
    "owner-token",
    // A program's way in. A browser session is a person's.
    "/mcp",
    // A session that could mint codes could outlive its own revocation.
    "/web-sessions/codes",
  ),
  ...family(
    "person",
    "/web-sessions",
    "/environment",
    "/events",
    "/activity",
    "/app-intents",
    "/appearance",
    "/attachments",
    "/artifacts",
    "/automations",
    "/autonomy",
    "/background-sessions",
    "/backups",
    "/browser-token-fixture",
    "/calendar",
    "/capabilities",
    "/changelog",
    "/coding-agents",
    "/command",
    "/composer",
    "/connections",
    "/control-sessions",
    "/conversations",
    "/credentials",
    "/datasets",
    "/decision-provider",
    "/effects",
    "/extensions",
    "/feedback",
    "/frame-grant-fixture",
    "/grants",
    "/image-edits",
    "/images",
    "/improvements",
    "/inbox",
    "/library",
    "/map-tiles",
    "/memory",
    "/mesh",
    "/model",
    "/model-pool",
    "/node",
    "/packages",
    "/peers",
    "/permission-grants",
    "/pi-settings",
    "/preferences",
    "/previews",
    "/providers",
    "/readiness",
    "/saved-tools",
    "/search",
    "/signals",
    "/skill-revisions",
    "/stop",
    "/suggestions",
    "/tasks",
    "/terminals",
    "/themes",
    "/tools",
    "/update-check-fixture",
    "/voice",
    "/voice-fixture",
    "/voice-live",
    "/widget-dev",
    "/work",
    "/workspace",
    // Which of the person's screens are open, and which has the microphone. A signed-in browser is one of them.
    "/workspace/screens",
  ),
];

/** Who a path answers, or `undefined` for a path no rule names. */
export function routeAccess(path: string): RouteAccess | undefined {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) return "public";
  let best: { length: number; access: RouteAccess } | undefined;
  for (const rule of ROUTE_ACCESS) {
    const named = rule.prefix.split("/").filter((segment) => segment.length > 0);
    if (named.length === 0 || named.length > segments.length) continue;
    if (named.every((segment, index) => segment === segments[index]) && named.length > (best?.length ?? 0)) {
      best = { length: named.length, access: rule.access };
    }
  }
  return best?.access;
}
