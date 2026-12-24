import { z } from "zod";

/**
 * A browser's own access to a node.
 *
 * A node has one long-lived bearer (`identity.json`), and everything a program does on the owner's machine is
 * authorized with it. A browser must never hold that value: it would sit in a URL, in history and in script-readable
 * storage, it never expires, and it cannot be taken back from one device without taking it back from all of them. So a
 * browser gets a session of its own instead. The owner asks the node for a short-lived code from the command line, the
 * browser trades it once, and from then on it holds two halves:
 *
 *   - a cookie the page's own script cannot read, which names the session;
 *   - a page proof, held only in the page's memory and sent as the bearer of each request, which shows the request was
 *     written by a page this node serves rather than provoked by another site.
 *
 * A request needs both. The proof is worth nothing without the cookie. The cookie is the credential: whoever holds it can
 * ask for the proof (`GET /web-session`), which is how a reloaded page gets it back. What the proof stops is another
 * site, whose requests may carry the cookie but whose script cannot read that answer. The node stores only a hash of the
 * cookie, and can list and end each session.
 */

/**
 * The version of the sign-in exchange, and the oldest one this build still speaks.
 *
 * The page and the node are usually the same build, and stop being so whenever a node is upgraded under an open tab or
 * a cached page meets an older node. Both sides say what they speak, so the mismatch is a sentence, not a failed login.
 */
export const WEB_SESSION_PROTOCOL = { min: 1, max: 1 } as const;

export const webSessionProtocolSchema = z.object({ min: z.number().int().min(1), max: z.number().int().min(1) });
export type WebSessionProtocol = z.infer<typeof webSessionProtocolSchema>;

export type ProtocolFit = "ok" | "page-too-old" | "node-too-old";

/** Whether a page and a node share a version, and which one is behind when they do not. */
export function webSessionProtocolFit(page: WebSessionProtocol, node: WebSessionProtocol): ProtocolFit {
  if (page.max < node.min) return "page-too-old";
  if (page.min > node.max) return "node-too-old";
  return "ok";
}

/**
 * What a session may reach. Opaque: a node has one workspace today, and a session issued for another id is refused
 * rather than read as this one.
 */
export const DEFAULT_WORKSPACE_ID = "default";
export const workspaceScopeIdSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/);

/** How long a code can be traded, and how long a session lasts unused and altogether. */
export const WEB_SIGN_IN_CODE_TTL_MS = 10 * 60_000;
export const WEB_SESSION_IDLE_MS = 7 * 24 * 60 * 60_000;
export const WEB_SESSION_ABSOLUTE_MS = 30 * 24 * 60 * 60_000;
export const WEB_SESSION_LABEL_MAX = 80;

/** The URL fragment a sign-in link carries its code in. A fragment is never sent to a server, so no access log sees it. */
export const WEB_SIGN_IN_FRAGMENT = "signin";

/** Crockford's base32: no I, L, O or U, so a code read aloud or typed from a terminal has one spelling. */
export const SIGN_IN_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 16 characters of 5 bits: 80 bits, which no throttled guesser covers in ten minutes. */
export const SIGN_IN_CODE_LENGTH = 16;

/** A code as the node compares it: separators dropped, and the letters people confuse read as the digits they meant. */
export function normalizeSignInCode(typed: string): string | undefined {
  const plain = typed.replace(/[\s-]+/g, "").toUpperCase().replaceAll("O", "0").replace(/[IL]/g, "1");
  if (plain.length !== SIGN_IN_CODE_LENGTH) return undefined;
  return [...plain].every((letter) => SIGN_IN_CODE_ALPHABET.includes(letter)) ? plain : undefined;
}

/** A code as a person reads it: four groups of four. */
export function formatSignInCode(code: string): string {
  return code.match(/.{1,4}/g)?.join("-") ?? code;
}

/** Why a browser that held a session no longer has one. `none` is a browser that never signed in here. */
export const webSessionEndSchema = z.enum(["none", "expired", "revoked", "signed-out", "wrong-workspace"]);
export type WebSessionEnd = z.infer<typeof webSessionEndSchema>;

export const webSessionViewSchema = z.object({
  sessionId: z.string().min(1).max(80),
  workspaceId: workspaceScopeIdSchema,
  /** The name the person gave this browser, or the one the page worked out from what it runs on. */
  label: z.string().min(1).max(WEB_SESSION_LABEL_MAX),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  /** When it ends if it is not used again, which is never later than when it ends regardless. */
  idleExpiresAt: z.string(),
  expiresAt: z.string(),
  /** True for the session the request itself came from. */
  current: z.boolean(),
});
export type WebSessionView = z.infer<typeof webSessionViewSchema>;

/** `GET /web-session`: answered to anyone, and says nothing about the node to a browser that is not signed in. */
export const webSessionStateSchema = z.discriminatedUnion("signedIn", [
  z.object({ signedIn: z.literal(false), protocol: webSessionProtocolSchema, ended: webSessionEndSchema }),
  z.object({
    signedIn: z.literal(true),
    protocol: webSessionProtocolSchema,
    /** The page proof. Useless without the cookie, and never written anywhere by the page. */
    proof: z.string().min(20).max(200),
    session: webSessionViewSchema,
  }),
]);
export type WebSessionState = z.infer<typeof webSessionStateSchema>;

/** `POST /web-session`: a code traded for a session. */
export const webSessionExchangeSchema = z.strictObject({
  version: z.number().int().min(1).max(10_000),
  code: z.string().min(1).max(80),
  label: z.string().trim().min(1).max(WEB_SESSION_LABEL_MAX).optional(),
});

/** `POST /web-sessions/codes`: the owner asks for a code. The label names the browser it is meant for. */
export const webSignInCodeRequestSchema = z.strictObject({
  label: z.string().trim().min(1).max(WEB_SESSION_LABEL_MAX).optional(),
});
export const webSignInCodeSchema = z.object({
  code: z.string(),
  expiresAt: z.string(),
  workspaceId: workspaceScopeIdSchema,
  /** Links that open the page and trade the code, one per origin this node may be opened at. Empty when it serves no page. */
  links: z.array(z.string()).max(4),
  /** Names this code without being it, so whoever made it can ask whether it was used, or take it back. */
  ref: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export type WebSignInCode = z.infer<typeof webSignInCodeSchema>;

/** `GET` and `DELETE /web-sessions/codes/{ref}`: what became of a code. `withdrawn` is one its owner took back unused. */
export const webSignInCodeStateSchema = z.object({ state: z.enum(["waiting", "used", "expired", "withdrawn"]) });
export type WebSignInCodeState = z.infer<typeof webSignInCodeStateSchema>["state"];

export const webSessionListSchema = z.object({
  sessions: z.array(webSessionViewSchema),
  /**
   * Where a phone or another computer can open this node's page, or `null` when nothing but this computer can. Only the
   * owner is told: a browser that is signed in cannot let in another, so it has no use for it.
   */
  openAt: z.string().nullable().optional(),
});

/** Refusal codes a page or a command turns into its own sentence. */
export const WEB_SESSION_ERRORS = {
  /** The code was never issued by this node, or was mistyped. */
  codeUnknown: "WEB_CODE_UNKNOWN",
  codeUsed: "WEB_CODE_USED",
  codeExpired: "WEB_CODE_EXPIRED",
  tooManyAttempts: "WEB_SIGN_IN_THROTTLED",
  versionUnsupported: "WEB_SESSION_VERSION_UNSUPPORTED",
  originRefused: "ORIGIN_REFUSED",
  hostRefused: "HOST_REFUSED",
  /** A session was presented and is no longer good: expired, revoked, signed out or for another workspace. */
  ended: "SESSION_ENDED",
  /** Signed in, but the route is one only the owner's own token reaches. */
  notForBrowsers: "OWNER_TOKEN_REQUIRED",
  /** The request named a path as the person's device spells it, and this node will not look for it on its own disk. */
  localPath: "LOCAL_PATH_NOT_ON_NODE",
} as const;
