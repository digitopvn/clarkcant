import type { SceneItem, WaitingItem, WorkEntry } from "@clarkcant/contracts";

import type { TimelineMessage } from "../../api.ts";

/** One piece of work on a phone: the node's record of it, the card that says what it changed, or both. */
export interface PhoneTask {
  id: string;
  title: string;
  state: WorkEntry["state"];
  agent?: string | undefined;
  /** The agent it waits for, and the last line its own agent wrote while it works. */
  waitsFor?: string | undefined;
  lastWords?: string | undefined;
  conversationId?: string | undefined;
  startedAt?: string | undefined;
  endedAt?: string | undefined;
  /** Its card in the conversation on screen, with the change it made. `undefined` for work of another conversation. */
  card?: { block: Record<string, unknown>; messageId: string; index: number } | undefined;
}

export interface PhoneWorkLists {
  /** What cannot go on without the person, the one that expires first at the top. */
  waiting: readonly WaitingItem[];
  running: readonly PhoneTask[];
  /** The newest first, and only as many as a glance takes in. */
  ended: readonly PhoneTask[];
  /** What is on the canvas and is not one of the tasks above. */
  things: readonly SceneItem[];
}

export const ENDED_SHOWN = 8;

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

const STATE_OF_OUTCOME: Readonly<Record<string, WorkEntry["state"]>> = {
  succeeded: "done",
  failed: "failed",
  cancelled: "stopped",
  "not-verified": "interrupted",
};

/** The newest card of each task in the conversation. A review of a change is a task of its own, with a card of its own. */
function cardsOf(messages: readonly TimelineMessage[], conversationId: string | undefined): PhoneTask[] {
  const found = new Map<string, PhoneTask>();
  for (const message of messages) {
    message.blocks.forEach((block, index) => {
      if (block.type !== "task-summary-card" || block.owner !== "host") return;
      const id = text(block.taskId);
      if (id === undefined) return;
      const endedAt = text(block.updatedAt);
      found.delete(id);
      found.set(id, {
        id,
        title: text(block.goal) ?? id,
        state: STATE_OF_OUTCOME[String(block.outcome)] ?? "interrupted",
        conversationId,
        endedAt,
        card: { block, messageId: message.messageId, index },
      });
    });
  }
  return [...found.values()];
}

const newest = (a: PhoneTask, b: PhoneTask): number => (b.endedAt ?? b.startedAt ?? "").localeCompare(a.endedAt ?? a.startedAt ?? "");
const going = (state: WorkEntry["state"]): boolean => state === "running" || state === "queued";

/**
 * What a phone shows of the workspace: the same work, the same questions and the same things as on every other screen,
 * one under another. It arranges them and keeps none of its own.
 *
 * A terminal is left out: it is a place to type in rather than work that goes on or ends, and a phone has none.
 */
export function phoneWork(input: {
  work: readonly WorkEntry[];
  waiting: readonly WaitingItem[];
  messages: readonly TimelineMessage[];
  conversationId: string | undefined;
  items: readonly SceneItem[];
}): PhoneWorkLists {
  const tasks = new Map(cardsOf(input.messages, input.conversationId).map((task) => [task.id, task]));
  for (const { workId, kind, title, state, agent, waitsFor, lastWords, conversationId, startedAt, endedAt } of input.work) {
    if (kind === "terminal") continue;
    // The card is written when the work has ended, so while the node still lists it as going the node is the newer one.
    tasks.set(workId, { id: workId, title, state, agent, waitsFor, lastWords, conversationId, startedAt, endedAt, card: tasks.get(workId)?.card });
  }
  const all = [...tasks.values()].sort(newest);
  return {
    waiting: [...input.waiting].sort((a, b) => (a.expiresAt ?? "9").localeCompare(b.expiresAt ?? "9") || a.requestedAt.localeCompare(b.requestedAt)),
    running: all.filter((task) => going(task.state)),
    ended: all.filter((task) => !going(task.state)).slice(0, ENDED_SHOWN),
    things: input.items.filter(({ target }) => !(target.kind === "task" && tasks.has(target.taskId)) && !(target.kind === "background-work" && tasks.has(target.workId))),
  };
}
