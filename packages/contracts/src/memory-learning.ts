import { z } from "zod";

import { MEMORY_TEXT_MAX_CHARS, memoryKindSchema, memoryScopeSchema } from "./memory.ts";
import { instantSchema } from "./primitives.ts";

/**
 * Keeping what the owner says without being asked each time, and the spellings they corrected.
 *
 * Off until the owner turns it on, because a check sends their own sentences to the model and costs tokens. Paused keeps
 * the choices and stops the checks, and what is said meanwhile is never read, not after it is turned on again either.
 * Neither is a fault, and a surface says so plainly.
 */
export const MEMORY_LEARNING_PREFERENCE = "memory.learning";

/** What one day of checks may cost, in tokens. Three plain choices rather than a number to work out. */
export const MEMORY_DAILY_TOKENS = [5_000, 20_000, 60_000] as const;

export const memoryLearningPreferenceSchema = z.strictObject({
  mode: z.enum(["off", "on", "paused"]),
  dailyTokens: z.union([z.literal(MEMORY_DAILY_TOKENS[0]), z.literal(MEMORY_DAILY_TOKENS[1]), z.literal(MEMORY_DAILY_TOKENS[2])]),
});
export type MemoryLearningPreference = z.infer<typeof memoryLearningPreferenceSchema>;
export const DEFAULT_MEMORY_LEARNING: MemoryLearningPreference = { mode: "off", dailyTokens: MEMORY_DAILY_TOKENS[1] };

/**
 * Why a sentence, a file's row or a spelling was not kept.
 *
 * `not-said` is a model's claim the owner never made. `secret` is a credential, an e-mail address, a phone number or a
 * private folder. `forgotten` and `secret` never carry the words: showing them would undo the deletion or repeat the secret.
 */
export const memoryLeftOutReasonSchema = z.enum([
  "not-said",
  "known",
  "conflict",
  "older",
  "forgotten",
  "permission",
  "secret",
  "unclear",
  "limit",
  "no-project",
  "no-conversation",
  "name-taken",
]);
export type MemoryLeftOutReason = z.infer<typeof memoryLeftOutReasonSchema>;

export const memoryPassStateSchema = z.enum(["running", "applied", "nothing", "conflict", "stopped", "failed"]);

/** One background check, with its own cost: never added to a conversation's, a task's or a voice session's. */
export const memoryPassSchema = z.strictObject({
  passId: z.string().min(1).max(200),
  state: memoryPassStateSchema,
  startedAt: instantSchema,
  endedAt: instantSchema.optional(),
  sentences: z.number().int().min(0),
  kept: z.number().int().min(0),
  replaced: z.number().int().min(0),
  leftOut: z.array(z.strictObject({ reason: memoryLeftOutReasonSchema, text: z.string().min(1).max(MEMORY_TEXT_MAX_CHARS).optional() })).max(100),
  model: z.string().max(200).optional(),
  tokens: z.number().int().min(0),
  costUsd: z.number().min(0).optional(),
});
export type MemoryPass = z.infer<typeof memoryPassSchema>;

/** An earlier set of notes the owner can go back to. */
export const memoryVersionSchema = z.strictObject({
  version: z.number().int().min(1),
  at: instantSchema,
  cause: z.enum(["before", "learned", "restored", "imported"]),
  notes: z.number().int().min(0),
  /** The notes are what this version holds right now, so there is nothing to go back to. */
  current: z.boolean(),
});
export type MemoryVersion = z.infer<typeof memoryVersionSchema>;

/** The most earlier versions of one note or name an answer carries. */
export const MEMORY_REVISIONS_MAX = 20;

/**
 * How one note or one corrected name has read, and why it changed: first `kept`, `changed` by the owner, `replaced` by
 * something they said later, or `restored` when they went back. Going back never takes one away; it adds one.
 */
export const memoryRevisionSchema = z.strictObject({
  revision: z.number().int().min(1),
  at: instantSchema,
  cause: z.enum(["kept", "changed", "replaced", "restored"]),
  /** The note's words, or the spelling that was heard. */
  text: z.string().min(1).max(MEMORY_TEXT_MAX_CHARS),
  scope: memoryScopeSchema,
  sourceTitle: z.string().min(1).max(200).optional(),
  current: z.boolean(),
});
export type MemoryRevision = z.infer<typeof memoryRevisionSchema>;
export const memoryRevisionListSchema = z.strictObject({ revisions: z.array(memoryRevisionSchema).max(MEMORY_REVISIONS_MAX) });

/** Why nothing is being checked at this moment, or that something is. `ready` waits for the next quiet moment. */
export const memoryLearningNowSchema = z.enum([
  "off", "paused", "running", "no-model", "budget", "nothing-new", "battery", "power-unknown", "busy", "ready",
]);
export type MemoryLearningNow = z.infer<typeof memoryLearningNowSchema>;

export const memoryLearningViewSchema = z.strictObject({
  ...memoryLearningPreferenceSchema.shape,
  now: memoryLearningNowSchema,
  today: z.strictObject({ tokens: z.number().int().min(0), costUsd: z.number().min(0).optional() }),
  lastPass: memoryPassSchema.optional(),
  versions: z.array(memoryVersionSchema).max(50),
  /** How many things the owner took away and has not brought back. Only the number is known: their words are gone. */
  removed: z.strictObject({ count: z.number().int().min(0), lastAt: instantSchema.optional() }),
  /** Projects something is remembered about, for forgetting all of it at once. */
  projects: z.array(z.strictObject({ projectId: z.string().min(1).max(200), name: z.string().min(1).max(200), items: z.number().int().min(1) })).max(200),
});
export type MemoryLearningView = z.infer<typeof memoryLearningViewSchema>;

/** The longest and shortest spelling that can stand for a project, as the project aliases have it. */
export const LEARNED_NAME_MAX_CHARS = 80;

/** One spelling the owner corrected, and the one project it means. */
export const learnedNameSchema = z.strictObject({
  nameId: z.string().regex(/^name_[A-Za-z0-9_-]{1,200}$/),
  /** Exactly as it was heard or typed, in the owner's own language and letters. */
  heard: z.string().min(1).max(LEARNED_NAME_MAX_CHARS),
  project: z.strictObject({ projectId: z.string().min(1).max(200), name: z.string().min(1).max(200) }),
  scope: memoryScopeSchema,
  /** `offered` works in its conversation while the owner has not said whether to keep it. */
  state: z.enum(["offered", "kept"]),
  /** `unavailable`: the project is gone, moved or no longer allowed. `ambiguous`: it also names another project here. */
  works: z.enum(["yes", "unavailable", "ambiguous"]),
  origin: z.enum(["voice", "typed", "imported"]),
  sourceConversationId: z.string().min(1).max(200).optional(),
  sourceTitle: z.string().min(1).max(200).optional(),
  /** Absent for a name saved before its date was recorded. */
  at: instantSchema.optional(),
  editedAt: instantSchema.optional(),
  expiresAt: instantSchema.optional(),
  earlier: z.number().int().min(1).optional(),
});
export type LearnedName = z.infer<typeof learnedNameSchema>;
export const learnedNameListSchema = z.strictObject({ names: z.array(learnedNameSchema).max(500) });

const conversationRef = z.string().min(1).max(200);

/** The owner's own hand: writing a note, or putting back one they just removed. */
export const memoryWriteRequestSchema = z.strictObject({
  kind: memoryKindSchema,
  scope: memoryScopeSchema,
  text: z.string().min(1).max(MEMORY_TEXT_MAX_CHARS),
  conversationId: conversationRef.optional(),
  projectId: z.string().min(1).max(200).optional(),
});
export const memoryEditRequestSchema = z.strictObject({
  text: z.string().min(1).max(MEMORY_TEXT_MAX_CHARS).optional(),
  scope: memoryScopeSchema.optional(),
}).refine((edit) => edit.text !== undefined || edit.scope !== undefined, "say what to change");
export const learnedNameWriteRequestSchema = z.strictObject({
  heard: z.string().min(1).max(LEARNED_NAME_MAX_CHARS),
  projectId: z.string().min(1).max(200),
  scope: memoryScopeSchema,
  conversationId: conversationRef.optional(),
});
export const learnedNameEditRequestSchema = z.strictObject({
  heard: z.string().min(1).max(LEARNED_NAME_MAX_CHARS).optional(),
  scope: memoryScopeSchema.optional(),
}).refine((edit) => edit.heard !== undefined || edit.scope !== undefined, "say what to change");
export const forgetProjectRequestSchema = z.strictObject({ projectId: z.string().min(1).max(200) });

/** Rows in one file. A file past this is not something a person kept by hand. */
export const MEMORY_FILE_MAX_ROWS = 5_000;

/**
 * What an export writes and an import reads. A project is named, never located: no path, id or machine name leaves, and
 * nothing here can say what Clark is allowed to do.
 */
export const memoryFileSchema = z.strictObject({
  clarkMemory: z.literal(1),
  exportedAt: instantSchema,
  notes: z.array(z.strictObject({
    kind: memoryKindSchema,
    scope: memoryScopeSchema,
    text: z.string().min(1).max(MEMORY_TEXT_MAX_CHARS),
    at: instantSchema,
    conversationId: conversationRef.optional(),
    project: z.string().min(1).max(200).optional(),
  })).max(MEMORY_FILE_MAX_ROWS),
  names: z.array(z.strictObject({
    heard: z.string().min(1).max(LEARNED_NAME_MAX_CHARS),
    project: z.string().min(1).max(200),
    scope: memoryScopeSchema,
    at: instantSchema,
    conversationId: conversationRef.optional(),
  })).max(MEMORY_FILE_MAX_ROWS),
});
export type MemoryFile = z.infer<typeof memoryFileSchema>;

export const memoryImportResultSchema = z.strictObject({
  notes: z.number().int().min(0),
  names: z.number().int().min(0),
  skipped: z.array(z.strictObject({ reason: memoryLeftOutReasonSchema, count: z.number().int().min(1) })),
});
export type MemoryImportResult = z.infer<typeof memoryImportResultSchema>;
