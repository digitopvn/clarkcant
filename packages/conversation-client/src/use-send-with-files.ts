import { useCallback, useEffect, useEffectEvent, useRef } from "react";

import { parseSlashCommand } from "@clarkcant/contracts";

import { heldFiles, type AttachmentChip } from "./attachments.ts";
import type { SendOptions } from "./use-turn-send.ts";

export interface SendWithFilesDeps {
  chips: readonly AttachmentChip[];
  uploadHeld: () => Promise<unknown>;
  send: (text: string, options?: SendOptions) => Promise<void>;
  /** This page's own reply is being written: `send` then reads commands only, and no file is on its way. */
  busy: boolean;
  readDraft: () => string;
  /** A file has to be picked again first. Said, because pressing Enter would otherwise seem to do nothing. */
  onPickFirst: () => void;
}

/**
 * Send a message together with files that have not left this browser.
 *
 * They are uploaded first, and the message goes once every one of them is stored. A file that is refused, that could
 * not be reached or that the person cancels on the way stops the message as well: what they meant to send is no longer
 * what would go, and the text is still in the composer for them to decide. So does editing the text meanwhile, unless the message is a surface's own.
 */
export function useSendWithFiles({ chips, uploadHeld, send, busy, readDraft, onPickFirst }: SendWithFilesDeps) {
  const waiting = useRef<{ text: string; options: SendOptions; draft: string; ids: readonly string[] } | undefined>(undefined);

  const settle = useEffectEvent((): void => {
    const message = waiting.current;
    if (message === undefined) return;
    const files = chips.filter((chip) => message.ids.includes(chip.id));
    if (files.some((chip) => chip.state === "checking")) return;
    waiting.current = undefined;
    const stored = files.length === message.ids.length && files.every((chip) => chip.state === "ready");
    if (stored && (message.options.withFiles === true || readDraft() === message.draft)) void send(message.text, message.options);
  });
  useEffect(() => {
    settle();
  }, [chips]);

  return useCallback(
    async (text: string, options: SendOptions = {}): Promise<void> => {
      // Nothing to send at all: no words and no file that could be the message. One kept for every message is not one.
      const nothing = text.trim() === "" && !chips.some((chip) => chip.state !== "failed" && chip.pinned !== true);
      if (busy || (options.references !== undefined && options.withFiles !== true) || nothing) return send(text, options);
      // A command carries no files, so none is uploaded for one. `/background` is the exception: it starts work on them.
      const command = parseSlashCommand(text.trim())?.command;
      const waitingHere = chips.some((chip) => chip.state === "local" || chip.state === "again");
      if (waitingHere && command !== undefined && command !== "background") return send(text, { ...options, leaveFiles: true });
      if (chips.some((chip) => chip.state === "again")) return onPickFirst();
      const { ids } = heldFiles(chips);
      if (ids.length === 0) return send(text, options);
      waiting.current = { text, options, draft: readDraft(), ids };
      await uploadHeld();
    },
    [busy, chips, onPickFirst, readDraft, send, uploadHeld],
  );
}
