import { useMemo, useRef, useState, type RefObject } from "react";

import type { GatewayClient } from "./api.ts";
import { toBase64 } from "./attachments.ts";
import type { Canvas } from "./canvas/use-canvas.ts";
import { desktopContextClient } from "./desktop-context.ts";
import { newCaptures } from "./workspace/new-captures.ts";
import { createTurnMarks, type TurnMarksStore } from "./workspace/turn-marks.tsx";
import { watchPresses } from "./workspace/turn-presses.ts";
import { createTurnScreen, type TurnScreen } from "./workspace/turn-screen.ts";
import { canvasRoot, readScreen } from "./workspace/turn-snapshot.ts";

export interface OnTheScreen {
  /** The conversation's own scroller. */
  scroller: RefObject<HTMLElement | null>;
  /** The widget open on its own. */
  shownInstanceId: string | undefined;
  /** Files stored for the message being written. */
  attachmentIds: readonly string[];
}

export interface TurnScreenState {
  screen: TurnScreen;
  marks: TurnMarksStore;
  /** What there is to look at, set on every render and read when somebody asks. */
  shown: RefObject<OnTheScreen | undefined>;
  /** Where the things on screen are drawn now. */
  root: () => Element | null;
}

/** One account of this page's screen, for speech and for typing alike. */
export function useTurnScreen(client: GatewayClient, { controller, clientId }: Pick<Canvas, "controller" | "clientId">): TurnScreenState {
  const shown = useRef<OnTheScreen | undefined>(undefined);
  const latest = useRef(client);
  latest.current = client;
  const [marks] = useState(createTurnMarks);
  return useMemo(() => {
    const open = () => {
      const state = controller.getState();
      return state.open ? state : undefined;
    };
    const chat = (): Element | null => shown.current?.scroller.current ?? null;
    return {
      shown,
      marks,
      root: () => {
        const canvas = open();
        return canvas === undefined ? chat() : canvasRoot(canvas);
      },
      screen: createTurnScreen({
        clientId,
        read: () => readScreen({ clientId, canvas: open(), chat: chat(), shownInstanceId: shown.current?.shownInstanceId, attachmentIds: shown.current?.attachmentIds ?? [] }),
        onChange: controller.subscribe,
        watchPresses,
        show: marks.show,
        captures: (conversationId, count) =>
          newCaptures(desktopContextClient(), count, async (file) => {
            const contentBase64 = toBase64(new Uint8Array(await file.arrayBuffer()));
            return (await latest.current.uploadAttachment({ conversationId, filename: file.name, mime: file.type, contentBase64 })).attachmentId;
          }),
      }),
    };
  }, [clientId, controller, marks]);
}
