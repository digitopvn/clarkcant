import { z } from "zod";

import { conversationIdSchema, instantSchema, sceneIdSchema, sceneItemIdSchema, sequenceSchema } from "./primitives.ts";
import { AGENT_WORDS_MAX } from "./work-list.ts";

/**
 * What each item on a scene is showing now, as the node that holds it describes it.
 *
 * A scene stores where things are and never what is in them, so a screen that draws thirty items without mounting all
 * thirty needs a name, a line of content and a state for each. That is this, read from the node's own records when it is
 * asked for. It is a description and nothing more: it grants nothing, starts nothing and is not kept by the scene.
 */

/** What an item looks like, coarsely enough for an icon and for "the photo from before". */
export const SCENE_ITEM_LOOKS = [
  "image",
  "video",
  "audio",
  "document",
  "chart",
  "table",
  "calendar",
  "map",
  "board",
  "form",
  "list",
  "diagram",
  "timeline",
  "code",
  "app",
  "card",
  "note",
  "conversation",
  "task",
  "work",
  "file",
] as const;
export const sceneItemLookSchema = z.enum(SCENE_ITEM_LOOKS);
export type SceneItemLook = z.infer<typeof sceneItemLookSchema>;

/**
 * Whether an item can be shown here now.
 *
 * `missing`: the thing itself is gone. `disabled`: its package is not running on this node. `incompatible`: it is here,
 * and in a form this node cannot draw. `elsewhere`: another computer holds it, and this one cannot say how it is.
 */
export const SCENE_ITEM_STATES = ["ready", "missing", "disabled", "incompatible", "elsewhere"] as const;
export const sceneItemStateSchema = z.enum(SCENE_ITEM_STATES);
export type SceneItemState = z.infer<typeof sceneItemStateSchema>;

/**
 * How a task or background work on the canvas is going, read from its own record.
 *
 * `waiting` holds it until something outside it happens, an answer or an approval among them. `interrupted` is work whose
 * node stopped under it. `unsure` is an outside effect nobody has confirmed: neither done nor failed, and never drawn as
 * either.
 */
export const SCENE_ITEM_ACTIVITIES = ["queued", "running", "waiting", "paused", "done", "failed", "stopped", "interrupted", "unsure"] as const;
export const sceneItemActivitySchema = z.enum(SCENE_ITEM_ACTIVITIES);
export type SceneItemActivity = z.infer<typeof sceneItemActivitySchema>;

export const SCENE_CONTENTS_LIMITS = { nameMaxChars: 200, summaryMaxChars: 280, headingMaxChars: 80, headings: 40 } as const;

export const sceneItemContentsSchema = z.strictObject({
  itemId: sceneItemIdSchema,
  look: sceneItemLookSchema,
  state: sceneItemStateSchema,
  /** The thing's own name. `null` when it has none, so the screen says what kind of thing it is in the person's language. */
  name: z.string().min(1).max(SCENE_CONTENTS_LIMITS.nameMaxChars).nullable(),
  /** The first of what it says, as text. `null` when it says nothing. */
  summary: z.string().min(1).max(SCENE_CONTENTS_LIMITS.summaryMaxChars).nullable(),
  /** For something with tables: what they and their columns are called, which is often how a person speaks of it. */
  headings: z.array(z.string().min(1).max(SCENE_CONTENTS_LIMITS.headingMaxChars)).max(SCENE_CONTENTS_LIMITS.headings).optional(),
  /** For a widget: which one, so a screen can say what is missing and choose a renderer. */
  definitionId: z.string().min(1).max(160).nullable(),
  /** For a widget: whether it has live content of its own that only one view at a time may own. */
  live: z.boolean(),
  /** For a task or background work: how it is going. `null` for everything else. */
  activity: sceneItemActivitySchema.nullable(),
  /** For a task a coding agent is at: the last line it wrote, as a quote of it. Absent when it wrote nothing yet. */
  agentWords: z.strictObject({ agent: z.string().min(1).max(80), words: z.string().min(1).max(AGENT_WORDS_MAX) }).optional(),
  /** The conversation it came from, where it came from one, so a screen can go back to it. */
  conversationId: conversationIdSchema.nullable(),
  conversationTitle: z.string().min(1).max(SCENE_CONTENTS_LIMITS.nameMaxChars).nullable(),
  /** The other computer it is on, or that does its work, by the name the person knows it by. */
  computer: z.string().min(1).max(SCENE_CONTENTS_LIMITS.nameMaxChars).optional(),
  /** When what it shows last changed, as far as this node knows. */
  changedAt: instantSchema,
});
export type SceneItemContents = z.infer<typeof sceneItemContentsSchema>;

/** The answer of `GET /workspace/scenes/:sceneId/contents`. */
export const sceneContentsResponseSchema = z.strictObject({
  v: z.literal(1),
  sceneId: sceneIdSchema,
  /** The scene these describe. A screen that has moved on asks again. */
  revision: sequenceSchema,
  items: z.array(sceneItemContentsSchema),
});
export type SceneContentsResponse = z.infer<typeof sceneContentsResponseSchema>;
