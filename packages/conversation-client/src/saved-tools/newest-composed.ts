import type { Timeline } from "../api.ts";

/** The composed widget nearest the end of the conversation: the one a person means by "this" in "save this as a tool". */
export function newestComposed(timeline: Pick<Timeline, "messages" | "instances"> | undefined): string | undefined {
  const composed = new Set(timeline?.instances.filter((instance) => instance.definitionId === "canvas.overview@1").map((instance) => instance.instanceId));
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
