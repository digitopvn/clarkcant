import { type Dispatch, useEffect, useState } from "react";

import type { GatewayClient } from "./api.ts";
import type { AttachmentAction, AttachmentChip } from "./attachments.ts";
import { type SavedDraft, readSavedDraft, rememberedChips, saveDraft } from "./saved-draft.ts";

/** The message this tab was writing when it was last here, read once as the conversation opens. */
export function useRememberedDraft(
  enabled: boolean,
  conversationId: string | undefined,
): { text: string; chips: readonly AttachmentChip[] } {
  const [remembered] = useState(() => {
    const saved: SavedDraft | undefined = enabled ? readSavedDraft(conversationId) : undefined;
    return { text: saved?.text ?? "", chips: rememberedChips(saved) };
  });
  return remembered;
}

/** Keep the message as it is written, and ask the node which of the remembered files it still holds. */
export function useSavedDraft(input: {
  enabled: boolean;
  client: GatewayClient;
  conversationId: string | undefined;
  text: string;
  chips: readonly AttachmentChip[];
  remembered: readonly AttachmentChip[];
  dispatchChips: Dispatch<AttachmentAction>;
}): void {
  const { enabled, client, conversationId, text, chips, remembered, dispatchChips } = input;

  useEffect(() => {
    if (enabled) saveDraft({ conversationId, text, chips });
  }, [chips, conversationId, enabled, text]);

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
