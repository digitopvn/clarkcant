import { z } from "zod";

import { dataClassSchema } from "./data-class.ts";
import { instantSchema } from "./primitives.ts";

/**
 * A recurring weakness the host noticed in what already happened, and what might help.
 *
 * A hypothesis is a proposal to a person. It carries no field that changes, enables or permits anything, and nothing in
 * the node acts on one. It is worked out from the node's own records when asked, so it holds counts and record ids
 * only: no goal, message, command, output, error text or credential can be part of one.
 */

export const IMPROVEMENT_VERSION = 1;

/** The most record ids one hypothesis cites. The counts say how many there were. */
export const IMPROVEMENT_EVIDENCE_REFS_MAX = 10;
/** The most hypotheses one answer carries. */
export const IMPROVEMENT_HYPOTHESES_MAX = 10;

export const IMPROVEMENT_SIGNALS = [
  /** A coding agent's runs often ended in failure. */
  "assistant-failed",
  /** A coding agent's runs often needed something added while they worked. */
  "assistant-needed-more",
  /** A tool's jobs often failed. */
  "tool-failed",
  /** Nobody could tell whether a tool's outside change happened. */
  "tool-outcome-unknown",
  /** The person keeps approving the same tool although the card offered to remember it. */
  "approval-repeated",
  /** The person keeps refusing the same tool when it asks. */
  "approval-refused",
  /** The person said a skill's served version went wrong. */
  "skill-failed",
] as const;
export const improvementSignalSchema = z.enum(IMPROVEMENT_SIGNALS);
export type ImprovementSignal = z.infer<typeof improvementSignalSchema>;

export const improvementHypothesisSchema = z.strictObject({
  version: z.literal(IMPROVEMENT_VERSION),
  /** The same signal about the same subject keeps the same id. */
  hypothesisId: z.string().min(1).max(400),
  signal: improvementSignalSchema,
  /** What it is about. `id` is the node's own identifier; `label` is what a person would call it. */
  subject: z.strictObject({
    kind: z.enum(["assistant", "tool", "skill"]),
    id: z.string().min(1).max(200),
    label: z.string().min(1).max(300),
  }),
  /** `count` of `total` records between `from` and `to` showed the weakness; `refs` are some of those `count`. */
  evidence: z.strictObject({
    count: z.int().positive(),
    total: z.int().positive(),
    windowDays: z.int().positive(),
    from: instantSchema,
    to: instantSchema,
    refs: z.array(z.string().min(1).max(160)).min(1).max(IMPROVEMENT_EVIDENCE_REFS_MAX),
  }),
  /** How much evidence there is, not how likely the proposal is to work. */
  confidence: z.enum(["low", "medium", "high"]),
  dataClass: dataClassSchema,
});
export type ImprovementHypothesis = z.infer<typeof improvementHypothesisSchema>;

/** What `GET /improvements` answers: each hypothesis with its two sentences in the person's language. */
export const improvementsResponseSchema = z.strictObject({
  version: z.literal(IMPROVEMENT_VERSION),
  checkedAt: instantSchema,
  windowDays: z.int().positive(),
  hypotheses: z
    .array(
      improvementHypothesisSchema.extend({
        finding: z.string().min(1).max(500),
        proposedChange: z.string().min(1).max(500),
      }),
    )
    .max(IMPROVEMENT_HYPOTHESES_MAX),
  /** How many findings the person has dismissed and is not being shown. */
  dismissed: z.int().nonnegative(),
});
export type ImprovementsResponse = z.infer<typeof improvementsResponseSchema>;

/**
 * The findings the person dismissed, by hypothesis id, with when. A dismissal holds for the observer's window: after that
 * none of the records the person saw is counted any more, so what is found then is new.
 */
export const improvementDismissalsSchema = z
  .record(z.string().min(1).max(400), instantSchema)
  .refine((entries) => Object.keys(entries).length <= 200, "too many dismissals are kept");
export type ImprovementDismissals = z.infer<typeof improvementDismissalsSchema>;
