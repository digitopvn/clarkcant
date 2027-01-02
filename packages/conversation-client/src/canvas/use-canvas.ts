import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import { type CanvasPlace, type SceneSize, TIMELINE_PAGE_MAX_INSTANCES, type WorkspaceClientId } from "@clarkcant/contracts";

import type { GatewayClient, Timeline } from "../api.ts";
import type { MessageKey } from "../i18n/messages.ts";
import { workspaceClientId } from "../workspace/index.ts";
import { createCanvasController, type CanvasController } from "./canvas-controller.ts";
import type { CanvasPut } from "./canvas-entry.tsx";
import type { CanvasIntent } from "./canvas-intent.ts";
import { canvasShortcut } from "./canvas-keys.ts";
import { resultIn, type CanvasResult } from "./canvas-results.ts";
import { isBeside, storageOr } from "./canvas-state.ts";
import type { ViewRef } from "./typed-undo.ts";
import { viewChanges } from "./view-changes.ts";
import { watchWorkingView } from "./views-on-screen.ts";
import { readScreenShape } from "../workspace/projection/screen-shape.ts";
import { useNodeEvents } from "../use-node-events.ts";

/** How often another screen's edits are looked for while the canvas is on screen. The node does not push yet. */
/** How often each is read while there is no event stream. */
const LOOK_MS = { scene: 4_000, contents: 20_000 } as const;
const DESCRIBE_REST_MS = 2_000;
/** The room an item's name takes above the widget. */
const HEAD = 40;
const ITEM_SIZE = { least: { width: 300, height: 180 }, most: { width: 720, height: 640 } } as const;

/**
 * From here the window has room for a readable column of chat and a canvas that is still worth arranging on. A tablet on
 * its side is let in a little under that: it has no other window to make wider.
 */
const ROOMY = "(min-width: 1080px), (min-width: 960px) and (pointer: coarse)";

/** The conversation the canvas lies over, as it is now. */
export interface CanvasChat {
  conversationId: string | undefined;
  messages: Timeline["messages"];
}

export interface Canvas {
  controller: CanvasController;
  clientId: WorkspaceClientId;
  /** Whether the person has it on. Nothing of it is drawn or answered while it is off. */
  offered: boolean;
  /** Read that choice again, after it was changed. */
  refreshOffered: () => Promise<void>;
  open: boolean;
  /** Where it is drawn while it is open: beside the chat, or in its place. */
  place: CanvasPlace;
  /** How many items were on it when this device last looked. */
  known: number;
  /** This conversation's widgets that are running on it. */
  running: readonly string[];
  /** The widget it shows on its own, when it is one of this conversation's. */
  presented: string | undefined;
  /** The mini-app shown on its own or chosen there, whichever conversation it came from. */
  miniApp: string | undefined;
  /** The composed view the person last pressed or typed in, while it is still on screen: what a typed request is about. */
  workingView: () => string | undefined;
  /** Set on every render of the conversation, and read when something is asked for. */
  chat: RefObject<CanvasChat>;
  /** The canvas's part in `useAppIntentSurfaces`. */
  intents: { run: (intent: CanvasIntent) => Promise<string | void>; close: () => void };
  /** For the cards of the conversation (`CanvasPutProvider`). `undefined` while the canvas is off. */
  puts: CanvasPut | undefined;
}

/** The size a widget has in the conversation, within what makes a comfortable item. */
function sizeInChat(instanceId: string): SceneSize | undefined {
  // In the conversation, or where the stage holds the card once it has taken it out of there.
  const box = document.querySelector(`:is(.cc-timeline, .cc-onstage-result) [data-widget-instance="${CSS.escape(instanceId)}"]`)?.getBoundingClientRect();
  if (box === undefined || box.width === 0) return undefined;
  const { least, most } = ITEM_SIZE;
  return {
    width: Math.round(Math.min(most.width, Math.max(least.width, box.width))),
    height: Math.round(Math.min(most.height, Math.max(least.height, box.height + HEAD))),
  };
}

function sized(result: CanvasResult): CanvasResult {
  const size = result.thing.kind === "widget" ? sizeInChat(result.thing.instanceId) : undefined;
  return size === undefined ? result : { ...result, size };
}

/** The canvas of the node this client talks to, for the conversation on screen. It starts closed. */
export function useCanvas(client: GatewayClient, conversationId: string | undefined, t: (key: MessageKey) => string): Canvas {
  const chat = useRef<CanvasChat>({ conversationId, messages: [] });
  const words = useRef(t);
  words.current = t;
  // The app makes another client once it knows its token. The canvas is one for the page and asks through the latest.
  const latest = useRef(client);
  latest.current = client;
  const [{ controller, clientId }] = useState(() => {
    const tab = storageOr(() => window.sessionStorage);
    const id = workspaceClientId(tab);
    return {
      clientId: id,
      controller: createCanvasController({
        api: new Proxy(client.workspace, { get: (_, name) => Reflect.get(latest.current.workspace, name) as unknown }),
        clientId: id,
        tab,
        device: storageOr(() => window.localStorage),
        sideBySide: readScreenShape() === "tablet",
        text: () => words.current,
        latestResult: () => {
          const { conversationId: here, messages } = chat.current;
          const result = here === undefined ? undefined : messages.toReversed().map((message) => resultIn(message, here)).find((found) => found !== undefined);
          return result === undefined ? undefined : sized(result);
        },
        held: () => document.activeElement?.closest("[data-canvas-content]")?.closest<HTMLElement>("[data-canvas-item]")?.dataset.canvasItem,
        views: {
          changes: viewChanges,
          node: {
            conversationId: () => chat.current.conversationId,
            read: async (also: readonly ViewRef[]) => {
              const { conversationId: here } = chat.current;
              if (here === undefined) return;
              const named = [...new Set([...also.filter((view) => view.conversationId === here).map((view) => view.instanceId), ...viewChanges.instancesOf(here)])];
              const page = await latest.current.timelinePage(here, { kind: "latest" }, undefined, named.slice(0, TIMELINE_PAGE_MAX_INSTANCES));
              viewChanges.observe(here, page.instances, page.metadata.updatedAt);
            },
            live: (conversation, instanceId) => latest.current.liveWidget(conversation, instanceId),
            invoke: (conversation, instanceId, invocation) => latest.current.invokeAction(conversation, instanceId, invocation),
          },
        },
      }),
    };
  });

  /* Let go of when the conversation leaves the page, and not when React only tries whether it could. */
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(leaving.current);
    // A reload is not a way out of the canvas.
    if (controller.wasOpen()) controller.open();
    return () => {
      leaving.current = setTimeout(() => controller.dispose(), 0);
    };
  }, [controller]);

  const { subscribe } = controller;
  const offered = useSyncExternalStore(subscribe, () => controller.getState().offered);
  const open = useSyncExternalStore(subscribe, () => controller.getState().open);
  const place = useSyncExternalStore(subscribe, () => (isBeside(controller.getState()) ? "beside" : "instead"));
  const known = useSyncExternalStore(subscribe, () => controller.getState().known);
  const running = useSyncExternalStore(subscribe, () => controller.widgetsOf(chat.current.conversationId));
  const presented = useSyncExternalStore(subscribe, () => controller.presents(chat.current.conversationId));

  const miniApp = useSyncExternalStore(subscribe, controller.miniApp);

  /* Watched from the start: the view is often pressed before the canvas has anything to say about it. */
  const working = useRef<ReturnType<typeof watchWorkingView>>(undefined);
  useEffect(() => {
    working.current = watchWorkingView(document);
    return () => working.current?.stop();
  }, []);
  const workingView = useCallback(() => working.current?.current(), []);

  // The scene is read when the node says it changed, and on a timer only while the node's stream is down. A read
  // that fails here is kept by the scene's own store, which tries again itself.
  useNodeEvents(client, {
    topics: ["workspace.changed"],
    enabled: open,
    fallbackMs: LOOK_MS.scene,
    load: () => controller.refresh(),
  });
  // What the items show comes from records anywhere on the node. It is the whole scene each time, and a reply that is
  // being written changes records several times a second, so one read is followed by a rest.
  useNodeEvents(client, {
    topics: ["workspace.changed", "conversation.updated", "work.changed", "readiness.changed"],
    enabled: open,
    fallbackMs: LOOK_MS.contents,
    load: async () => {
      const read = await controller.describe();
      await new Promise((resolve) => setTimeout(resolve, DESCRIBE_REST_MS));
      if (!read) throw new Error("what the canvas shows could not be read");
    },
  });

  useEffect(() => {
    if (!open) return;
    const look = (what: "refresh" | "describe") => (): void => {
      if (document.visibilityState === "visible") void controller[what]();
    };
    const both = (): void => {
      look("refresh")();
      look("describe")();
    };
    document.addEventListener("visibilitychange", both);
    window.addEventListener("focus", both);
    window.addEventListener("online", both);
    return () => {
      document.removeEventListener("visibilitychange", both);
      window.removeEventListener("focus", both);
      window.removeEventListener("online", both);
    };
  }, [controller, open]);

  /* A layout effect: the first drawing of a canvas that was left open is already in the right place. */
  useLayoutEffect(() => {
    const room = window.matchMedia(ROOMY);
    const measure = (): void => controller.setRoomy(room.matches);
    measure();
    room.addEventListener("change", measure);
    return () => room.removeEventListener("change", measure);
  }, [controller]);

  const refreshOffered = useCallback(async (): Promise<void> => {
    const { preferences } = await client.preferences();
    // A node that does not know the choice has no canvas to offer.
    controller.setOffered(preferences.find((entry) => entry.key === "experience.canvas")?.value === true);
  }, [client, controller]);
  useEffect(() => {
    if (controller.getState().open) controller.refresh();
    refreshOffered().then(controller.glance, () => {
      // Until the node answers, this screen goes by what it last said.
    });
  }, [controller, refreshOffered]);

  /* A tab that is closed or put away takes no unfinished words with it. */
  useEffect(() => {
    window.addEventListener("pagehide", controller.keepNotes);
    return () => window.removeEventListener("pagehide", controller.keepNotes);
  }, [controller]);

  useEffect(() => {
    if (!offered) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const asked = event.defaultPrevented ? undefined : canvasShortcut(event);
      if (asked === undefined || document.querySelector('[data-modal="true"]') !== null) return;
      event.preventDefault();
      const state = controller.getState();
      if (asked === "beside") {
        const shown = isBeside(state);
        controller.setPlace(shown ? "instead" : "beside");
        controller.open();
      } else if (state.open) controller.close();
      else controller.open();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [controller, offered]);

  const calls = useMemo(
    () => ({
      intents: { run: controller.run, close: controller.close },
      puts: { put: (result: CanvasResult): void => void controller.put(sized(result)), subscribe: controller.subscribe, holds: controller.holds },
    }),
    [controller],
  );
  return { controller, clientId, offered, refreshOffered, open, place, known, running, presented, miniApp, workingView, chat, intents: calls.intents, puts: offered ? calls.puts : undefined };
}
