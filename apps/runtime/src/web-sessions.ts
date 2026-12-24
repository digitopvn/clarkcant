import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";

import {
  DEFAULT_WORKSPACE_ID,
  type Instant,
  SIGN_IN_CODE_ALPHABET,
  SIGN_IN_CODE_LENGTH,
  WEB_SESSION_ABSOLUTE_MS,
  WEB_SESSION_IDLE_MS,
  WEB_SESSION_LABEL_MAX,
  WEB_SIGN_IN_CODE_TTL_MS,
  type WebSessionEnd,
  type WebSessionView,
  normalizeSignInCode,
} from "@clarkcant/contracts";
import {
  type Database,
  type StoredWebSession,
  appendAuditEvent,
  endWebSession,
  insertSignInCode,
  insertWebSession,
  keepWebSessionSeal,
  openWebSessions,
  signInCodeState,
  spendSignInCode,
  touchWebSession,
  webSessionById,
  webSessionBySecretHash,
  webSessionSeal,
  withdrawSignInCode,
} from "@clarkcant/storage";

import { tokenMatches } from "./routes/http.ts";
import { AttemptThrottle } from "./sign-in-throttle.ts";
import { readWebSessionSeal, renewWebSessionSeal } from "./web-session-seal.ts";

/**
 * Browsers signed in to this node.
 *
 * The one place that decides whether a cookie and a page proof are a live session, and the one that ends them. The
 * HTTP gate and every socket ask here, so a browser revoked in one of them is revoked in all of them; and because each
 * open stream and socket registers here, revoking a browser closes what it is already reading instead of waiting for
 * its next request.
 */

/** How often an open stream or socket is checked against the clock: an expired session loses it within this long. */
const EXPIRY_SWEEP_MS = 15_000;
/** `last_seen_at` is written at most this often, so a page that reads often does not write on every read. */
const TOUCH_EVERY_MS = 60_000;

export interface WebSessionIdentity {
  sessionId: string;
  workspaceId: string;
  label: string;
}

export type WebSessionCheck =
  | { ok: true; session: WebSessionIdentity }
  /** `ended` is why, when a cookie this node once issued was presented; `none` when nothing usable was. */
  | { ok: false; ended: WebSessionEnd };

export type SignInOutcome =
  | { ok: true; cookieValue: string; proof: string; session: WebSessionView }
  | { ok: false; reason: "unknown" | "used" | "expired" }
  | { ok: false; reason: "throttled"; retryAfterSeconds: number };

export interface WebAccessOptions {
  db: Database;
  identity: { nodeId: string; ownerPrincipalId: string; localToken: string };
  /** Where the node keeps its data. With it, a restored backup is noticed and lets nobody in who was signed out since. */
  dataDir?: string;
  now: () => Instant;
  /** The one workspace this node has. A code or session for any other is refused. */
  workspaceId?: string;
  throttle?: AttemptThrottle;
  sweepEveryMs?: number;
}

const sha256 = (value: string): string => createHash("sha256").update(value).digest("base64url");
const plus = (at: Instant, ms: number): Instant => new Date(Date.parse(at) + ms).toISOString() as Instant;

export class WebAccess {
  readonly #options: WebAccessOptions;
  readonly #throttle: AttemptThrottle;
  readonly #open = new Map<string, Set<(reason: WebSessionEnd) => void>>();
  #sweep: ReturnType<typeof setInterval> | undefined;

  constructor(options: WebAccessOptions) {
    this.#options = options;
    this.#throttle = options.throttle ?? new AttemptThrottle();
    this.#signOutOfACopy();
  }

  get workspaceId(): string {
    return this.#options.workspaceId ?? DEFAULT_WORKSPACE_ID;
  }

  /** Issue a single-use code. The only copy of it is the one returned. */
  mintCode(input: { label?: string | undefined }): { code: string; ref: string; expiresAt: Instant } {
    const { db, identity, now } = this.#options;
    const at = now();
    // One random byte per character, masked to 5 bits: the alphabet has exactly 32 letters, so none is likelier.
    const code = [...randomBytes(SIGN_IN_CODE_LENGTH)].map((byte) => SIGN_IN_CODE_ALPHABET[byte & 31]).join("");
    const expiresAt = plus(at, WEB_SIGN_IN_CODE_TTL_MS);
    // 80 random bits, so the hash gives nobody the code back and can name it in an address.
    const ref = sha256(code);
    insertSignInCode(db, {
      codeHash: ref,
      principalId: identity.ownerPrincipalId,
      workspaceId: this.workspaceId,
      ...(input.label === undefined ? {} : { label: input.label }),
      at,
      expiresAt,
    });
    this.#audit("a sign-in code for a browser was issued", "done");
    return { code, ref, expiresAt };
  }

  codeState(ref: string): "waiting" | "used" | "expired" | undefined {
    return signInCodeState(this.#options.db, ref, this.#options.now());
  }

  /** Take back a code nobody used yet. Answers what is true of it now. */
  withdrawCode(ref: string): "withdrawn" | "used" | undefined {
    if (withdrawSignInCode(this.#options.db, ref)) {
      this.#audit("a sign-in code for a browser was taken back unused", "done");
      return "withdrawn";
    }
    return this.codeState(ref) === "used" ? "used" : undefined;
  }

  /** Trade a code for a session. `client` is who is asking, for the throttle; it is not kept. */
  signIn(input: { typed: string; label?: string | undefined; client: string }): SignInOutcome {
    const { db, identity, now } = this.#options;
    const at = now();
    const wait = this.#throttle.waitSeconds(input.client, Date.parse(at));
    if (wait > 0) return { ok: false, reason: "throttled", retryAfterSeconds: wait };

    const code = normalizeSignInCode(input.typed);
    const spent = code === undefined ? ({ ok: false, reason: "unknown" } as const) : spendSignInCode(db, sha256(code), at);
    if (!spent.ok || spent.workspaceId !== this.workspaceId) {
      const recorded = this.#throttle.failed(input.client, Date.parse(at));
      const reason = spent.ok ? "unknown" : spent.reason;
      if (recorded) this.#audit(`a browser's sign-in was refused: the code was ${reason === "unknown" ? "not one this node issued" : reason}`, "refused");
      return { ok: false, reason };
    }

    this.#throttle.succeeded(input.client);
    const cookieValue = randomBytes(32).toString("base64url");
    const sessionId = `web_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    // The name the owner gave when asking for the code wins over the one the browser worked out for itself.
    const label = (spent.label ?? input.label ?? "Browser").slice(0, WEB_SESSION_LABEL_MAX);
    const expiresAt = plus(at, WEB_SESSION_ABSOLUTE_MS);
    insertWebSession(db, {
      sessionId,
      secretHash: sha256(cookieValue),
      principalId: identity.ownerPrincipalId,
      workspaceId: spent.workspaceId,
      label,
      at,
      expiresAt,
    });
    this.#audit(`browser "${label}" signed in`, "done", sessionId);
    return {
      ok: true,
      cookieValue,
      proof: this.#proof(sessionId),
      session: this.#view({ sessionId, workspaceId: spent.workspaceId, label, createdAt: at, lastSeenAt: at, expiresAt }, sessionId),
    };
  }

  /** The session a cookie names, whether or not a proof came with it. Only `GET /web-session` may act on this alone. */
  byCookie(cookieValue: string | undefined): WebSessionCheck {
    if (cookieValue === undefined || cookieValue === "") return { ok: false, ended: "none" };
    const stored = webSessionBySecretHash(this.#options.db, sha256(cookieValue));
    if (stored === undefined) return { ok: false, ended: "none" };
    const ended = this.#whyEnded(stored);
    if (ended !== undefined) return { ok: false, ended };
    return { ok: true, session: { sessionId: stored.sessionId, workspaceId: stored.workspaceId, label: stored.label } };
  }

  /** The session a request holds: its cookie, and the proof that a page of this node wrote the request. */
  check(input: { cookieValue: string | undefined; proof: string | undefined }): WebSessionCheck {
    const found = this.byCookie(input.cookieValue);
    if (!found.ok) return found;
    if (!tokenMatches(this.#proof(found.session.sessionId), input.proof)) return { ok: false, ended: "none" };
    this.#touch(found.session.sessionId);
    return found;
  }

  /** What a page is told about its own session, and the proof it sends from then on. */
  describe(sessionId: string): { proof: string; session: WebSessionView } | undefined {
    const stored = this.#stored(sessionId);
    return stored === undefined ? undefined : { proof: this.#proof(sessionId), session: this.#view(stored, sessionId) };
  }

  isOpen(sessionId: string): boolean {
    return this.whyOver(sessionId) === undefined;
  }

  /** Why a session is over, or `undefined` while it is not. */
  whyOver(sessionId: string): WebSessionEnd | undefined {
    const stored = webSessionById(this.#options.db, sessionId);
    return stored === undefined ? "revoked" : this.#whyEnded(stored);
  }

  list(currentId: string | undefined): WebSessionView[] {
    return openWebSessions(this.#options.db, this.#options.identity.ownerPrincipalId)
      .filter((stored) => this.#whyEnded(stored) === undefined)
      .map((stored) => this.#view(stored, currentId));
  }

  /** End one session and whatever it has open. Answers whether there was one to end. */
  end(sessionId: string, reason: "revoked" | "signed-out"): boolean {
    const { db, identity, now } = this.#options;
    const ended = endWebSession(db, { sessionId, principalId: identity.ownerPrincipalId, reason, at: now() });
    if (ended) {
      this.#audit(reason === "revoked" ? "a browser's session was revoked" : "a browser signed out", "done", sessionId);
      this.#renewSeal();
    }
    this.#closeAll(sessionId, reason);
    return ended;
  }

  /** End every session, or every one but the caller's own. */
  endAll(input: { except?: string | undefined } = {}): number {
    let count = 0;
    for (const stored of openWebSessions(this.#options.db, this.#options.identity.ownerPrincipalId)) {
      if (stored.sessionId !== input.except && this.end(stored.sessionId, "revoked")) count += 1;
    }
    return count;
  }

  /**
   * Remember something a session has open, to be closed when the session ends for any reason. Answers the function that
   * forgets it. A session that has already ended closes it at once.
   */
  watch(sessionId: string, close: (reason: WebSessionEnd) => void): () => void {
    const over = this.whyOver(sessionId);
    if (over !== undefined) {
      close(over);
      return () => undefined;
    }
    const watchers = this.#open.get(sessionId) ?? new Set();
    watchers.add(close);
    this.#open.set(sessionId, watchers);
    this.#sweep ??= this.#startSweep();
    return () => {
      watchers.delete(close);
      if (watchers.size === 0 && this.#open.get(sessionId) === watchers) this.#open.delete(sessionId);
      if (this.#open.size === 0) this.stop();
    };
  }

  stop(): void {
    clearInterval(this.#sweep);
    this.#sweep = undefined;
  }

  /** A database that was put back from a copy may hold browsers signed out since. Which ones is not known, so all go. */
  #signOutOfACopy(): void {
    const { db, identity, dataDir } = this.#options;
    if (dataDir === undefined) return;
    const kept = webSessionSeal(db, identity.ownerPrincipalId);
    if (kept !== undefined && kept === readWebSessionSeal(dataDir)) return;
    if (this.endAll() > 0) this.#audit("this node's data was restored from a copy, so every browser was signed out", "done");
    this.#renewSeal();
  }

  #renewSeal(): void {
    const { db, identity, dataDir } = this.#options;
    if (dataDir !== undefined) keepWebSessionSeal(db, identity.ownerPrincipalId, renewWebSessionSeal(dataDir));
  }

  #startSweep(): ReturnType<typeof setInterval> {
    const timer = setInterval(() => {
      for (const sessionId of [...this.#open.keys()]) {
        const over = this.whyOver(sessionId);
        if (over !== undefined) this.#closeAll(sessionId, over);
      }
    }, this.#options.sweepEveryMs ?? EXPIRY_SWEEP_MS);
    timer.unref();
    return timer;
  }

  #closeAll(sessionId: string, reason: WebSessionEnd): void {
    const watchers = this.#open.get(sessionId);
    this.#open.delete(sessionId);
    for (const close of watchers ?? []) close(reason);
    if (this.#open.size === 0) this.stop();
  }

  /**
   * The page proof for a session, made with the node's own secret, so nobody can compute it. It does not protect a
   * cookie that has leaked: any other server on the same host name is sent the cookie, because cookies ignore ports, and
   * a program there can ask this node for the proof with it (`GET /web-session`), as a reloaded page does.
   */
  #proof(sessionId: string): string {
    return `wsp_${createHmac("sha256", this.#options.identity.localToken).update(`web-session-proof:${sessionId}`).digest("base64url")}`;
  }

  #stored(sessionId: string): StoredWebSession | undefined {
    const stored = webSessionById(this.#options.db, sessionId);
    return stored === undefined || this.#whyEnded(stored) !== undefined ? undefined : stored;
  }

  #whyEnded(stored: StoredWebSession): WebSessionEnd | undefined {
    if (stored.endedAt !== undefined) return stored.endedReason ?? "revoked";
    if (stored.principalId !== this.#options.identity.ownerPrincipalId) return "none";
    const at = this.#options.now();
    if (at >= stored.expiresAt || at >= plus(stored.lastSeenAt, WEB_SESSION_IDLE_MS)) return "expired";
    return stored.workspaceId === this.workspaceId ? undefined : "wrong-workspace";
  }

  #touch(sessionId: string): void {
    const { db, now } = this.#options;
    const at = now();
    const stored = this.#stored(sessionId);
    if (stored !== undefined && Date.parse(at) - Date.parse(stored.lastSeenAt) >= TOUCH_EVERY_MS) touchWebSession(db, sessionId, at);
  }

  #view(
    stored: Pick<StoredWebSession, "sessionId" | "workspaceId" | "label" | "createdAt" | "lastSeenAt" | "expiresAt">,
    currentId: string | undefined,
  ): WebSessionView {
    const idle = plus(stored.lastSeenAt, WEB_SESSION_IDLE_MS);
    return {
      sessionId: stored.sessionId,
      workspaceId: stored.workspaceId,
      label: stored.label,
      createdAt: stored.createdAt,
      lastSeenAt: stored.lastSeenAt,
      idleExpiresAt: idle < stored.expiresAt ? idle : stored.expiresAt,
      expiresAt: stored.expiresAt,
      current: stored.sessionId === currentId,
    };
  }

  #audit(summary: string, outcome: "done" | "refused", ref?: string): void {
    const { db, identity, now } = this.#options;
    appendAuditEvent(db, {
      auditId: `audit_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
      principalId: identity.ownerPrincipalId,
      nodeId: identity.nodeId,
      kind: "web-session",
      summary,
      outcome,
      ...(ref === undefined ? {} : { ref }),
      at: now(),
    });
  }
}
