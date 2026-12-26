import { z } from "zod";

import { gitObservationBindingSchema, selectedPatchRequestSchema } from "./surfaces.ts";

/**
 * One file a coding agent changed, and what putting it into the project folder comes to now.
 *
 * `ready`: it goes in as the agent left it. `merged`: the person changed it as well and both changes fit. `same`: the
 * project has it already. `conflict`: both changed the same place, so it is the person's to settle. `unsupported`: a link,
 * a very large file or one Clark does not write; `why` says which. `renamedFrom` and `renamedTo` mark a file that only
 * got a new name, seen from the new path and from the old one.
 */
export const codingAgentChangeSchema = z.strictObject({
  path: z.string().min(1).max(4_096),
  change: z.enum(["added", "modified", "deleted"]),
  state: z.enum(["ready", "merged", "same", "conflict", "unsupported"]),
  why: z.enum(["repository", "link", "too-large", "name", "in-the-way"]).optional(),
  renamedFrom: z.string().min(1).max(4_096).optional(),
  renamedTo: z.string().min(1).max(4_096).optional(),
});
export type CodingAgentChange = z.infer<typeof codingAgentChangeSchema>;

const changedFilesSchema = z.array(codingAgentChangeSchema).max(2_000);
const projectFolder = { project: z.string().min(1).max(255), branch: z.string().min(1).max(255).optional() };
/** The reviewed working folder. A detached HEAD has no branch, even at the same commit. */
const destinationSchema = z.strictObject({
  repositoryId: gitObservationBindingSchema.shape.repositoryId,
  ref: z.string().startsWith("refs/heads/").min(12).max(266).nullable(),
  headSha: selectedPatchRequestSchema.shape.headSha,
});

/** `POST /tasks/:id/changes`: what one finished run changed, against the project folder as it is now. Reads only. */
export const codingAgentChangesRequestSchema = z.strictObject({ version: z.union([z.literal(1), z.literal(2)]), binding: gitObservationBindingSchema });
export const codingAgentChangesResponseSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("available"), ...projectFolder, headSha: selectedPatchRequestSchema.shape.headSha,
    digest: selectedPatchRequestSchema.shape.digest, destination: destinationSchema, files: changedFilesSchema,
    /** Files put into the project from this copy before, which can be taken out again. */
    brought: z.number().int().nonnegative(),
  }),
  z.strictObject({ status: z.enum(["unavailable", "busy", "too-large"]) }),
]);
export type CodingAgentChangesResponse = z.infer<typeof codingAgentChangesResponseSchema>;

/**
 * `POST /tasks/:id/changes/bring`: put exactly the revision that was shown into the project folder, all of it or the files
 * named. Written to the working folder only, never staged or committed. Older clients can still read their original
 * view. Their write requests lack a destination and must be refused.
 */
export const legacyBringCodingAgentChangesSchema = selectedPatchRequestSchema.extend({
  files: z.array(codingAgentChangeSchema.shape.path).min(1).max(2_000).optional(),
});
export const bringCodingAgentChangesSchema = legacyBringCodingAgentChangesSchema.extend({ version: z.literal(2), destination: destinationSchema });
export type BringCodingAgentChanges = z.infer<typeof bringCodingAgentChangesSchema>;
/** `POST /tasks/:id/changes/take-out`: take out what was put in from this copy, and nothing else. */
export const takeOutCodingAgentChangesSchema = codingAgentChangesRequestSchema.extend({ version: z.literal(1) });

export const movedCodingAgentChangesSchema = z.discriminatedUnion("status", [
  /** `files` were written. `left` could not be taken out, because the person has changed them since. */
  z.strictObject({ status: z.literal("done"), ...projectFolder, files: changedFilesSchema, left: changedFilesSchema }),
  /** Nothing was written: these files are in the way. */
  z.strictObject({ status: z.literal("conflict"), ...projectFolder, files: changedFilesSchema }),
  /**
   * Nothing was written. `nothing`: the project is that way already. `changed`: the copy or the project is no longer what
   * was looked at. `refused`: the person's own policy says no, or asks and this was not their own hand.
   */
  z.strictObject({ status: z.enum(["nothing", "changed", "busy", "refused", "failed", "too-large", "unavailable"]) }),
]);
export type MovedCodingAgentChanges = z.infer<typeof movedCodingAgentChangesSchema>;
