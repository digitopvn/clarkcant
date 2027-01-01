import { type RefObject, useEffect, useRef, useState } from "react";

import { onDraftRequest } from "../dashboard/draft-request.ts";

import type { MessageKey } from "../i18n/messages.ts";
import { openStageChat } from "../stage/stage-presence.ts";
import { type ArtifactCreateRequest, type ArtifactOpenRequest, ArtifactOpenRefused } from "./artifact-library.tsx";
import { type ArmedCreation, carriesCreation, type Creation, creationSteps, type CreationTurn } from "./creation-progress.ts";
import { drawnWidget, findWidgetMessage, type RevealHistory, revealLater, revealMessage, scrollToWidget, takePendingReveal } from "./reveal-widget.ts";

/**
 * How a conversation carries out what the library asks for, each through what the page already does: the saved tools
 * panel, the conversation it can switch to, its history, and the composer. Nothing is sent or pinned for the person.
 */

export interface LibraryHostDeps {
  conversationId: string | undefined;
  /** Absent when this host cannot switch conversations. */
  onOpenConversation: ((conversationId: string) => void) | undefined;
  /** Whether leaving the conversation on screen loses nothing now (no draft, no reply being written, no voice). */
  maySwitch: boolean;
  openSavedTool: (toolId: string) => void;
  /** The conversation's history, once it is loaded. */
  history: RevealHistory | undefined;
  setDraft: (update: (current: string) => string) => void;
  composerInput: RefObject<HTMLTextAreaElement | null>;
  /** Puts the composer on screen: a sentence placed behind the voice screen would not be seen. */
  showComposer: () => void;
  t: (key: MessageKey) => string;
  /** The turn under way, and the same stop the Stop control uses. Absent where this host sends no turns. */
  turn?: CreationTurn & { stop: () => unknown };
}

export interface LibraryHost {
  /** What a create tile started and is still being made, for the library to show. */
  creating: Creation | undefined;
  onCancelCreating: () => void;
  onOpen: (request: ArtifactOpenRequest) => Promise<void>;
  onCreate: (request: ArtifactCreateRequest) => void;
  canShowConversation: (conversationId: string) => boolean;
}

/** The composer keeps what was already typed; the library's sentence goes after it. */
export function draftWithPrompt(current: string, prompt: string): string {
  return current.trim() === "" ? prompt : `${current.replace(/\s+$/, "")}\n${prompt}`;
}

export function useLibraryHost(deps: LibraryHostDeps): LibraryHost {
  const latest = useRef(deps);
  latest.current = deps;

  const canShowConversation = (conversationId: string): boolean =>
    conversationId === latest.current.conversationId || (latest.current.onOpenConversation !== undefined && latest.current.maySwitch);

  const prompt = (sentence: string): void => {
    latest.current.showComposer();
    latest.current.setDraft((current) => draftWithPrompt(current, sentence));
    // After the library has closed and given the focus back to where it was opened from.
    window.setTimeout(() => {
      const input = latest.current.composerInput.current;
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    }, 0);
  };

  /**
   * Shows a widget of the conversation on screen where it is: already drawn, it is scrolled to; further back, the
   * history is read back to its message, and on the stage the chat, which holds the history, is opened.
   */
  const show = async (instanceId: string): Promise<void> => {
    if (drawnWidget(instanceId) === null) {
      const history = latest.current.history;
      const messageId = history === undefined ? undefined : await findWidgetMessage(history, instanceId);
      if (messageId === undefined) throw new ArtifactOpenRefused(latest.current.t("artifacts.widgetNotFound"));
      openStageChat();
      revealMessage(messageId);
    }
    scrollToWidget(instanceId);
  };

  /* A create tile arms; the send that still carries its sentence is followed until its reply ends. */
  const armed = useRef<ArmedCreation | undefined>(undefined);
  const [making, setMaking] = useState<{ kindId: string; request: string } | undefined>(undefined);
  const busy = deps.turn?.busy === true;
  const sentText = deps.turn?.sentText;
  useEffect(() => {
    if (!busy) {
      setMaking(undefined);
      return;
    }
    if (armed.current === undefined || sentText === undefined) return;
    if (carriesCreation(armed.current, sentText)) setMaking({ kindId: armed.current.kindId, request: sentText });
    armed.current = undefined;
  }, [busy, sentText]);
  const creating: Creation | undefined =
    making === undefined || !busy ? undefined : { ...making, ...creationSteps(deps.turn?.segments ?? []) };

  const loaded = deps.history !== undefined;
  const conversationId = deps.conversationId;
  const showPending = useRef(show);
  showPending.current = show;
  useEffect(() => {
    if (!loaded || conversationId === undefined) return;
    const instanceId = takePendingReveal(conversationId);
    // The library that asked is gone with the page it was on; the conversation is on screen if the widget is not found.
    if (instanceId !== undefined) void showPending.current(instanceId).catch(() => undefined);
  }, [conversationId, loaded]);
  useEffect(() => onDraftRequest(prompt), []);

  return {
    creating,
    onCancelCreating: () => void latest.current.turn?.stop(),
    canShowConversation,
    onCreate: (request) => {
      armed.current = { kindId: request.kindId, prompt: request.prompt };
      prompt(request.prompt);
    },
    onOpen: async (request) => {
      switch (request.type) {
        case "saved-tool":
          latest.current.openSavedTool(request.toolId);
          return;
        case "widget":
          if (request.conversationId === latest.current.conversationId) {
            await show(request.instanceId);
            return;
          }
          revealLater(request.conversationId, request.instanceId);
          latest.current.onOpenConversation?.(request.conversationId);
          return;
        case "conversation":
          if (request.conversationId !== latest.current.conversationId) latest.current.onOpenConversation?.(request.conversationId);
          return;
        case "prompt":
          prompt(request.prompt);
      }
    },
  };
}
