import type { SavedToolOpenRequest } from "@clarkcant/contracts";
import { useCallback, useRef } from "react";

import type { GatewayClient, Timeline } from "../api.ts";

/** Opens a tool as a new view in the conversation on screen, or in a new one when there is none yet. */
export type OpenSavedTool = (toolId: string, request: Omit<SavedToolOpenRequest, "conversationId">) => Promise<void>;

/**
 * The view opened from a tool, put where the person is.
 *
 * The conversation is read again before the library closes, so what was opened is on the page when they come back to it.
 * When any step fails the library stays with what was chosen, and pressing again carries on: the node answers the same
 * request with the view it already made, and a conversation made for it is used again instead of leaving an empty one.
 */
export function useOpenSavedTool({ client, conversationId, onConversationCreated, applyTimeline, onOpened }: {
  client: GatewayClient;
  conversationId: string | undefined;
  onConversationCreated: (conversationId: string) => void;
  applyTimeline: (timeline: Timeline) => void;
  onOpened: () => void;
}): OpenSavedTool {
  const made = useRef<string>(undefined);
  const deps = useRef({ client, conversationId, onConversationCreated, applyTimeline, onOpened });
  deps.current = { client, conversationId, onConversationCreated, applyTimeline, onOpened };
  return useCallback(async (toolId, request) => {
    const { client: node, conversationId: shown } = deps.current;
    const target = shown ?? made.current ?? (made.current = (await node.createConversation("Conversation")).conversationId);
    await node.savedTools.open(toolId, { ...request, conversationId: target });
    const timeline = await node.timelinePage(target, { kind: "latest" });
    made.current = undefined;
    if (deps.current.conversationId === undefined) deps.current.onConversationCreated(target);
    // The person may have gone to another conversation meanwhile. The view waits in the one it was opened in.
    else if (deps.current.conversationId !== target) return;
    deps.current.applyTimeline(timeline);
    deps.current.onOpened();
  }, []);
}
