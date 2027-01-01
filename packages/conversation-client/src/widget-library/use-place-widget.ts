import { useCallback, useRef } from "react";

import type { GatewayClient, Timeline } from "../api.ts";

/** A name for one press of Add. Not `randomUUID`, which a page opened over plain HTTP does not have. */
export function newPlaceRequestId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return `place_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Puts an installed frame widget into the conversation on screen, or into a new one when there is none yet. */
export type PlaceWidget = (input: { widgetId: string; packageId: string; requestId: string }) => Promise<void>;

/**
 * The widget placed from the library, put where the person is.
 *
 * The conversation is read again before the library closes, so the widget is on the page when they come back to it.
 * When any step fails the library stays open, and pressing again carries on: the node answers the same request with
 * what it already placed, and a conversation made for it is used again instead of leaving an empty one.
 */
export function usePlaceWidget({ client, conversationId, onConversationCreated, applyTimeline, onPlaced }: {
  client: GatewayClient;
  conversationId: string | undefined;
  onConversationCreated: (conversationId: string) => void;
  applyTimeline: (timeline: Timeline) => void;
  onPlaced: (instanceId: string) => void;
}): PlaceWidget {
  const made = useRef<string>(undefined);
  const deps = useRef({ client, conversationId, onConversationCreated, applyTimeline, onPlaced });
  deps.current = { client, conversationId, onConversationCreated, applyTimeline, onPlaced };
  return useCallback(async (input) => {
    const { client: node, conversationId: shown } = deps.current;
    const target = shown ?? made.current ?? (made.current = (await node.createConversation("Conversation")).conversationId);
    const { instanceId } = await node.placeWidget({ ...input, conversationId: target });
    const timeline = await node.timelinePage(target, { kind: "latest" });
    made.current = undefined;
    if (deps.current.conversationId === undefined) deps.current.onConversationCreated(target);
    // The person may have gone to another conversation meanwhile. The widget waits in the one it was placed in.
    else if (deps.current.conversationId !== target) return;
    deps.current.applyTimeline(timeline);
    deps.current.onPlaced(instanceId);
  }, []);
}
