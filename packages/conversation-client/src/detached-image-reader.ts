import type { DetachedBridge } from "./DetachedWidgetSurface.tsx";

/** Leave room in the host's eight in-flight slots for actions and a refresh, even with a full gallery. */
export function detachedImageReader(bridge: Pick<DetachedBridge, "imageRead">) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (reference: string, signal: AbortSignal): Promise<string> => {
    if (active < 4) active += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      signal.throwIfAborted();
      const answer = await bridge.imageRead?.(reference);
      signal.throwIfAborted();
      if (!answer?.ok) throw new Error("Image unavailable");
      return URL.createObjectURL(new Blob([new Uint8Array(answer.bytes)], { type: answer.mimeType }));
    } finally {
      const next = waiting.shift();
      if (next === undefined) active -= 1;
      else next();
    }
  };
}
