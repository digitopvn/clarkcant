import { z } from "zod";

import { effectCategorySchema, instantSchema } from "./primitives.ts";

/**
 * Permission the person chose to have remembered, beyond the one approval it was given on.
 *
 * A grant answers only the question the policy's mode would have put to them. It never lifts a prohibition, a rule they
 * wrote, the "ask every time" mode, a consent the system or an account holder owns, or anything a widget, a peer, an
 * automation or a program on a machine surface asked for; and it never exists for an effect that cannot be taken back,
 * spends money, speaks for them or records them. It is created only by their own answer on a host card, and revoking it
 * is one press.
 */

/** The kinds of effect a card may offer to remember. Everything else is asked every time. */
export const GRANTABLE_EFFECT_CATEGORIES = ["read", "local-write", "external-write"] as const;

export const PERMISSION_GRANT_VERSION = 1;

/** `once` is an ordinary approval and stores nothing, so it is not a grant. */
export const grantScopeSchema = z.enum(["session", "standing"]);
export type GrantScope = z.infer<typeof grantScopeSchema>;

/** How long a grant for one conversation lasts, so one nobody revoked does not stay for ever. */
export const SESSION_GRANT_TTL_MS = 12 * 60 * 60_000;

/** What a grant covers: a command in a folder, or one capability as one version of its package provides it. */
export const grantSubjectSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("command"),
    /** The folder, and every folder inside it, the command may run in. */
    root: z.string().min(1).max(1000),
    /** The words a command must start with. */
    executablePrefix: z.array(z.string().max(4000)).min(1).max(64),
    /** Only these words and no more. */
    exact: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("capability"),
    capabilityRef: z.string().min(1).max(300),
    /** The package generation that was approved; an update is a new question. */
    generation: z.string().max(200),
  }),
]);
export type GrantSubject = z.infer<typeof grantSubjectSchema>;

/** What a host card offers to remember, shown beside the yes so the person sees exactly what they would allow. */
export const grantOfferSchema = z.strictObject({
  version: z.literal(PERMISSION_GRANT_VERSION),
  effectCategory: z.enum(GRANTABLE_EFFECT_CATEGORIES),
  scopes: z.array(grantScopeSchema).min(1).max(2),
  subject: grantSubjectSchema,
});
export type GrantOffer = z.infer<typeof grantOfferSchema>;

export const permissionGrantSchema = z.strictObject({
  version: z.literal(PERMISSION_GRANT_VERSION),
  grantId: z.string().min(1).max(128),
  effectCategory: effectCategorySchema,
  scope: grantScopeSchema,
  subject: grantSubjectSchema,
  /** The conversation a `session` grant is for. */
  conversationId: z.string().min(1).max(128).optional(),
  /** The approval the person answered when they gave it. */
  approvalId: z.string().min(1).max(128),
  createdAt: instantSchema,
  expiresAt: instantSchema.optional(),
});
export type PermissionGrant = z.infer<typeof permissionGrantSchema>;
