import { WEB_SESSION_ABSOLUTE_MS, WEB_SESSION_ERRORS, WEB_SESSION_IDLE_MS, WEB_SESSION_PROTOCOL, WEB_SIGN_IN_CODE_TTL_MS } from "@clarkcant/contracts";

/**
 * Browser access, described for tools: how a page signs in, and the routes it does so with.
 *
 * Static and public like the documents it is part of (`open-interfaces.ts`): it says how a node lets a browser in and
 * nothing about whether this one has.
 */

const DAY_MS = 24 * 60 * 60_000;

export const BROWSER_SESSIONS = {
  page: "/",
  session: "/web-session",
  protocol: WEB_SESSION_PROTOCOL,
  codeFrom: "clarkcant web code",
  code: { uses: 1, minutes: WEB_SIGN_IN_CODE_TTL_MS / 60_000 },
  lifetime: { idleDays: WEB_SESSION_IDLE_MS / DAY_MS, absoluteDays: WEB_SESSION_ABSOLUTE_MS / DAY_MS },
  // A browser holds neither the node's token nor anything a script on another site can use.
  credential: "an HttpOnly cookie together with a page proof sent as the bearer; the cookie is the secret, since GET /web-session answers it with the proof",
} as const;

interface Helpers {
  ok: (description: string) => Record<string, unknown>;
  refusal: (description: string) => Record<string, unknown>;
  refusals: Record<string, unknown>;
}

export function browserAccessPaths({ ok, refusal, refusals }: Helpers): Record<string, unknown> {
  const codeRef = { name: "ref", in: "path", required: true, schema: { type: "string", pattern: "^[A-Za-z0-9_-]{43}$" } };
  const wrongAddress = refusal(
    `${WEB_SESSION_ERRORS.hostRefused} for a name this node was not given (--public-origin), ${WEB_SESSION_ERRORS.originRefused} for a page of another site`,
  );
  return {
    "/web-session": {
      get: {
        summary: "Whether this browser is signed in",
        description:
          "Answered to anyone, and says nothing about the node to a browser that is not signed in: { signedIn: false, " +
          "protocol, ended }, where ended says why an earlier session is over (none, expired, revoked, signed-out, " +
          "wrong-workspace). A signed-in browser gets { signedIn: true, protocol, proof, session }. The page sends proof " +
          "as the bearer of its requests; it is worth nothing without the browser's cookie.",
        security: [],
        responses: { "200": ok("State"), "403": wrongAddress },
      },
      post: {
        summary: "Sign this browser in with a single-use code",
        description:
          "{ version, code, label? }: version is one this node speaks (protocol.min to protocol.max on GET), code comes " +
          "from `clarkcant web code`. Sets the session cookie and answers as GET does. Only from the node's own page.",
        security: [],
        responses: {
          "201": ok("Signed in"),
          "400": refusals["400"],
          "403": refusal(
            `${WEB_SESSION_ERRORS.codeUnknown}, ${WEB_SESSION_ERRORS.codeUsed} or ${WEB_SESSION_ERRORS.codeExpired}; or, ` +
              `whatever the code, ${WEB_SESSION_ERRORS.hostRefused} or ${WEB_SESSION_ERRORS.originRefused}`,
          ),
          "409": refusal(`${WEB_SESSION_ERRORS.versionUnsupported}, with the protocol this node speaks`),
          "429": refusal(`${WEB_SESSION_ERRORS.tooManyAttempts}, with retryAfterSeconds`),
        },
      },
      delete: { summary: "Sign this browser out", responses: { "200": ok("Signed out"), "401": refusals["401"], "403": wrongAddress } },
    },
    "/web-sessions": {
      get: {
        summary: "Browsers signed in to this node",
        description:
          "{ sessions: [{ sessionId, workspaceId, label, createdAt, lastSeenAt, idleExpiresAt, expiresAt, current }], openAt? }. " +
          "openAt is only in the answer to the owner's token: the address a phone can open this node's page at, or null when only this computer can.",
        responses: { "200": ok("Sessions"), ...refusals },
      },
      delete: {
        summary: "Sign every browser out",
        description: "Their event streams and sockets close at once. keep=current spares the browser that asks.",
        parameters: [{ name: "keep", in: "query", required: false, schema: { type: "string", enum: ["current"] } }],
        responses: { "200": ok("{ ended }: how many"), ...refusals },
      },
    },
    "/web-sessions/{sessionId}": {
      delete: {
        summary: "Sign one browser out, closing what it has open",
        parameters: [{ name: "sessionId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": ok("{ ended }"), ...refusals },
      },
    },
    "/web-sessions/codes": {
      post: {
        summary: "Make a sign-in code",
        description:
          "{ label? } names the browser it is for. Answers { code, ref, expiresAt, workspaceId, links }. The owner's token " +
          `only: a signed-in browser gets 403 ${WEB_SESSION_ERRORS.notForBrowsers}, so a session cannot outlive its own revocation.`,
        responses: { "201": ok("A code"), "403": refusal(WEB_SESSION_ERRORS.notForBrowsers), ...refusals },
      },
    },
    "/web-sessions/codes/{ref}": {
      get: {
        summary: "Whether a sign-in code was used",
        description: '{ state }: "waiting", "used" or "expired". ref is the name the code was made with, never the code. The owner\'s token only.',
        parameters: [codeRef],
        responses: { "200": ok("State"), "403": refusal(WEB_SESSION_ERRORS.notForBrowsers), "404": refusal("CODE_NOT_FOUND"), ...refusals },
      },
      delete: {
        summary: "Take back a sign-in code nobody has used",
        description: '{ state }: "withdrawn", or "used" when a browser was let in with it first. The owner\'s token only.',
        parameters: [codeRef],
        responses: { "200": ok("State"), "403": refusal(WEB_SESSION_ERRORS.notForBrowsers), "404": refusal("CODE_NOT_FOUND"), ...refusals },
      },
    },
    "/environment": {
      get: {
        summary: "What the node itself has to work with",
        description:
          "{ version, node, workspaceId, headless, resources: { projects, commands, terminals, model, voice }, pairedNodes }. " +
          "Only this node and the computers paired with it: what a connected browser offers is the browser's to say.",
        responses: { "200": ok("Environment"), ...refusals },
      },
    },
    "/attachments": {
      post: {
        summary: "Upload a file for a message of one conversation",
        description:
          "{ conversationId, filename, mime, contentBase64, uploadId? }. uploadId is the caller's own name for the transfer " +
          "(8 to 80 letters, digits, '.', '_' or '-'), which cancels it below. The answer names the file by attachmentRef, " +
          "never by a path on the node.",
        responses: { "201": ok("Stored"), ...refusals, "409": refusal("UPLOAD_CANCELLED: cancelled before it was stored; nothing was kept") },
      },
    },
    "/attachments/uploads/{uploadId}": {
      delete: {
        summary: "Cancel an upload, whether or not the node has finished reading it",
        description: "Answers { cancelled, removed }. A file a message already carries is kept.",
        parameters: [{ name: "uploadId", in: "path", required: true, schema: { type: "string", pattern: "^[A-Za-z0-9._-]{8,80}$" } }],
        responses: { "200": ok("Cancelled"), ...refusals },
      },
    },
  };
}
