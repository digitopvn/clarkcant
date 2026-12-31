import { z } from "zod";
import { jsonObject } from "./any-json.ts";

import { MAX_FIELD_OPTIONS, MAX_TEXT_LENGTH } from "./form-fields.ts";

/**
 * What a person has typed into a note or a form and not yet saved or sent, kept by the node so a reload or a restart
 * brings it back.
 *
 * A draft is not the widget's state: Clark never reads it, a machine surface can neither read nor write it, and saving
 * or sending is still the person's own press.
 */

export const NOTE_ID = "canvas.note@1";
/** The view operation a note's Save writes through: the body the node stores becomes what was saved. */
export const NOTE_SAVE_OPERATION = "note.save";
/** The longest body a note holds, saved or not. */
export const NOTE_BODY_MAX = 4_000;

/** The built-in widgets whose unsaved words the node keeps. */
export const DRAFT_WIDGET_IDS: readonly string[] = [NOTE_ID, "canvas.form@1"];

export const noteBodySchema = z.strictObject({ body: z.string().max(NOTE_BODY_MAX) });

/**
 * What a note's Save carries: the words, and the saved revision they were typed over. The node refuses a base that is no
 * longer the saved one (`NOTE_CHANGED`), so words typed before another window's save are never written over it unseen.
 */
export const noteSaveInputSchema = z.strictObject({
  body: z.string().max(NOTE_BODY_MAX),
  baseRevision: z.number().int().nonnegative(),
});

/**
 * A form's values as they stand, which need not pass the fields' rules yet: a half-typed number is still what the person
 * typed. Each value is one of the shapes a field control holds, and no larger than a field may be.
 */
const formDraftValueSchema = z.union([
  z.string().max(MAX_TEXT_LENGTH),
  z.number(),
  z.boolean(),
  z.array(z.string().max(120)).max(MAX_FIELD_OPTIONS),
  z.strictObject({ start: z.string().max(40).optional(), end: z.string().max(40).optional() }),
]);
export const formDraftSchema = z.strictObject({
  values: z.record(z.string().max(40), formDraftValueSchema),
  /**
   * The approval these values were sent to wait on. Once the node has run what was approved, the draft is dropped, so
   * what was already sent does not come back filled in. Any later change to the form writes the draft without it.
   */
  awaitingApproval: z.string().min(1).max(128).optional(),
});

export const widgetDraftWriteSchema = z.strictObject({
  /** The draft's change count this page last saw; a newer one is refused rather than written over. */
  expectedVersion: z.number().int().nonnegative(),
  /** `null` discards the draft. */
  draft: jsonObject.nullable(),
  /** The revision of what was saved that these words were typed over. */
  baseRevision: z.number().int().nonnegative().optional(),
});
export type WidgetDraftWriteRequest = z.infer<typeof widgetDraftWriteSchema>;

/** A kept draft as a page reads it. `draft` is absent when nothing is kept. */
export interface WidgetDraftRead {
  version: number;
  draft?: Record<string, unknown>;
  baseRevision?: number;
  savedAt?: string;
}
