import { z } from "zod";

/**
 * The shared realtime protocol, version 1.
 *
 * One envelope and one set of acceptance rules for a live session, implemented here and in every other language that
 * speaks it. The JSON Schema and the scenario fixtures in `fixtures/realtime/v1` are the language-neutral form; a change
 * that breaks either is an incompatible change. `docs/realtime-protocol.md` is the prose.
 *
 * These are this application's own frames. A provider's wire stays inside its adapter.
 */

export const REALTIME_PROTOCOL = "clark.realtime";
export const REALTIME_VERSION = 1;

export const REALTIME_LIMITS = {
  /** A serialized control frame. Media bytes travel beside it, never inside it. */
  frameBytes: 16 * 1024,
  mediaBytes: 64 * 1024,
  contextItems: 16,
  contextBytes: 4 * 1024,
  pendingToolCalls: 8,
  /** How many event ids a receiver remembers to recognise a replay. */
  rememberedEvents: 1024,
} as const;

export const REALTIME_CAPABILITIES = ["audio", "video", "transcript", "context", "tools", "tasks", "approval"] as const;
const capabilitySchema = z.enum(REALTIME_CAPABILITIES);

const idSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/u);
const countSchema = z.int().nonnegative();

/**
 * One value of host context. Deliberately a token: no spaces and no line breaks, so a title, a log line or an
 * instruction written into somebody's document cannot be expressed as context.
 */
const contextValueSchema = z.union([z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/u), z.int(), z.boolean()]);

export const realtimeContextKindSchema = z.enum(["conversation", "project", "focus", "mini-app", "work", "approval"]);
export type RealtimeContextKind = z.infer<typeof realtimeContextKindSchema>;

export const realtimeContextItemSchema = z.strictObject({
  key: realtimeContextKindSchema,
  /** Only the host states context. A model or a page cannot add an item. */
  source: z.literal("host"),
  scope: z.enum(["session", "conversation", "client"]),
  /** Higher survives when the size budget drops items. */
  priority: z.int().min(0).max(100),
  data: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,31}$/u), contextValueSchema),
});
export type RealtimeContextItem = z.infer<typeof realtimeContextItemSchema>;

export const realtimeContextUpdateSchema = z.strictObject({
  revision: z.int().positive(),
  /** How long the receiver may rely on it without a newer revision. */
  ttlMs: z.int().positive().max(600_000),
  /** A whole snapshot: what is absent is no longer current. */
  items: z.array(realtimeContextItemSchema).max(REALTIME_LIMITS.contextItems),
});
export type RealtimeContextUpdate = z.infer<typeof realtimeContextUpdateSchema>;

function frame<const T extends string, P extends z.ZodRawShape>(type: T, payload: P) {
  return z.strictObject({
    protocol: z.literal(REALTIME_PROTOCOL),
    version: z.literal(REALTIME_VERSION),
    sessionId: idSchema,
    eventId: idSchema,
    /** Counts up from 1 for each source. A gap is allowed; ordering that matters uses revisions and indexes. */
    seq: z.int().positive(),
    source: z.enum(["host", "client", "provider"]),
    correlationId: idSchema.optional(),
    type: z.literal(type),
    payload: z.strictObject(payload),
  });
}

const taskStateSchema = z.enum(["queued", "running", "waiting", "done", "failed", "cancelled"]);

export const realtimeFrameSchema = z.discriminatedUnion("type", [
  frame("session.open", { versions: z.array(z.int().positive()).min(1).max(8), capabilities: z.array(capabilitySchema).max(16) }),
  frame("session.ready", { version: z.int().positive(), capabilities: z.array(capabilitySchema).max(16) }),
  frame("session.goaway", { timeLeftMs: countSchema }),
  frame("session.resumed", { previousEventId: idSchema }),
  frame("session.closed", { reason: z.enum(["client", "expired", "revoked", "error"]) }),
  frame("media.consent", { kind: z.enum(["audio", "video"]), granted: z.boolean() }),
  frame("audio.chunk", { streamId: idSchema, index: countSchema, byteLength: z.int().positive(), sampleRateHz: z.int().positive() }),
  frame("video.frame", { streamId: idSchema, index: countSchema, byteLength: z.int().positive(), mimeType: z.enum(["image/jpeg", "image/png"]) }),
  frame("transcript.fragment", {
    utteranceId: idSchema, index: countSchema, final: z.boolean(), role: z.enum(["user", "assistant"]), text: z.string().max(8000),
  }),
  frame("context.update", realtimeContextUpdateSchema.shape),
  frame("context.ack", { revision: z.int().positive() }),
  frame("tool.request", {
    callId: idSchema,
    name: idSchema,
    arguments: z.record(z.string(), z.unknown()),
    /** The context revision the caller was looking at. */
    contextRevision: countSchema,
  }),
  /** `unknown` means an effect may have happened and was not confirmed. It is never retried on its own. */
  frame("tool.result", { callId: idSchema, outcome: z.enum(["ok", "failed", "unknown"]) }),
  frame("tool.cancel", { callId: idSchema, reason: z.enum(["user", "timeout", "revoked"]) }),
  frame("task.progress", { taskId: idSchema, revision: countSchema, state: taskStateSchema }),
  frame("task.result", { taskId: idSchema, revision: countSchema, outcome: z.enum(["done", "failed", "cancelled", "unknown"]) }),
  frame("approval.request", { approvalId: idSchema, digest: idSchema }),
  frame("approval.decision", { approvalId: idSchema, digest: idSchema, decision: z.enum(["granted", "denied"]) }),
  /** Stops audio only. It cancels no tool call and no task. */
  frame("playback.interrupted", { reason: z.enum(["barge-in", "user"]) }),
  frame("usage", { inputTokens: countSchema.optional(), outputTokens: countSchema.optional(), totalTokens: countSchema.optional() }),
  frame("error", {
    code: z.enum(["unsupported_capability", "unsupported_version", "budget_exceeded", "backpressure", "expired", "provider_failed"]),
    retryable: z.boolean(),
  }),
]);
export type RealtimeFrame = z.infer<typeof realtimeFrameSchema>;
export type RealtimeFrameType = RealtimeFrame["type"];
type Source = RealtimeFrame["source"];

/** Who may state each frame. A model never states context, a result, a task, an approval or a decision. */
export const REALTIME_SOURCES: Record<RealtimeFrameType, readonly Source[]> = {
  "session.open": ["host", "client"],
  "session.ready": ["provider", "host"],
  "session.goaway": ["provider", "host"],
  "session.resumed": ["host"],
  "session.closed": ["host", "client"],
  "media.consent": ["client"],
  "audio.chunk": ["client", "provider"],
  "video.frame": ["client"],
  "transcript.fragment": ["provider"],
  "context.update": ["host"],
  "context.ack": ["provider"],
  "tool.request": ["provider"],
  "tool.result": ["host"],
  "tool.cancel": ["host", "provider"],
  "task.progress": ["host"],
  "task.result": ["host"],
  "approval.request": ["host"],
  "approval.decision": ["host"],
  "playback.interrupted": ["provider", "client", "host"],
  usage: ["provider"],
  error: ["host", "provider"],
};

/** The capability a frame needs to have been negotiated. A type not listed needs none. */
export const REALTIME_REQUIRES: Partial<Record<RealtimeFrameType, (typeof REALTIME_CAPABILITIES)[number]>> = {
  "audio.chunk": "audio",
  "video.frame": "video",
  "transcript.fragment": "transcript",
  "context.update": "context",
  "context.ack": "context",
  "tool.request": "tools",
  "tool.result": "tools",
  "tool.cancel": "tools",
  "task.progress": "tasks",
  "task.result": "tasks",
  "approval.request": "approval",
  "approval.decision": "approval",
};

export type RealtimeVerdict =
  | "accepted" | "duplicate" | "stale" | "malformed" | "too_large" | "unsupported_version" | "unsupported_capability"
  | "wrong_session" | "wrong_source" | "not_open" | "session_closed" | "stale_context" | "unknown_call"
  | "budget_exceeded" | "backpressure" | "no_consent" | "conflict";

export type RealtimeCallState = "pending" | "ok" | "failed" | "unknown" | "cancelled";

/**
 * The reference receiver: which frames of one session are taken, and what they change. It holds no clock and performs no
 * effect. A verdict other than `accepted` changes nothing.
 */
export function createRealtimeReceiver(sessionId: string) {
  const seen = new Set<string>();
  let offered: readonly string[] | undefined;
  let capabilities: Set<string> | undefined;
  let closed = false;
  let budgetSpent = false;
  let contextRevision = 0;
  let appliedContextRevision = 0;
  const consent = { audio: false, video: false };
  const calls = new Map<string, RealtimeCallState>();
  const tasks = new Map<string, { revision: number; finished: boolean }>();
  const approvals = new Map<string, { digest: string; decided: boolean }>();
  const fragments = new Map<string, Set<number>>();

  function apply(input: RealtimeFrame): RealtimeVerdict {
    switch (input.type) {
      case "session.open": {
        if (offered) return "duplicate";
        if (!input.payload.versions.includes(REALTIME_VERSION)) return "unsupported_version";
        offered = input.payload.capabilities;
        return "accepted";
      }
      case "session.ready": {
        if (!offered) return "not_open";
        if (capabilities) return "duplicate";
        if (input.payload.version !== REALTIME_VERSION) return "unsupported_version";
        if (input.payload.capabilities.some((name) => !offered!.includes(name))) return "unsupported_capability";
        capabilities = new Set(input.payload.capabilities);
        return "accepted";
      }
      case "session.closed": closed = true; return "accepted";
      case "media.consent": consent[input.payload.kind] = input.payload.granted; return "accepted";
      case "audio.chunk":
      case "video.frame": {
        if (input.payload.byteLength > REALTIME_LIMITS.mediaBytes) return "too_large";
        // Captured media needs the person's consent. Audio the provider speaks does not.
        const kind = input.type === "audio.chunk" ? "audio" : "video";
        return input.source === "client" && !consent[kind] ? "no_consent" : "accepted";
      }
      case "transcript.fragment": {
        const key = `${input.payload.role}:${input.payload.utteranceId}`;
        const indexes = fragments.get(key) ?? new Set<number>();
        if (indexes.has(input.payload.index)) return "duplicate";
        fragments.set(key, indexes.add(input.payload.index));
        return "accepted";
      }
      case "context.update": {
        if (input.payload.revision <= contextRevision) return "stale";
        if (new TextEncoder().encode(JSON.stringify(input.payload.items)).byteLength > REALTIME_LIMITS.contextBytes) return "too_large";
        contextRevision = input.payload.revision;
        return "accepted";
      }
      case "context.ack": {
        // Only the newest revision counts: an ack for an older one says nothing about what the provider holds now.
        if (input.payload.revision !== contextRevision) return "stale";
        appliedContextRevision = contextRevision;
        return "accepted";
      }
      case "tool.request": {
        if (calls.has(input.payload.callId)) return "duplicate";
        if (budgetSpent) return "budget_exceeded";
        if (input.payload.contextRevision !== contextRevision) return "stale_context";
        if ([...calls.values()].filter((state) => state === "pending").length >= REALTIME_LIMITS.pendingToolCalls) return "backpressure";
        calls.set(input.payload.callId, "pending");
        return "accepted";
      }
      case "tool.result": {
        const state = calls.get(input.payload.callId);
        if (state === undefined) return "unknown_call";
        // A result that arrives after a cancel is evidence of what really happened, so it is kept.
        if (state !== "pending" && state !== "cancelled") return "duplicate";
        calls.set(input.payload.callId, input.payload.outcome);
        return "accepted";
      }
      case "tool.cancel": {
        const state = calls.get(input.payload.callId);
        if (state === undefined) return "unknown_call";
        if (state !== "pending") return "stale";
        calls.set(input.payload.callId, "cancelled");
        return "accepted";
      }
      case "task.progress":
      case "task.result": {
        const task = tasks.get(input.payload.taskId);
        if (task && (task.finished || input.payload.revision < task.revision)) return "stale";
        tasks.set(input.payload.taskId, { revision: input.payload.revision, finished: input.type === "task.result" });
        return "accepted";
      }
      case "approval.request": {
        if (approvals.has(input.payload.approvalId)) return "duplicate";
        approvals.set(input.payload.approvalId, { digest: input.payload.digest, decided: false });
        return "accepted";
      }
      case "approval.decision": {
        const approval = approvals.get(input.payload.approvalId);
        if (!approval || approval.digest !== input.payload.digest) return "conflict";
        if (approval.decided) return "duplicate";
        approval.decided = true;
        return "accepted";
      }
      case "error": {
        if (input.payload.code === "budget_exceeded") budgetSpent = true;
        return "accepted";
      }
      default: return "accepted";
    }
  }

  return {
    /** Takes one frame as it came off the wire. */
    receive(raw: string): RealtimeVerdict {
      if (new TextEncoder().encode(raw).byteLength > REALTIME_LIMITS.frameBytes) return "too_large";
      let value: unknown;
      try { value = JSON.parse(raw); } catch { return "malformed"; }
      const head = value as { protocol?: unknown; version?: unknown } | null;
      if (head?.protocol === REALTIME_PROTOCOL && typeof head.version === "number" && head.version !== REALTIME_VERSION) {
        return "unsupported_version";
      }
      const parsed = realtimeFrameSchema.safeParse(value);
      if (!parsed.success) return "malformed";
      const input = parsed.data;
      if (input.sessionId !== sessionId) return "wrong_session";
      if (!REALTIME_SOURCES[input.type].includes(input.source)) return "wrong_source";
      if (seen.has(input.eventId)) return "duplicate";
      if (closed) return "session_closed";
      if (input.type !== "session.open" && input.type !== "session.ready" && input.type !== "session.closed" && input.type !== "error") {
        if (!capabilities) return "not_open";
        const needed = REALTIME_REQUIRES[input.type];
        if (needed && !capabilities.has(needed)) return "unsupported_capability";
      }
      const verdict = apply(input);
      if (verdict === "accepted") {
        seen.add(input.eventId);
        if (seen.size > REALTIME_LIMITS.rememberedEvents) seen.delete(seen.values().next().value!);
      }
      return verdict;
    },
    state: () => ({ closed, contextRevision, appliedContextRevision, calls: Object.fromEntries(calls) }),
  };
}
