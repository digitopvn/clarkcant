import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { randomUuid, VOICE_PROJECT_SELECTION_VERSION, type ComposerReference } from "@clarkcant/contracts";

import type { GatewayClient } from "./api.ts";
import type { VoiceAttachments } from "./attachments.ts";
import { desktopBridge } from "./desktop-compact.ts";
import type { MessageKey } from "./i18n/messages.ts";
import type { LiveVoiceReply } from "./live-reply.ts";
import type { VoiceProject } from "./voice-session.ts";
import type { WebsiteEditSelection, WebsiteReviews, WebsiteReviewSelection } from "./website-reviews.ts";

/** How often the conversation is re-read while a spoken turn runs, at most. */
const VOICE_REFRESH_INTERVAL_MS = 400;
type ProjectReference = Extract<ComposerReference, { kind: "project" }>;

export interface VoiceSessionState {
  /**
   * Whether the voice surface is up.
   *
   * Opened from the composer's microphone button. Speaking is a mode of the conversation, so it
   * belongs here rather than behind a disabled control.
   */
  voiceOpen: boolean;
  /** The first voice gesture is waiting for a conversation. Capture has not started yet. */
  voiceOpening: boolean;
  voiceReply: LiveVoiceReply | undefined;
  setVoiceReply: (reply: LiveVoiceReply | undefined) => void;
  setVoiceOpen: (open: boolean) => void;
  selectedFiles: VoiceAttachments | undefined;
  selectedProject: VoiceProject | undefined;
  openVoiceWithProject: () => void;
  websiteReview: WebsiteReviewSelection | undefined;
  websiteEdit: WebsiteEditSelection | undefined;
  openVoiceWithFiles: (files: VoiceAttachments) => void;
  /**
   * The same from an Orb that is already open: the running session ends and one that carries these files takes its
   * place. The person asked for it, by a press or by saying "attach these"; nothing else does, and a closed Orb stays so.
   */
  talkAboutFiles: (files: VoiceAttachments) => void;
  /** Changes when one session takes the place of another, so the surface that owns the microphone starts over. */
  voiceSessionKey: number;
  /**
   * The browser-only voice bar preview. Desktop presentation never starts capture.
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
  project: ProjectReference | undefined;
  websiteReviews?: WebsiteReviews;
  onConversationCreated: (conversationId: string) => void;
  watchNewStart: () => () => boolean;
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
  project,
  websiteReviews,
  onConversationCreated,
  watchNewStart,
  onOpenFailed,
  refreshTimeline,
  t,
}: VoiceSessionDeps): VoiceSessionState {
  // The selection belongs to this opening only. Closing or leaving its conversation discards it.
  const [voice, setVoice] = useState<{
    client: GatewayClient;
    conversationId: string;
    files?: VoiceAttachments;
    project?: VoiceProject & { reference: ProjectReference };
    websiteReview?: WebsiteReviewSelection;
    websiteEdit?: WebsiteEditSelection;
    /** Counts the sessions that took another's place while the voice screen stayed open. */
    turn?: number;
  }>();
  // Home clears the visible conversation while ordinary voice finishes its read-back.
  // A selection ends immediately on leaving its conversation or losing the original chip.
  const voiceOpen = voice?.client === client &&
    (voice.conversationId === conversationId || (!voice.files && !voice.project && conversationId === undefined)) &&
    (!voice.project || voice.project.reference === project);
  const [voiceReply, setVoiceReply] = useState<LiveVoiceReply>();
  useLayoutEffect(() => {
    // A reopened microphone gets a new socket, even in the same conversation.
    setVoiceReply(undefined);
  }, [voice]);
  const activeProject = useRef<string | undefined>(undefined);
  const setVoiceOpen = useCallback((open: boolean) => {
    if (!open) setVoice(undefined);
    else if (conversationId !== undefined) {
      // Read at the opening gesture, before React mounts the overlay or microphone permission can delay capture.
      const websiteReview = websiteReviews?.capture();
      const websiteEdit = websiteReviews?.captureEdit();
      setVoice((current) => current ?? {
        client, conversationId, ...(websiteReview && { websiteReview }), ...(websiteEdit && { websiteEdit }),
      });
    }
  }, [client, conversationId, websiteReviews]);
  const openVoiceWithFiles = (files: VoiceAttachments): void => {
    // A ready chip was already stored in this conversation, including one made for the first upload.
    if (conversationId !== undefined && !voiceOpen) setVoice({ client, conversationId, files });
  };
  const talkAboutFiles = (files: VoiceAttachments): void => {
    if (conversationId !== undefined) setVoice((current) => current && { client, conversationId, files, turn: (current.turn ?? 0) + 1 });
  };
  useLayoutEffect(() => {
    // Retire the revision in the same commit that hides the overlay, before the next socket event.
    activeProject.current = voiceOpen ? voice?.project?.selection.revision : undefined;
    if (voice !== undefined && !voiceOpen) setVoice(undefined);
    return () => { activeProject.current = undefined; };
  }, [voice, voiceOpen]);
  const [compactSurface] = useState(
    () => desktopBridge() === undefined && new URLSearchParams(window.location.search).get("cc-compact") === "1",
  );
  const voiceRefreshTimer = useRef<number | undefined>(undefined);

  const scheduleVoiceRefresh = useCallback((): void => {
    // The node says when the conversation is written to; this is for while it cannot.
    if (client.events.status() === "open" || voiceRefreshTimer.current !== undefined) return;
    voiceRefreshTimer.current = window.setTimeout(() => {
      voiceRefreshTimer.current = undefined;
      refreshTimeline();
    }, VOICE_REFRESH_INTERVAL_MS);
  }, [client, refreshTimeline]);

  useEffect(
    () => () => {
      if (voiceRefreshTimer.current !== undefined) window.clearTimeout(voiceRefreshTimer.current);
    },
    [],
  );

  const [creating, setCreating] = useState<Promise<string | undefined>>();
  // A host switch remounts the conversation. The old request must never write through to the new one.
  const emptyStart = useRef<{ client: GatewayClient } | undefined>(undefined);
  useLayoutEffect(() => {
    // Identity changes even if a deleted token is typed back before createConversation returns.
    emptyStart.current = conversationId === undefined ? { client } : undefined;
    return () => { emptyStart.current = undefined; };
  }, [client, conversationId, project]);

  const openVoice = useCallback(async (reference?: ProjectReference): Promise<string | undefined> => {
    if (creating !== undefined) return creating;
    const revision = reference && randomUuid();
    const openAt = (target: string): void => {
      if (reference && revision) {
        const { projectId, label } = reference;
        setVoice({
          client, conversationId: target,
          project: {
            reference,
            selection: { version: VOICE_PROJECT_SELECTION_VERSION, conversationId: target, projectId, label, revision },
            current: () => activeProject.current === revision,
          },
        });
      } else if (conversationId !== undefined) setVoiceOpen(true);
      else setVoice({ client, conversationId: target });
    };
    if (conversationId !== undefined) {
      openAt(conversationId);
      return undefined;
    }
    const sameStart = watchNewStart();
    const start = emptyStart.current;
    const stillHere = () => emptyStart.current?.client === client && sameStart() && (!reference || emptyStart.current === start);
    const pending = client.createConversation("Conversation")
      .then(({ conversationId: target }) => {
        if (!stillHere()) return t("voice.openFailedGeneric");
        onConversationCreated(target);
        openAt(target);
        return undefined;
      })
      .catch((cause: unknown) => {
        const reason =
          cause instanceof Error ? t("voice.openFailed").replace("{message}", cause.message) : t("voice.openFailedGeneric");
        if (stillHere()) onOpenFailed(reason);
        return reason;
      })
      .finally(() => setCreating(undefined));
    setCreating(pending);
    return pending;
  }, [client, conversationId, creating, watchNewStart, onConversationCreated, onOpenFailed, setVoiceOpen, t]);

  // A rerender after End must not open another session, even in the browser preview.
  const previewStarted = useRef(false);
  useEffect(() => {
    if (!compactSurface || previewStarted.current) return;
    previewStarted.current = true;
    void openVoice();
  }, [compactSurface, openVoice]);

  return {
    voiceOpen, voiceOpening: creating !== undefined, setVoiceOpen, selectedFiles: voice?.files,
    voiceReply: voiceOpen && voice?.conversationId === conversationId ? voiceReply : undefined,
    setVoiceReply,
    selectedProject: voice?.project,
    openVoiceWithProject: () => {
      if (project && !voiceOpen && !creating) void openVoice(project);
    },
    websiteReview: voice?.websiteReview, websiteEdit: voice?.websiteEdit,
    openVoiceWithFiles, talkAboutFiles, voiceSessionKey: voice?.turn ?? 0, compactSurface, openVoice, scheduleVoiceRefresh,
  };
}
