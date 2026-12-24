import { z } from "zod";

import { codingAgentWorkSchema } from "./tasks.ts";

/**
 * Work for a coding agent that waits for another agent's to be done, as it is kept until then.
 *
 * `what` says what the first one's work is to it: `review` reads the changes, `made` goes on in the copy they are in,
 * and `fresh` only waits, because the person named another project or branch. Which run and which revision that is can
 * only be known once the first one has ended, so `work` holds none: it is what a start without them would be.
 */
export const taskFollowUpRequestSchema = z.strictObject({
  version: z.literal(1),
  what: z.enum(["review", "made", "fresh"]),
  /** What the person wants done, complete on its own. Empty only for a review nothing more was said of. */
  goal: z.string().max(4_000),
  path: z.string().min(1).max(1_000),
  /** The person wants it to act on what a review of those changes said. */
  withReview: z.literal(true).optional(),
  work: codingAgentWorkSchema.refine((work) => !work.continues && !work.review, "what it goes on from is known only once the first one ended"),
});
export type TaskFollowUpRequest = z.infer<typeof taskFollowUpRequestSchema>;

/**
 * `waiting` until the first one ends, then `started`, once, as the task with the same id. `held` when the first one did
 * not succeed: nothing starts it but the person. `dropped` when it was stopped before it started.
 */
export const TASK_FOLLOW_UP_STATES = ["waiting", "held", "started", "dropped"] as const;
export type TaskFollowUpState = (typeof TASK_FOLLOW_UP_STATES)[number];
