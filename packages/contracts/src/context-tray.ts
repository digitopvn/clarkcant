import { z } from "zod";

import { ATTACHMENT_LIMITS } from "./attachments.ts";
import { attachmentIdSchema } from "./primitives.ts";

/**
 * The context tray: what a person has attached to their next message, and what they brought in and have not attached.
 *
 * The tray is the page's. The node never learns what is in it, only how many things are: "bỏ ảnh thứ hai" and "xoá hết"
 * are about the tray while it holds something and ordinary words to Clark while it does not, and only a count is needed
 * to tell the two apart.
 */

/** The most things a tray is counted to. More than it can hold, so a count is never cut to a smaller number. */
export const TRAY_ITEMS_MAX = 99;
export const trayItemsSchema = z.int().min(0).max(TRAY_ITEMS_MAX);

/** A place in the tray, counted from 1 in the order it is drawn. `-1` is the last one. */
export const trayPositionSchema = z.union([z.literal(-1), z.int().min(1).max(TRAY_ITEMS_MAX)]);
export type TrayPosition = z.infer<typeof trayPositionSchema>;

/** Several places at once. Below zero they are counted from the end: `-1` is the last one and `-2` the one before it. */
export const trayPositionsSchema = z
  .array(z.union([z.int().min(-TRAY_ITEMS_MAX).max(-1), z.int().min(1).max(TRAY_ITEMS_MAX)]))
  .min(1)
  .max(TRAY_ITEMS_MAX)
  .refine((places) => new Set(places).size === places.length, { error: "the same place twice" });

/**
 * What the person called it. "Ảnh thứ hai" can be the thing numbered 2 or the second of the pictures, which only the page
 * can tell apart. "Ảnh 2" (`trayNumbered`) is the number drawn on the thing.
 */
export const trayThingSchema = z.enum(["item", "picture"]);
export type TrayThing = z.infer<typeof trayThingSchema>;

export const TRAY_INTENT_KINDS = ["tray.attach", "tray.remove", "tray.clear", "tray.pin", "tray.unpin"] as const;
export type TrayIntentKind = (typeof TRAY_INTENT_KINDS)[number];

/**
 * The tray as a live voice session has to know it, sent when it changes.
 *
 * `attachmentIds` is read only on a session the person opened to speak about their files, and replaces the files that
 * session was opened with: one taken out of the tray does not go with the next sentence. An ordinary microphone never
 * gains a file this way.
 */
export const VOICE_TRAY_VERSION = 1;
export const voiceTraySchema = z.strictObject({
  type: z.literal("tray"),
  version: z.literal(VOICE_TRAY_VERSION),
  items: trayItemsSchema,
  attachmentIds: z
    .array(attachmentIdSchema)
    .max(ATTACHMENT_LIMITS.maxPerMessage)
    .refine((ids) => new Set(ids).size === ids.length, { error: "duplicate attachment id" })
    .optional(),
});
export type VoiceTray = z.infer<typeof voiceTraySchema>;
