import { useCallback, useEffect, useRef, useState } from "react";

import type { Timeline } from "./api.ts";

/** How long to wait before the first look for an answer, and the longest wait between two. */
export const REPLY_LOOK_FIRST_MS = 1_500;
export const REPLY_LOOK_MAX_MS = 10_000;

/**
 * Whether the node is answering this conversation for someone other than this page.
 *
 * A turn belongs to the node, not to the page that asked: it goes on when that page is closed, signed out or cut off,
 * and a second browser that opens the conversation finds it half way. The node says so with each read of the timeline
 * (`Timeline.replying`). `follow` is for a page whose own reply was just cut off, which knows a turn was running and
 * has not been able to ask since.
 */
export function useReplyElsewhere(timeline: Timeline | undefined): { running: boolean; follow: () => void } {
  /** The timeline a cut-off reply left behind. Any newer one is the node's own answer, and says for itself. */
  const [assumedOver, setAssumedOver] = useState<{ timeline: Timeline | undefined } | undefined>(undefined);
  /** The timeline on screen now: a reply is cut off long after the render that sent its message. */
  const shown = useRef(timeline);
  shown.current = timeline;
  const follow = useCallback((): void => setAssumedOver({ timeline: shown.current }), []);
  const assumed = assumedOver !== undefined && assumedOver.timeline === timeline;
  return { running: assumed || timeline?.replying === true, follow };
}

/** Read the conversation again until the answer someone else is waiting for is in it. */
export function useLookForReply(waiting: boolean, refresh: () => void): void {
  useEffect(() => {
    if (!waiting) return;
    let delay = REPLY_LOOK_FIRST_MS;
    let timer: ReturnType<typeof setTimeout>;
    const look = (): void => {
      refresh();
      delay = Math.min(delay * 1.5, REPLY_LOOK_MAX_MS);
      timer = setTimeout(look, delay);
    };
    timer = setTimeout(look, delay);
    return () => clearTimeout(timer);
  }, [refresh, waiting]);
}

/**
 * Read the conversation again when the person comes back to this page: another browser may have carried it on.
 */
export function useRefreshOnReturn(enabled: boolean, refresh: () => void): void {
  useEffect(() => {
    if (!enabled) return;
    const onVisible = (): void => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [enabled, refresh]);
}
