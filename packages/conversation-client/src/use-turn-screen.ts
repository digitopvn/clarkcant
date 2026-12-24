import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

import type { GatewayClient } from "./api.ts";
import { toBase64 } from "./attachments.ts";
import type { Canvas } from "./canvas/use-canvas.ts";
import { visibleBounds } from "./canvas/semantic-bounds.ts";
import { desktopContextClient } from "./desktop-context.ts";
import type { LocaleChoice } from "./i18n/locale.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { areasIn } from "./lens/lens-areas.ts";
import { createLens, type Lens } from "./lens/lens-controller.ts";
import { lensThings, plainAreas, type LensItem } from "./lens/lens-numbering.ts";
import { newCaptures } from "./workspace/new-captures.ts";
import { createTurnMarks, type TurnMarksStore } from "./workspace/turn-marks.tsx";
import { watchPresses } from "./workspace/turn-presses.ts";
import { createTurnScreen, type TurnScreen } from "./workspace/turn-screen.ts";
import { canvasRoot, chatRoot, readScreen } from "./workspace/turn-snapshot.ts";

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
  /** The numbers on what is shown, to choose by. */
  lens: Lens;
  /** What there is to look at, set on every render and read when somebody asks. */
  shown: RefObject<OnTheScreen | undefined>;
  /** Where the things on screen are drawn now. */
  root: () => Element | null;
}

/** One account of this page's screen, for speech and for typing alike. */
export function useTurnScreen(client: GatewayClient, { controller, clientId }: Pick<Canvas, "controller" | "clientId">, words: { t: (key: MessageKey) => string; locale: LocaleChoice }): TurnScreenState {
  const shown = useRef<OnTheScreen | undefined>(undefined);
  const latest = useRef(client);
  latest.current = client;
  const speech = useRef(words);
  speech.current = words;
  const [marks] = useState(createTurnMarks);
  const state = useMemo(() => {
    const open = () => {
      const state = controller.getState();
      return state.open ? state : undefined;
    };
    const chat = (): Element | null => chatRoot(shown.current?.scroller.current ?? null);
    const root = (): Element | null => {
      const canvas = open();
      return canvas === undefined ? chat() : canvasRoot(canvas);
    };
    const itemOf = (itemId: string): LensItem | undefined => {
      const canvas = open();
      const item = canvas?.store?.scene?.items.find((entry) => entry.itemId === itemId);
      if (item === undefined) return undefined;
      // A conversation or a task goes on while it is looked at and is the same one. A widget that changed shows something else.
      const changedAt = item.target.kind === "widget" ? (canvas?.contents.get(item.itemId)?.changedAt ?? null) : null;
      return { title: controller.named(item), revision: Math.max(item.fieldRevisions.title, item.fieldRevisions.note), changedAt };
    };
    const settle = (): void => {
      for (const glide of root()?.querySelector(".cc-canvas-world")?.getAnimations() ?? []) glide.finish();
    };
    const lens = createLens({
      t: () => speech.current.t,
      locale: () => speech.current.locale,
      read: () => {
        const at = root();
        if (at === null) return undefined;
        const areas = areasIn(at);
        const { things, cropped } = lensThings(visibleBounds(at), open() === undefined ? [] : controller.order(), itemOf);
        const work = at.querySelector("[data-phone-task],[data-phone-waiting]") !== null;
        return { things: things.map((thing) => ({ ...thing, area: areas.get(thing.ref) })), cropped, plain: plainAreas(at), work };
      },
      settle,
      squarePx: () => (window.matchMedia("(pointer: coarse)").matches ? 44 : 28),
    });
    return {
      shown,
      marks,
      lens,
      root,
      screen: createTurnScreen({
        clientId,
        read: () => readScreen({ clientId, canvas: open(), chat: chat(), shownInstanceId: shown.current?.shownInstanceId, attachmentIds: shown.current?.attachmentIds ?? [], numbered: lens.forTurn() }),
        settle,
        numbered: () => lens.getState().view !== undefined,
        onChange: controller.subscribe,
        watchPresses,
        show: (next) => {
          // Something is being done with a thing, or asked about it, and its own mark takes over from the numbers.
          if (next.state !== "none") lens.close();
          marks.show(next);
        },
        captures: (conversationId, count, about) =>
          newCaptures(desktopContextClient(), count, async (file) => {
            const contentBase64 = toBase64(new Uint8Array(await file.arrayBuffer()));
            return (await latest.current.uploadAttachment({ conversationId, filename: file.name, mime: file.type, contentBase64 })).attachmentId;
          }, about),
      }),
    };
  }, [clientId, controller, marks]);
  useEffect(() => () => void state.lens.close(), [state]);
  return state;
}
