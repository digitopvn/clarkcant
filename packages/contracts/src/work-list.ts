import { z } from "zod";

/**
 * One piece of work as the node lists it (`GET /work`): no process id, no path beyond its title, no environment.
 *
 * `workId` is the id a stop takes, and for a task it is the task's own id. Work that has ended is listed for a while
 * when it is asked for; how it ended is in its conversation, which outlives this list.
 */
export const workEntrySchema = z.strictObject({
  workId: z.string().min(1),
  kind: z.enum(["background", "command", "task", "terminal", "job"]),
  title: z.string(),
  state: z.enum(["queued", "running", "done", "failed", "stopped", "interrupted"]),
  /** The installed coding agent doing the work, by the name it goes by, when one is. */
  agent: z.string().optional(),
  conversationId: z.string().optional(),
  startedAt: z.string(),
  endedAt: z.string().optional(),
  /** For queued background work: its place in the queue, 1 being next. */
  position: z.number().int().optional(),
  /** A terminal that is open with no command running in it, as far as the node can tell. */
  idle: z.boolean().optional(),
});
export type WorkEntry = z.infer<typeof workEntrySchema>;
