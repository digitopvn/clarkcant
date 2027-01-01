import { type Dispatch, useEffect, useRef, useState } from "react";

import type { GatewayClient } from "./api.ts";
import type { AttachmentAction, AttachmentChip } from "./attachments.ts";
import { type DraftSlot, deviceDraftSlot, forgetDraft, readSavedDraft, rememberedChips, saveDraft, tabDraftSlot } from "./saved-draft.ts";

/**
 * Where this screen keeps its draft: the tab for a signed-in browser, the profile for a desktop window that knows which
 * home it is on, and nowhere otherwise.
 */
export interface DraftKeeping {
  webSession: boolean;
  /** The id of the home the desktop shell handed over. */
  homeId: string | undefined;
}

function slotFor({ webSession, homeId }: DraftKeeping, conversationId: string | undefined): DraftSlot | undefined {
  if (webSession) return tabDraftSlot();
  return homeId === undefined ? undefined : deviceDraftSlot(homeId, conversationId);
}

/** The message this screen was writing when it was last here, read once as the conversation opens. */
export function useRememberedDraft(
  keeping: DraftKeeping,
  conversationId: string | undefined,
): { text: string; chips: readonly AttachmentChip[] } {
  const [remembered] = useState(() => {
    const slot = slotFor(keeping, conversationId);
    const saved = slot === undefined ? undefined : readSavedDraft(conversationId, slot.storage, slot.key);
    return { text: saved?.text ?? "", chips: rememberedChips(saved) };
  });
  return remembered;
}

/** Keep the message as it is written, and ask the node which of the remembered files it still holds. */
export function useSavedDraft(input: {
  keeping: DraftKeeping;
  client: GatewayClient;
  conversationId: string | undefined;
  text: string;
  chips: readonly AttachmentChip[];
  remembered: readonly AttachmentChip[];
  dispatchChips: Dispatch<AttachmentAction>;
}): void {
  const { client, conversationId, text, chips, remembered, dispatchChips } = input;
  const { webSession, homeId } = input.keeping;
  /*
   * The desktop draft this screen has had in its composer. An empty composer removes only that one, so arriving on a
   * screen never removes what was left there and not yet shown.
   */
  const held = useRef<{ key: string; unstarted: boolean } | undefined>(undefined);

  useEffect(() => {
    const slot = slotFor({ webSession, homeId }, conversationId);
    if (slot === undefined) return;
    if (webSession) {
      saveDraft({ conversationId, text, chips }, slot.storage, slot.key);
      return;
    }
    const empty = text === "" && !chips.some((chip) => chip.state !== "failed");
    const before = held.current;
    /*
     * The conversation changed under the composer. What was written before there was one now belongs to it, and a
     * composer that is empty by now had its words sent or cleared: neither is left behind to come back.
     */
    if (before !== undefined && before.key !== slot.key) {
      if (before.unstarted || empty) forgetDraft({ ...slot, key: before.key });
      held.current = undefined;
    }
    if (empty && held.current === undefined) return;
    saveDraft({ conversationId, text, chips }, slot.storage, slot.key);
    held.current = { key: slot.key, unstarted: conversationId === undefined };
  }, [chips, conversationId, homeId, text, webSession]);

  useEffect(() => {
    for (const { id, attachmentId } of remembered) {
      if (attachmentId === undefined) continue;
      client.holdsAttachment(attachmentId).then(
        (held) => dispatchChips(held ? { type: "stored", id, attachmentId } : { type: "again", id }),
        // Not known is not the same as kept: picking the file again always works.
        () => dispatchChips({ type: "again", id }),
      );
    }
  }, [client, dispatchChips, remembered]);
}
