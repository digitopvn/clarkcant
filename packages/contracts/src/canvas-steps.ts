import { z } from "zod";

import { sceneGroupIdSchema, sceneItemIdSchema } from "./primitives.ts";
import { sceneNoteSchema, sceneTitleSchema, WORKSPACE_LIMITS } from "./workspace.ts";

/**
 * What Clark does to the canvas when a person asks for it: the same things a hand can do, as an ordered list.
 *
 * One request is one list, however many things it touches and however many kinds of change it takes, so it is checked
 * whole before any of it is done, is one step to take back, and is told once. Every step names what it is done to by the
 * ids the node found there: a sentence that does not settle which thing is meant is a question and not a step.
 */

export const CANVAS_STEPS_MAX = 20;
export const CANVAS_SIDES = ["left", "right", "up", "down"] as const;
export const canvasSideSchema = z.enum(CANVAS_SIDES);
export type CanvasSide = z.infer<typeof canvasSideSchema>;

const items = z.array(sceneItemIdSchema).min(1).max(WORKSPACE_LIMITS.itemsPerScene);

/** How many times as wide and as high a thing becomes: past these it is a mistake and not a wish. */
export const CANVAS_TIMES = { least: 0.2, most: 5 } as const;

export const canvasChangeStepSchema = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("open"), item: sceneItemIdSchema }),
  /** Nothing on the canvas moves: all of it in view, nearer, further away, or along to one side. */
  z.strictObject({ do: z.literal("view"), view: z.enum(["all", "in", "out", ...CANVAS_SIDES]) }),
  z.strictObject({ do: z.literal("select"), items }),
  z.strictObject({ do: z.literal("remove"), items }),
  /**
   * They keep their places among each other. `to` alone is one place further that way. With `far` it is past everything
   * else there, and with `beside` it is next to that one, on the side `to` says or else on its right.
   */
  z
    .strictObject({ do: z.literal("move"), items, to: canvasSideSchema.optional(), far: z.literal(true).optional(), beside: sceneItemIdSchema.optional() })
    .refine((step) => step.to !== undefined || step.beside !== undefined, { error: "move needs a side in to, or a thing in beside", path: ["to"] })
    .refine((step) => step.far === undefined || step.beside === undefined, { error: "far and beside are two different places", path: ["far"] }),
  z.strictObject({ do: z.literal("size"), items, times: z.number().min(CANVAS_TIMES.least).max(CANVAS_TIMES.most) }),
  /** On top of whatever lies over them, or under whatever they lie over. They keep their order among each other. */
  z.strictObject({ do: z.literal("front"), items }),
  z.strictObject({ do: z.literal("back"), items }),
  z.strictObject({ do: z.literal("pin"), items }),
  z.strictObject({ do: z.literal("unpin"), items }),
  /** One thing, or a group by its own id. */
  z.strictObject({ do: z.literal("rename"), item: z.union([sceneItemIdSchema, sceneGroupIdSchema]), name: sceneTitleSchema }),
  /** `item` is the id the new note gets, so that a later step can name it. */
  z.strictObject({ do: z.literal("note"), item: sceneItemIdSchema, text: sceneNoteSchema, name: sceneTitleSchema.optional(), beside: sceneItemIdSchema.optional() }),
  z.strictObject({ do: z.literal("group"), items: items.min(2, { error: "one thing makes no group" }), name: sceneTitleSchema.optional() }),
  z.strictObject({ do: z.literal("ungroup"), items }),
  z.strictObject({ do: z.literal("arrange") }),
]);
export type CanvasChangeStep = z.infer<typeof canvasChangeStepSchema>;
export const CANVAS_CHANGES: readonly CanvasChangeStep["do"][] = canvasChangeStepSchema.options.map((step) => step.shape.do.value);
export const canvasChangeSchema = z.array(canvasChangeStepSchema).min(1).max(CANVAS_STEPS_MAX);

/** The steps that change what the canvas holds. The others only change what is seen of it. */
export const changesCanvas = (step: CanvasChangeStep): boolean => step.do !== "open" && step.do !== "view" && step.do !== "select";
