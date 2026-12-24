import { z } from "zod";

import { ATTACHMENT_LIMITS } from "./attachments.ts";
import { LENS_NUMBER_MAX, lensIdSchema, lensNumberSchema, lensNumbersSchema } from "./context-lens.ts";
import { attachmentIdSchema, sceneIdSchema, sceneItemIdSchema, sequenceSchema } from "./primitives.ts";

/**
 * What was in front of a person when they began to speak, and what they pressed while they spoke.
 *
 * "Xóa cái bên trái" is about the screen as it was when the sentence started. By the time the words are known the canvas
 * may have been tidied, an item removed or another put in its place, so the page keeps a short memory of what it showed
 * and the node asks for the moment speech began. The answer lives with that one turn: it is held in memory, it expires,
 * and it is dropped when the microphone is muted, the turn is cancelled or the session ends.
 *
 * It says what was where and nothing else. It holds no picture, no text of the page beyond names, no pointer path and
 * nothing from the clipboard; and naming a thing here is never permission to do anything to it.
 */

export const TURN_SCENE_VERSION = 1;
export const TURN_SCENE_LIMITS = { things: 200, chosen: 200, recent: 20, presses: 64, captures: ATTACHMENT_LIMITS.maxPerMessage, targets: 60, refChars: 300, labelChars: 120 } as const;

/**
 * One thing on the screen, by the ids it is stored under: `item:…`, `group:…`, `widget:…`, `widget:…/row:…`,
 * `artifact:…`, `attachment:…`. Never by where it is drawn.
 */
export const turnThingRefSchema = z
  .string()
  .min(3)
  .max(TURN_SCENE_LIMITS.refChars)
  .regex(/^(?:item|group|widget|artifact|attachment):\S/, { error: "must name a thing by its kind and id" });
export type TurnThingRef = z.infer<typeof turnThingRefSchema>;

const labelSchema = z.string().max(TURN_SCENE_LIMITS.labelChars);
/** CSS pixels from the top left of the window. Only ever compared with each other. */
const pixels = z.number().finite().min(-100_000).max(100_000);

export const turnThingSchema = z.strictObject({
  ref: turnThingRefSchema,
  /** `item`, `group`, `widget`, `row`, `artifact` and so on, as the page recognises it. */
  kind: z.string().min(1).max(40),
  label: labelSchema,
  /** The canvas item it is on, when it is on the canvas. */
  itemId: sceneItemIdSchema.nullable(),
  /** The revision it was drawn from, where it has one. */
  revision: z.int().nonnegative().nullable(),
  rect: z.strictObject({ x: pixels, y: pixels, width: pixels.nonnegative(), height: pixels.nonnegative() }),
});
export type TurnThing = z.infer<typeof turnThingSchema>;

const refsSchema = (max: number) => z.array(turnThingRefSchema).max(max);

/** The numbers that were up on the screen, each on the thing it was given to. */
export const turnLensSchema = z.strictObject({
  lensId: lensIdSchema,
  /** `stands`: it is in sight and says what it said when it got its number. One that does not is never given to another. */
  entries: z.array(z.strictObject({ number: lensNumberSchema, ref: turnThingRefSchema, stands: z.boolean() })).min(1).max(LENS_NUMBER_MAX),
  /** The numbers chosen so far. */
  chosen: lensNumbersSchema,
  /** Whether there is a choice before this one to go back to. */
  undoable: z.boolean(),
});
export type TurnLens = z.infer<typeof turnLensSchema>;

export const turnSnapshotSchema = z.strictObject({
  v: z.literal(TURN_SCENE_VERSION),
  /** The page it was taken on. A press from any other page is never joined to it. */
  clientId: z.string().min(1).max(160),
  surface: z.enum(["canvas", "chat"]),
  sceneId: sceneIdSchema.nullable(),
  sceneRevision: sequenceSchema.nullable(),
  /** Whether it is known to be the moment speech began. A node that heard no start asks later, and then nothing may have changed. */
  settled: z.boolean(),
  things: z.array(turnThingSchema).max(TURN_SCENE_LIMITS.things),
  selection: refsSchema(TURN_SCENE_LIMITS.chosen),
  /** What was open on its own, or being worked in. */
  focus: turnThingRefSchema.nullable(),
  /** What the person had in front of them before, newest first. */
  recent: refsSchema(TURN_SCENE_LIMITS.recent),
  /** What they had pinned to what they are writing. */
  pinned: refsSchema(TURN_SCENE_LIMITS.recent),
  /** Left out while nothing is numbered. */
  lens: turnLensSchema.optional(),
});
export type TurnSnapshot = z.infer<typeof turnSnapshotSchema>;

const version = z.literal(TURN_SCENE_VERSION);
const turn = z.int().min(1).max(1_000_000);
const samples = z.int().nonnegative();
/** Presses in one session are counted, never reused, so a lost or repeated one is seen. */
const sequence = z.int().min(1).max(1_000_000);

/** In the first frame of a voice session: this page can answer for what it shows. */
export const turnSceneOfferSchema = z.strictObject({ version, clientId: z.string().min(1).max(160) });
export type TurnSceneOffer = z.infer<typeof turnSceneOfferSchema>;

/** From the page. */
export const turnSceneAnswerSchema = z.strictObject({ type: z.literal("turn-scene"), version, turn, snapshot: turnSnapshotSchema.nullable() });
export const turnPressSchema = z.strictObject({
  type: z.literal("turn-press"),
  version,
  clientId: z.string().min(1).max(160),
  sequence,
  /**
   * The audio samples sent before the press, and at the marker the audio thread returned after it. `null` when the page
   * could not measure one: the press is then known to have happened and not when.
   */
  since: samples.nullable(),
  through: samples.nullable(),
  ref: turnThingRefSchema,
  label: labelSchema,
});
export type TurnPress = z.infer<typeof turnPressSchema>;
export const turnPressesSentSchema = z.strictObject({ type: z.literal("turn-presses-sent"), version, turn, sequence: sequence.or(z.literal(0)) });
/**
 * Why pictures that were just taken could not be used. `off`: the person has not allowed that folder. `unsure`: they were
 * said to be of something and no name settles which those are, so the ones that come with it are only to be asked about.
 */
export const TURN_CAPTURE_REFUSALS = ["off", "none", "unsupported", "failed", "unsure"] as const;
export type TurnCaptureRefusal = (typeof TURN_CAPTURE_REFUSALS)[number];
const capturedSchema = z.array(attachmentIdSchema).max(TURN_SCENE_LIMITS.captures);
export const turnCapturesSchema = z.strictObject({
  type: z.literal("turn-captures"),
  version,
  turn,
  attachmentIds: capturedSchema,
  refused: z.enum(TURN_CAPTURE_REFUSALS).nullable(),
});
export const turnSceneFromPageSchema = z.discriminatedUnion("type", [turnSceneAnswerSchema, turnPressSchema, turnPressesSentSchema, turnCapturesSchema]);
export type TurnSceneFromPage = z.infer<typeof turnSceneFromPageSchema>;

/** With a typed message: what was on the screen as it was sent, and why pictures it asked for could not be brought. */
export const turnSceneSentSchema = z.strictObject({
  version,
  snapshot: turnSnapshotSchema,
  captures: z.enum(TURN_CAPTURE_REFUSALS).nullable(),
  /** With `unsure`: files of this conversation to ask about. The message does not carry them. */
  candidates: capturedSchema.optional(),
});
export type TurnSceneSent = z.infer<typeof turnSceneSentSchema>;

/** Why a thing was taken to be the one that was meant, strongest first. */
export const TURN_TARGET_REASONS = ["named", "numbered", "pressed", "pinned", "selected", "open", "place", "before", "answered"] as const;
export type TurnTargetReason = (typeof TURN_TARGET_REASONS)[number];

/** From the node. */
export const turnSceneAskSchema = z.strictObject({ type: z.literal("turn-scene-ask"), version, turn, sample: samples.nullable() });
export const turnPressesAskSchema = z.strictObject({ type: z.literal("turn-presses-ask"), version, turn });
export const turnCapturesAskSchema = z.strictObject({
  type: z.literal("turn-captures-ask"),
  version,
  turn,
  /** How many were asked for, or `null` for "the ones just taken". */
  count: z.int().min(1).max(TURN_SCENE_LIMITS.captures).nullable(),
  /** What they were said to be of, when that was said. */
  about: z.string().min(1).max(TURN_SCENE_LIMITS.labelChars).optional(),
});
export const turnTargetsSchema = z.strictObject({
  type: z.literal("turn-targets"),
  version,
  turn,
  /** `asking`: one of these is meant and Clark has asked which. `gone`: it is no longer there. `none` takes the marks away. */
  state: z.enum(["found", "asking", "gone", "none"]),
  targets: z.array(z.strictObject({ ref: turnThingRefSchema, label: labelSchema, why: z.enum(TURN_TARGET_REASONS) })).max(TURN_SCENE_LIMITS.targets),
});
export type TurnTargets = z.infer<typeof turnTargetsSchema>;
export const turnSceneFromNodeSchema = z.discriminatedUnion("type", [turnSceneAskSchema, turnPressesAskSchema, turnCapturesAskSchema, turnTargetsSchema]);
export type TurnSceneFromNode = z.infer<typeof turnSceneFromNodeSchema>;
