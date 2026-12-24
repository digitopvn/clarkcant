import { type ReactElement, useEffect, useRef } from "react";

import type { TimelineMessage } from "../api.ts";
import { SurfaceViewStoreProvider } from "../surface-view-state.tsx";
import { TimelineMessageRow, type TimelineMessageRowProps } from "../TimelineMessageRow.tsx";

/** The host's own cards that ask something or show something finished: what a voice alone cannot answer or look at. */
const CARDS: ReadonlySet<unknown> = new Set([
  "question-card", "approval-card", "form-card", "credential-card", "connection-card", "project-picker-card",
  "task-progress-card", "task-summary-card", "code-diff-card",
]);

/** A turn that could not be answered, with the button that puts it right. Past once anything newer is written. */
const isStuck = (block: TimelineMessage["blocks"][number]): boolean => block["type"] === "system-card" && block["status"] === "blocked";

/**
 * The message whose cards the Orb shows while the chat is closed: the newest one written since the Orb was opened, or the
 * question the conversation was already waiting on.
 *
 * What was said is the caption above it, so the words are left out here, apart from a finished draft whose folder and
 * branch are part of the card. A mini-app is left to the chat and the canvas: one frame is mounted once.
 */
export function orbAnswer(messages: readonly TimelineMessage[], openedAfter: string | undefined, answered: readonly string[]): TimelineMessage | undefined {
  const since = openedAfter === undefined ? 0 : messages.findIndex((message) => message.messageId === openedAfter) + 1;
  const fresh = messages.slice(since).findLast((message) => message.role !== "user" && message.blocks.some((block) => CARDS.has(block["type"])));
  const last = messages.at(-1);
  if (last !== undefined && last.messageId !== openedAfter && last.role !== "user" && last.blocks.some(isStuck)) {
    return { ...last, blocks: last.blocks.filter((block) => isStuck(block) || CARDS.has(block["type"])) };
  }
  const waiting = last?.blocks.some((block) => block["type"] === "question-card" && !answered.includes(String(block["questionId"])));
  const found = fresh ?? (waiting === true && last?.role !== "user" ? last : undefined);
  if (found === undefined || found.blocks[0]?.["type"] === "task-summary-card") return found;
  return { ...found, blocks: found.blocks.filter((block) => CARDS.has(block["type"])) };
}

/** The same cards the chat draws, with the same buttons and the same view state, so an answer given here is given there. */
export function OrbAnswer({ store, ...row }: TimelineMessageRowProps & { store: Parameters<typeof SurfaceViewStoreProvider>[0]["store"] }): ReactElement {
  const place = useRef<HTMLDivElement>(null);
  // The Orb is a short screen. An answer that comes in below its edge is brought into view, and only when it comes in.
  const written = `${row.message.messageId} ${String(row.message.blocks.length)}`;
  useEffect(() => {
    // In a block: a browser may answer with a promise, which an effect must not hand back as its clean-up.
    void place.current?.scrollIntoView({ block: "nearest" });
  }, [written]);
  return (
    <SurfaceViewStoreProvider store={store}>
      <div ref={place}><TimelineMessageRow {...row} /></div>
    </SurfaceViewStoreProvider>
  );
}
