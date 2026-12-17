import { useCallback, useEffect, useRef, useState } from "react";

import type { GatewayClient } from "./api.ts";
import type { VoiceAttachments } from "./attachments.ts";
import type { MessageKey } from "./i18n/messages.ts";
import type { WebsiteReviews, WebsiteReviewSelection } from "./website-reviews.ts";

/** How often the conversation is re-read while a spoken turn runs, at most. */
const VOICE_REFRESH_INTERVAL_MS = 400;

export interface VoiceSessionState {
  /**
   * Whether the voice surface is up.
   *
   * Opened from the composer's microphone button. Speaking is a mode of the conversation, so it
   * belongs here rather than behind a disabled control.
   */
  voiceOpen: boolean;
  setVoiceOpen: (open: boolean) => void;
  selectedFiles: VoiceAttachments | undefined;
  websiteReview: WebsiteReviewSelection | undefined;
  openVoiceWithFiles: (files: VoiceAttachments) => void;
  /**
   * Whether this window is showing the compact surface only.
   *
   * A test hook, and named as one: `?cc-compact=1` puts a browser into the presentation the
   * desktop window takes when it shrinks, so the browser suite can prove that surface without
   * pretending to have a shell. Nothing changes it, because the real path into it is the window
   * resizing rather than anything in the document.
   */
  compactSurface: boolean;
  /**
   * Opens the voice surface, with a conversation for it to answer in.
   *
   * The node answers a spoken sentence inside the conversation the agent works in, so a session
   * opened before any conversation exists has nowhere to put what was said. So the conversation is
   * made first, which is also what the first attachment does.
   *
   * Resolves to the reason it could not open (already shown through `onOpenFailed`), or `undefined`
   * once the surface is open, so an app intent can report which of the two happened.
   */
  openVoice: () => Promise<string | undefined>;
  /**
   * The same conversation read as `refreshTimeline`, throttled to run while a spoken turn is still
   * live.
   *
   * A sentence someone has just spoken should appear as a message, and the answer should grow as
   * it is written, instead of both arriving when the turn ends. Throttled, because the transcript
   * updates per delta and reading the whole conversation per delta would be a request storm that
   * adds no information.
   */
  scheduleVoiceRefresh: () => void;
}

export interface VoiceSessionDeps {
  client: GatewayClient;
  conversationId: string | undefined;
  websiteReviews?: WebsiteReviews;
  onConversationCreated: (conversationId: string) => void;
  onOpenFailed: (message: string) => void;
  refreshTimeline: () => void;
  /**
   * The translator for the current UI language, passed rather than read via `useT()`: this hook is
   * called directly from `Conversation`'s own body, before `Conversation`'s `<LocaleProvider>` — a
   * child of its return, not an ancestor of it — is mounted.
   */
  t: (key: MessageKey) => string;
}

export function useVoiceSession({
  client,
  conversationId,
  websiteReviews,
  onConversationCreated,
  onOpenFailed,
  refreshTimeline,
  t,
}: VoiceSessionDeps): VoiceSessionState {
  // The selection belongs to this opening only. Closing or leaving its conversation discards it.
  const [voice, setVoice] = useState<{
    client: GatewayClient; conversationId: string; files?: VoiceAttachments; websiteReview?: WebsiteReviewSelection;
  }>();
  // Home clears the visible conversation while ordinary voice finishes its read-back.
  // A file grant ends immediately on leaving the conversation that owns the files.
  const voiceOpen = voice?.client === client &&
    (voice.conversationId === conversationId || (voice.files === undefined && conversationId === undefined));
  const setVoiceOpen = useCallback((open: boolean) => {
    if (!open) setVoice(undefined);
    else if (conversationId !== undefined) {
      // Read at the opening gesture, before React mounts the overlay or microphone permission can delay capture.
      const websiteReview = websiteReviews?.capture();
      setVoice((current) => current ?? { client, conversationId, ...(websiteReview && { websiteReview }) });
    }
  }, [client, conversationId, websiteReviews]);
  const openVoiceWithFiles = (files: VoiceAttachments): void => {
    // A ready chip was already stored in this conversation, including one made for the first upload.
    if (conversationId !== undefined && !voiceOpen) setVoice({ client, conversationId, files });
  };
  useEffect(() => {
    if (voice !== undefined && !voiceOpen) setVoice(undefined);
  }, [voice, voiceOpen]);
  const [compactSurface] = useState(
    () => new URLSearchParams(window.location.search).get("cc-compact") === "1",
  );
  const voiceRefreshTimer = useRef<number | undefined>(undefined);

  const scheduleVoiceRefresh = useCallback((): void => {
    if (voiceRefreshTimer.current !== undefined) return;
    voiceRefreshTimer.current = window.setTimeout(() => {
      voiceRefreshTimer.current = undefined;
      refreshTimeline();
    }, VOICE_REFRESH_INTERVAL_MS);
  }, [refreshTimeline]);

  useEffect(
    () => () => {
      if (voiceRefreshTimer.current !== undefined) window.clearTimeout(voiceRefreshTimer.current);
    },
    [],
  );

  const openVoice = useCallback(async (): Promise<string | undefined> => {
    if (conversationId !== undefined) {
      setVoiceOpen(true);
      return undefined;
    }
    try {
      const target = (await client.createConversation("Conversation")).conversationId;
      onConversationCreated(target);
      setVoice({ client, conversationId: target });
      return undefined;
    } catch (cause) {
      // Said where the person is looking, and the microphone stays off: a session that cannot
      // answer is worse than an honest refusal.
      const reason =
        cause instanceof Error ? t("voice.openFailed").replace("{message}", cause.message) : t("voice.openFailedGeneric");
      onOpenFailed(reason);
      return reason;
    }
  }, [client, conversationId, onConversationCreated, onOpenFailed, setVoiceOpen, t]);

  /*
   * The compact surface opens voice by itself.
   *
   * A desktop window shrinking to the voice bar is the same act as pressing the voice button, so
   * it goes through the same path and gets a conversation to answer in.
   */
  useEffect(() => {
    if (compactSurface) void openVoice();
  }, [compactSurface, openVoice]);

  return {
    voiceOpen, setVoiceOpen, selectedFiles: voice?.files, websiteReview: voice?.websiteReview,
    openVoiceWithFiles, compactSurface, openVoice, scheduleVoiceRefresh,
  };
}
