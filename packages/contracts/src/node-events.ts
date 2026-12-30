import { z } from "zod";

/**
 * What the node's one event stream (`GET /events`) says.
 *
 * An event says that something changed, never what: a client reads the ordinary route again, so there is one place that
 * decides what a caller may see. It carries at most an id, and no words, titles, values or secrets.
 */
export const NODE_EVENTS_VERSION = 1;

/** The `/ws` frames that start and stop the same stream on one socket. */
export const NODE_EVENTS_SUBSCRIBE_FRAME = "subscribe";
export const NODE_EVENTS_UNSUBSCRIBE_FRAME = "unsubscribe";

export const NODE_EVENT_TYPES = [
  "inbox.changed",
  "work.changed",
  "conversation.updated",
  "workspace.changed",
  "model.changed",
  "readiness.changed",
  "emergency-stop.changed",
] as const;

export type NodeEventType = (typeof NODE_EVENT_TYPES)[number];

export const nodeEventSchema = z.strictObject({
  v: z.literal(NODE_EVENTS_VERSION),
  type: z.enum(NODE_EVENT_TYPES),
  /** For `conversation.updated`: which conversation. Absent when the change may concern any of them. */
  conversationId: z.string().min(1).max(200).optional(),
});

export type NodeEvent = z.infer<typeof nodeEventSchema>;

/** The first frame of every stream. `resumed: false` tells the client to read everything again. */
export const nodeEventsReadySchema = z.object({
  v: z.literal(NODE_EVENTS_VERSION),
  resumed: z.boolean(),
  cursor: z.string().max(100),
});

export type NodeEventsReady = z.infer<typeof nodeEventsReadySchema>;
