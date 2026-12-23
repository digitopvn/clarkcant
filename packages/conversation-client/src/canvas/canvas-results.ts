import type { SceneTarget, SceneSize } from "@clarkcant/contracts";

import type { Timeline } from "../api.ts";

/**
 * Something of this node's that can stand on the canvas, named the way a card in the conversation knows it.
 *
 * It is a scene's target without the computer: whatever a card on this screen shows is held by the node it talks to.
 */
export type CanvasThing =
  | { kind: "widget"; instanceId: string; conversationId: string }
  | { kind: "artifact"; artifactId: string; revision: string }
  | { kind: "task"; taskId: string }
  | { kind: "background-work"; workId: string }
  | { kind: "conversation"; conversationId: string };

/** One of those, as it is put on the canvas. */
export interface CanvasResult {
  thing: CanvasThing;
  /** The size it is drawn at where it came from, when that says something about how much room it needs. */
  size?: SceneSize;
  /** What it was called there, for a thing with no name of its own. */
  title?: string;
}

/** The same thing has the same key wherever it is named; a new revision of a file is still that file. */
export function thingKey(thing: CanvasThing | SceneTarget): string {
  switch (thing.kind) {
    case "widget":
      return `widget:${thing.instanceId}`;
    case "artifact":
      return `artifact:${thing.artifactId}`;
    case "task":
      return `task:${thing.taskId}`;
    case "background-work":
      return `work:${thing.workId}`;
    case "conversation":
      return `conversation:${thing.conversationId}`;
    case "note":
      return "note";
  }
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** A widget a conversation shows. */
export const widgetResult = (instanceId: string, conversationId: string): CanvasResult => ({ thing: { kind: "widget", instanceId, conversationId } });

/** The file an artifact card shows, or `undefined` when the card does not say which bytes it is about. */
export function artifactThing(block: Record<string, unknown>): CanvasResult | undefined {
  const [artifactId, revision, title] = [text(block.artifactId), text(block.digest), text(block.label)];
  if (artifactId === undefined || revision === undefined) return undefined;
  return { thing: { kind: "artifact", artifactId, revision }, ...(title === undefined ? {} : { title: title.slice(0, 200) }) };
}

type Message = Timeline["messages"][number];

export const isReply = (message: Message): boolean => message.role === "assistant" && message.hostWritten === undefined;

/** The last reply a person had read when the canvas came over the conversation. One still being written is not read yet. */
export function readReply(messages: readonly Message[], replying: boolean): string | undefined {
  const read = replying ? messages.slice(0, messages.findLastIndex((message) => message.role === "user") + 1) : messages;
  return read.findLast(isReply)?.messageId;
}

/** The newest thing a message shows that a person would call its result: a widget, or a file. */
export function resultIn(message: Message, conversationId: string): CanvasResult | undefined {
  for (const block of message.blocks.toReversed()) {
    const instanceId = text((block.snapshot as { instanceId?: unknown } | undefined)?.instanceId);
    if (instanceId !== undefined) return { thing: { kind: "widget", instanceId, conversationId } };
    const file = block.type === "artifact" ? artifactThing(block) : undefined;
    if (file !== undefined) return file;
  }
  return undefined;
}
