import { z } from "zod";

/**
 * An answer a person may give together with their yes that settles every later question of the same kind.
 *
 * The one that exists is about a computer that cannot isolate a command: the question is a standing fact about the
 * machine, so its answer can be a standing one too. The host offers it by the digest it writes on the approval, which
 * every surface already carries and sends back; nothing a model writes can add the offer, and the node refuses the
 * answer on an approval that did not make it. Only the person gives it: the routes that take it are person-only
 * (`machine-surfaces.ts`).
 */
export const approvalStandingSchema = z.enum(["unisolated-commands"]);
export type ApprovalStanding = z.infer<typeof approvalStandingSchema>;

/**
 * Begins the digest of an approval that exists only because this computer cannot isolate a command: the policy would
 * have run it without asking on a computer that can. What follows names the conversation or the task that waits for the
 * answer, then what it covers.
 */
export const ISOLATION_QUESTION_DIGEST = "sha256:isolation-question:";

/** The standing answer an approval offers, read from its digest. */
export function standingOffer(operationDigest: string): ApprovalStanding | undefined {
  return operationDigest.startsWith(ISOLATION_QUESTION_DIGEST) ? "unisolated-commands" : undefined;
}
