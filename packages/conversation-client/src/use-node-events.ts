import { useEffect, useRef } from "react";

import type { NodeEvent, NodeEventType } from "@clarkcant/contracts";

import type { NodeEvents, NodeEventsStatus } from "./node-events.ts";

/** How often a surface asks while the stream is not to be had. */
export const NODE_EVENTS_FALLBACK_MS = 5_000;

export interface UseNodeEventsInput {
  topics: readonly NodeEventType[];
  /**
   * Read what this surface shows. A promise is waited for, so reads never overlap. `live` turns false once the reader
   * this answer was for is gone, such as after a change of node. A promise that rejects is asked again shortly: no
   * further event may come for what could not be read.
   */
  load: (live: () => boolean) => unknown;
  /** Read again when this changes. */
  refreshKey?: unknown;
  /** How often to ask while the stream is down; 0 for a surface that never asked on a timer. */
  fallbackMs?: number;
  /** Whether changes matter while the page is hidden. */
  whileHidden?: () => boolean;
  /** Leave a change out, such as another conversation's. */
  accepts?: (event: NodeEvent) => boolean;
  enabled?: boolean;
  /** False for a surface that already reads itself when it appears. */
  readOnStart?: boolean;
}

/**
 * Keep what a surface shows current from the node's event stream: it reads once, again whenever the node says one of its
 * topics changed, and on a timer only while there is no stream.
 */
export function useNodeEvents(client: { events: NodeEvents }, input: UseNodeEventsInput): void {
  const latest = useRef(input);
  latest.current = input;
  const { refreshKey, fallbackMs = NODE_EVENTS_FALLBACK_MS, enabled = true, readOnStart = true } = input;
  const topics = input.topics.join(",");

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let reading = false;
    let more = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const live = (): boolean => !stopped;
    const read = (): void => {
      if (stopped) return;
      if (reading) {
        more = true;
        return;
      }
      const result = latest.current.load(live);
      if (!(result instanceof Promise)) return;
      reading = true;
      clearTimeout(retry);
      void result
        .catch(() => {
          if (!stopped) retry = setTimeout(read, NODE_EVENTS_FALLBACK_MS);
        })
        .finally(() => {
          reading = false;
          if (more) {
            more = false;
            read();
          }
        });
    };
    const follow = (status: NodeEventsStatus): void => {
      if (status === "down" && fallbackMs > 0) {
        timer ??= setInterval(() => {
          if (typeof document === "undefined" || !document.hidden || latest.current.whileHidden?.() === true) read();
        }, fallbackMs);
      } else {
        clearInterval(timer);
        timer = undefined;
      }
    };
    if (readOnStart) read();
    const unsubscribe = client.events.subscribe({
      topics: topics.split(",") as NodeEventType[],
      onChange: (event) => {
        if (event === undefined || latest.current.accepts?.(event) !== false) read();
      },
      onStatus: follow,
      whileHidden: () => latest.current.whileHidden?.() === true,
    });
    return () => {
      stopped = true;
      clearInterval(timer);
      clearTimeout(retry);
      unsubscribe();
    };
  }, [client, topics, refreshKey, fallbackMs, enabled, readOnStart]);
}
