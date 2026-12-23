import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import type { SceneSize, WorkspaceClientId } from "@clarkcant/contracts";

import type { GatewayClient, Timeline } from "../api.ts";
import type { MessageKey } from "../i18n/messages.ts";
import { workspaceClientId } from "../workspace/index.ts";
import { createCanvasController, type CanvasController, type CanvasResult } from "./canvas-controller.ts";
import type { CanvasIntent } from "./canvas-intent.ts";
import { isCanvasShortcut } from "./canvas-keys.ts";
import { widgetIn } from "./canvas-reply.tsx";
import { storageOr } from "./canvas-state.ts";

/** How often another screen's edits are looked for while the canvas is on screen. The node does not push yet. */
const LOOK_MS = { scene: 4_000, contents: 20_000 } as const;
/** The room an item's name takes above the widget. */
const HEAD = 40;
const ITEM_SIZE = { least: { width: 300, height: 180 }, most: { width: 720, height: 640 } } as const;

/** The conversation the canvas lies over, as it is now. */
export interface CanvasChat {
  conversationId: string | undefined;
  messages: Timeline["messages"];
}

export interface Canvas {
  controller: CanvasController;
  clientId: WorkspaceClientId;
  open: boolean;
  /** How many items were on it when this device last looked. */
  known: number;
  /** This conversation's widgets that are running on it. */
  running: readonly string[];
  /** The widget it shows on its own, when it is one of this conversation's. */
  presented: string | undefined;
  /** Set on every render of the conversation, and read when something is asked for. */
  chat: RefObject<CanvasChat>;
  /** The canvas's part in `useAppIntentSurfaces`. */
  intents: { run: (intent: CanvasIntent) => Promise<string | void>; close: () => void };
  /** Put one of this conversation's widgets on it. */
  put: (instanceId: string) => void;
}

/** The size a widget has in the conversation, within what makes a comfortable item. */
function sizeInChat(instanceId: string): SceneSize | undefined {
  const box = document.querySelector(`.cc-timeline [data-widget-instance="${CSS.escape(instanceId)}"]`)?.getBoundingClientRect();
  if (box === undefined || box.width === 0) return undefined;
  const { least, most } = ITEM_SIZE;
  return {
    width: Math.round(Math.min(most.width, Math.max(least.width, box.width))),
    height: Math.round(Math.min(most.height, Math.max(least.height, box.height + HEAD))),
  };
}

function resultIn(conversationId: string, instanceId: string): CanvasResult {
  const size = sizeInChat(instanceId);
  return { conversationId, instanceId, ...(size === undefined ? {} : { size }) };
}

/** The canvas of the node this client talks to, for the conversation on screen. It starts closed and asks for nothing. */
export function useCanvas(client: GatewayClient, conversationId: string | undefined, t: (key: MessageKey) => string): Canvas {
  const chat = useRef<CanvasChat>({ conversationId, messages: [] });
  const words = useRef(t);
  words.current = t;
  const [{ controller, clientId }] = useState(() => {
    const tab = storageOr(() => window.sessionStorage);
    const id = workspaceClientId(tab);
    return {
      clientId: id,
      controller: createCanvasController({
        api: client.workspace,
        clientId: id,
        tab,
        device: storageOr(() => window.localStorage),
        text: () => words.current,
        latestResult: () => {
          const { conversationId: here, messages } = chat.current;
          const instanceId = messages.toReversed().map(widgetIn).find((found) => found !== undefined);
          return here === undefined || instanceId === undefined ? undefined : resultIn(here, instanceId);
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
  const open = useSyncExternalStore(subscribe, () => controller.getState().open);
  const known = useSyncExternalStore(subscribe, () => controller.getState().known);
  const running = useSyncExternalStore(subscribe, () => controller.widgetsOf(chat.current.conversationId));
  const presented = useSyncExternalStore(subscribe, () => controller.presents(chat.current.conversationId));

  useEffect(() => {
    if (!open) return;
    const look = (what: "refresh" | "describe") => (): void => {
      if (document.visibilityState === "visible") controller[what]();
    };
    const both = (): void => {
      look("refresh")();
      look("describe")();
    };
    const timers = [setInterval(look("refresh"), LOOK_MS.scene), setInterval(look("describe"), LOOK_MS.contents)];
    document.addEventListener("visibilitychange", both);
    window.addEventListener("focus", both);
    window.addEventListener("online", both);
    return () => {
      for (const timer of timers) clearInterval(timer);
      document.removeEventListener("visibilitychange", both);
      window.removeEventListener("focus", both);
      window.removeEventListener("online", both);
    };
  }, [controller, open]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || !isCanvasShortcut(event) || document.querySelector('[data-modal="true"]') !== null) return;
      event.preventDefault();
      if (controller.getState().open) controller.close();
      else controller.open();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [controller]);

  const calls = useMemo(
    () => ({
      intents: { run: controller.run, close: controller.close },
      put: (instanceId: string): void => {
        const { conversationId: here } = chat.current;
        if (here !== undefined) void controller.put(resultIn(here, instanceId));
      },
    }),
    [controller],
  );
  return { controller, clientId, open, known, running, presented, chat, ...calls };
}
