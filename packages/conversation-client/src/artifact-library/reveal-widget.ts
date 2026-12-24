/**
 * Bringing a widget into view where it is in a conversation, without pinning it there: read back to the message that
 * holds it, have the transcript mount that row, and scroll to it.
 */
import { useSyncExternalStore } from "react";

import type { Timeline } from "../api.ts";
import { instanceIdsOf } from "../presentation-retention.ts";

/** A conversation's history, as much of it as is loaded, and how to read further back. */
export interface RevealHistory {
  messages: () => Timeline["messages"];
  hasOlder: () => boolean;
  olderFailed: () => boolean;
  loadOlder: () => Promise<void>;
}

/** The longest older pages are read for before giving up. */
const FIND_WAIT_MS = 30_000;
/** How long the widget is waited for once its row was asked for. */
const DRAW_WAIT_MS = 5000;

const nextFrame = (): Promise<void> => new Promise((resolve) => window.requestAnimationFrame(() => resolve()));

/**
 * The message holding the widget, reading older pages until one is loaded. `undefined` when the history ends, or a page
 * cannot be read, without one.
 */
export async function findWidgetMessage(
  history: RevealHistory,
  instanceId: string,
  rendered: () => Promise<void> = nextFrame,
  now: () => number = Date.now,
): Promise<string | undefined> {
  const holding = (): string | undefined => history.messages().findLast((message) => instanceIdsOf(message).includes(instanceId))?.messageId;
  const until = now() + FIND_WAIT_MS;
  let found = holding();
  while (found === undefined && history.hasOlder() && now() < until) {
    await history.loadOlder();
    // What was merged is read once the page has drawn it.
    await rendered();
    found = holding();
    if (history.olderFailed()) break;
  }
  return found;
}

/** A widget to bring into view once its conversation is on screen: opening another conversation draws the page afresh. */
let pending: { conversationId: string; instanceId: string } | undefined;

export function revealLater(conversationId: string, instanceId: string): void {
  pending = { conversationId, instanceId };
}

/** The widget waiting to be shown in this conversation, handed out once. */
export function takePendingReveal(conversationId: string): string | undefined {
  if (pending?.conversationId !== conversationId) return undefined;
  const { instanceId } = pending;
  pending = undefined;
  return instanceId;
}

/** The message whose row the transcript keeps mounted so that it can be scrolled to. */
let revealed: string | undefined;
const listeners = new Set<() => void>();

export function revealMessage(messageId: string): void {
  revealed = messageId;
  for (const listener of listeners) listener();
}

export function useRevealedMessage(): string | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => revealed,
    () => revealed,
  );
}

/**
 * Where the widget stands on screen now: in a message, in a live view, or as the place it left for the canvas. A match
 * that takes no room (hidden) does not count.
 */
export function drawnWidget(instanceId: string): Element | null {
  const id = CSS.escape(instanceId);
  const places = document.querySelectorAll(`[data-widget-instance="${id}"], [data-live-instance="${id}"], [data-on-canvas="${id}"]`);
  return [...places].find((place) => place.getClientRects().length > 0) ?? null;
}

function inView(element: Element): boolean {
  const box = element.getBoundingClientRect();
  const around = element.closest(".cc-scroll")?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
  return box.bottom > around.top && box.top < around.bottom;
}

/**
 * Scrolls to a widget once it is drawn. It looks for a few frames after it is in view, since the page may still move it
 * (a drawer scrolling to its end, rows being measured). Gives up quietly: the conversation is on screen either way.
 */
export function scrollToWidget(instanceId: string): void {
  const until = Date.now() + DRAW_WAIT_MS;
  let settled = 0;
  const look = (): void => {
    const found = drawnWidget(instanceId);
    if (found !== null) {
      if (inView(found)) settled += 1;
      else {
        settled = 0;
        found.scrollIntoView({ block: "center" });
      }
    }
    if (settled < 5 && Date.now() < until) window.requestAnimationFrame(look);
  };
  // After whatever opening the place did on its first frame.
  window.requestAnimationFrame(() => window.requestAnimationFrame(look));
}
