import type { LiveSegment } from "../live-reply.ts";

/**
 * What is being made right now, as far as this page knows it: a sentence a create tile put in the composer, the send
 * that carried it, and the steps of the reply that send started. Nothing here is estimated, so there is no percentage:
 * only the steps the reply reported and how many of them ended.
 */

export interface Creation {
  kindId: string;
  /** What the person sent, which names what is being made until the node lists it. */
  request: string;
  /** Steps of the reply that ended well. */
  done: number;
  /** The step under way, in the node's own words, when there is one. */
  step: string | undefined;
}

export interface ArmedCreation {
  kindId: string;
  /** The create tile's sentence. The send that still carries it is the one that makes the thing. */
  prompt: string;
}

/** The turn as the conversation holds it. */
export interface CreationTurn {
  busy: boolean;
  /** The message being sent, while it is still drawn as pending. */
  sentText: string | undefined;
  segments: readonly LiveSegment[];
}

export function creationSteps(segments: readonly LiveSegment[]): { done: number; step: string | undefined } {
  let done = 0;
  let step: string | undefined;
  for (const segment of segments) {
    if (segment.kind !== "tool") continue;
    if (segment.block.status === "done") done += 1;
    else if (segment.block.status === "running" && typeof segment.block.label === "string") step = segment.block.label;
  }
  return { done, step };
}

/** Whether this send is the one the tile armed: the person may add to the sentence, not replace it. */
export function carriesCreation(armed: ArmedCreation, sentText: string): boolean {
  return sentText.includes(armed.prompt.trim());
}
