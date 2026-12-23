import type { Timeline } from "../api.ts";

/** The definition every mini-app is an instance of. */
export const COMPOSED = "canvas.overview@1";

/** The composed widget nearest the end of the conversation: what "this" means in "save this as a tool" with none open. */
export function newestComposed(timeline: Pick<Timeline, "messages" | "instances"> | undefined): string | undefined {
  const composed = new Set(timeline?.instances.filter((instance) => instance.definitionId === COMPOSED).map((instance) => instance.instanceId));
  for (const message of [...(timeline?.messages ?? [])].reverse()) {
    for (const block of [...message.blocks].reverse()) {
      const instanceId = instanceOf(block);
      if (instanceId !== undefined && composed.has(instanceId)) return instanceId;
    }
  }
  return undefined;
}

function instanceOf(block: Record<string, unknown>): string | undefined {
  const snapshot = (block.snapshot ?? {}) as Record<string, unknown>;
  return block.type === "surface" && typeof snapshot.instanceId === "string" ? snapshot.instanceId : undefined;
}
