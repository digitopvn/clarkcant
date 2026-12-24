import { type RefObject, useEffect, useRef } from "react";

import { onDraftRequest } from "../dashboard/draft-request.ts";

import { GatewayError, type GatewayClient, type Timeline } from "../api.ts";
import type { MessageKey } from "../i18n/messages.ts";
import { type ArtifactCreateRequest, type ArtifactOpenRequest, ArtifactOpenRefused } from "./artifact-library.tsx";

/**
 * How a conversation carries out what the library asks for, each through what the page already does: the saved tools
 * panel, the conversation it can switch to, a pin, and the composer. Nothing is sent for the person.
 */

export interface LibraryHostDeps {
  client: Pick<GatewayClient, "pin">;
  conversationId: string | undefined;
  /** Absent when this host cannot switch conversations. */
  onOpenConversation: ((conversationId: string) => void) | undefined;
  /** Whether leaving the conversation on screen loses nothing now (no draft, no reply being written, no voice). */
  maySwitch: boolean;
  openSavedTool: (toolId: string) => void;
  applyTimeline: (timeline: Timeline) => void;
  setDraft: (update: (current: string) => string) => void;
  composerInput: RefObject<HTMLTextAreaElement | null>;
  /** Puts the composer on screen: a sentence placed behind the voice screen would not be seen. */
  showComposer: () => void;
  t: (key: MessageKey) => string;
}

export interface LibraryHost {
  onOpen: (request: ArtifactOpenRequest) => Promise<void>;
  onCreate: (request: ArtifactCreateRequest) => void;
  canShowConversation: (conversationId: string) => boolean;
}

/** How long a widget is waited for after its conversation was asked to show it. */
const REVEAL_WAIT_MS = 5000;

const drawnWidget = (instanceId: string): Element | null =>
  document.querySelector(`[data-widget-instance="${CSS.escape(instanceId)}"]`);

/** Brings a widget into view once it is drawn. Gives up quietly: the conversation is on screen either way. */
function revealWidget(instanceId: string): void {
  const until = Date.now() + REVEAL_WAIT_MS;
  const look = (): void => {
    const found = drawnWidget(instanceId);
    if (found !== null) found.scrollIntoView({ block: "center" });
    else if (Date.now() < until) window.requestAnimationFrame(look);
  };
  window.requestAnimationFrame(look);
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
   * A widget already drawn here is scrolled to. Otherwise it is pinned in its conversation, which is what keeps a
   * widget in view however far back it was made, and the person goes there.
   */
  const openWidget = async (conversationId: string, instanceId: string): Promise<void> => {
    const host = latest.current;
    const here = conversationId === host.conversationId;
    if (here && drawnWidget(instanceId) !== null) {
      revealWidget(instanceId);
      return;
    }
    const pinned = await host.client.pin(conversationId, instanceId, "expanded").catch((cause: unknown) => {
      if (cause instanceof GatewayError && cause.code === "ALREADY_PINNED") return undefined;
      if (cause instanceof GatewayError && cause.code === "PIN_LIMIT_REACHED") throw new ArtifactOpenRefused(host.t("artifacts.pinFailed"));
      throw cause;
    });
    if (!here) latest.current.onOpenConversation?.(conversationId);
    else if (pinned !== undefined) latest.current.applyTimeline(pinned.timeline);
    revealWidget(instanceId);
  };

  useEffect(() => onDraftRequest(prompt), []);

  return {
    canShowConversation,
    onCreate: (request) => prompt(request.prompt),
    onOpen: async (request) => {
      switch (request.type) {
        case "saved-tool":
          latest.current.openSavedTool(request.toolId);
          return;
        case "widget":
          await openWidget(request.conversationId, request.instanceId);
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
