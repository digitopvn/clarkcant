import { z } from "zod";

import { conversationIdSchema, instantSchema } from "./primitives.ts";

/**
 * Which of the person's screens are open just now, and which one they are talking to.
 *
 * One person has one Clark on several screens. Each open page says now and then what it is doing, and hears what the
 * others are, which is enough for three things: only one screen has the microphone and the voice, a screen that the
 * conversation moved away from is told where it went, and a notice is shown on one screen instead of all of them.
 *
 * It is presence and nothing more. A report grants nothing, starts nothing on the node and is not written down: it is
 * forgotten soon after a page stops reporting, and with the process. Where each screen looks (its camera, zoom and
 * selection) is not part of it, because no other screen has a use for that.
 */
export const SCREEN_SHAPES = ["phone", "tablet", "desktop"] as const;
export const screenShapeSchema = z.enum(SCREEN_SHAPES);
export type ScreenShape = z.infer<typeof screenShapeSchema>;

export const SCREEN_LIMITS = {
  /** A page that said nothing for this long is gone. Longer than a minute: a browser lets a hidden page run once in one. */
  goneMs: 75_000,
  /** One the person is at is in front, so it reports every ten seconds. A silent one was killed or cut off, and nobody is at it. */
  attendedGoneMs: 15_000,
  /** One that has the microphone reports every few seconds, so a silent one is not kept waiting for. */
  voiceGoneMs: 12_000,
  /** The most screens remembered at once. The one silent for longest makes room. */
  screens: 32,
  /** The most notices named in one report. */
  notices: 64,
} as const;

/** A notice as every screen names it, so that a reminder about the same thing is another one. Never what it says. */
const noticeNameSchema = z.string().min(1).max(200);

/** `PUT /workspace/screens/{clientId}` */
export const screenReportSchema = z.strictObject({
  v: z.literal(1),
  shape: screenShapeSchema,
  /** The person is at it: it is in front, has the keyboard or the last touch, and was used in the last few minutes. */
  attended: z.boolean(),
  conversationId: conversationIdSchema.nullable(),
  /** The voice conversation is there, or about to be, also while its microphone is off: another screen has to take it over. */
  voice: z.boolean(),
  /** Whether it could show a notice outside its own page now. One in front of the person needs none, and says no. */
  notifies: z.boolean(),
  /** The notices that just arrived here, when it asks whether they are its to show. Only for a node that answers with `told`. */
  notices: z.array(noticeNameSchema).max(SCREEN_LIMITS.notices).optional(),
});
export type ScreenReport = z.infer<typeof screenReportSchema>;

/** Another open screen, as this one may know it. */
export const otherScreenSchema = z.strictObject({
  shape: screenShapeSchema,
  attended: z.boolean(),
  conversationId: conversationIdSchema.nullable(),
  voice: z.boolean(),
  seenAt: instantSchema,
});
export type OtherScreen = z.infer<typeof otherScreenSchema>;

export const screenAnswerSchema = z.strictObject({
  v: z.literal(1),
  /** The one used most recently first. */
  others: z.array(otherScreenSchema).max(SCREEN_LIMITS.screens),
  /** Whether a notice that arrives now is this screen's to show. At most one screen is told yes. */
  tells: z.boolean(),
  /** Those of the named notices that were another screen's to show already, also when that one has gone since. Missing on an older node. */
  told: z.array(noticeNameSchema).max(SCREEN_LIMITS.notices).optional(),
  /** The person went on talking on another screen: this one lets go of the microphone and says where it went. */
  movedTo: z.strictObject({ shape: screenShapeSchema, at: instantSchema }).nullable(),
});
export type ScreenAnswer = z.infer<typeof screenAnswerSchema>;

/** `POST /workspace/screens/{clientId}/take-over`: the person pressed "continue here". */
export const screenTakeOverSchema = z.strictObject({ v: z.literal(1), shape: screenShapeSchema });
export type ScreenTakeOver = z.infer<typeof screenTakeOverSchema>;
