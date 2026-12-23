import { cloneElement, useCallback, useRef, useSyncExternalStore, type ReactElement, type RefAttributes } from "react";

import { useT } from "../i18n/locale-context.tsx";
import { SignIcon } from "./canvas-icons.tsx";

/** What the conversation asks the canvas about the widgets both of them show. */
export interface DrawnOnCanvas {
  subscribe: (listener: () => void) => () => void;
  /** Which widgets the canvas is drawing itself. The live ones are not among them: those share one mounted copy (`LiveSlot`). */
  draws: (instanceId: string) => boolean;
  /** Whether both are on screen, so the room a widget left behind has to say where it went. */
  beside: () => boolean;
  showInChat: (instanceId: string) => void;
  goTo: (instanceId: string) => void;
}

/** Where a widget of the conversation was, while the canvas beside it has it: where it is now, and the way to bring it back. */
export function AwayOnCanvas({ instanceId, canvas }: { instanceId: string; canvas: DrawnOnCanvas }): ReactElement {
  const t = useT();
  return (
    <div className="cc-away" data-away-on-canvas={instanceId}>
      <SignIcon sign="map" size={15} />
      <span>{t("canvas.away.here")}</span>
      <button type="button" className="cc-action" onClick={() => canvas.goTo(instanceId)}>
        {t("canvas.put.show")}
      </button>
      <button type="button" className="cc-action" data-bring-to-chat={instanceId} onClick={() => canvas.showInChat(instanceId)}>
        {t("canvas.away.bring")}
      </button>
    </div>
  );
}

/**
 * A widget in the conversation, or the room it takes while the canvas is drawing it.
 *
 * Drawn in both places it would be two of them: two players with one recording, two drafts of one form. The one here
 * makes way and, under the canvas, keeps its height, so the conversation is where it was left; drawn again it reads the
 * view the canvas left it in, which both keep in one place.
 */
export function ChatSurface({ instanceId, canvas, children }: {
  instanceId: string | undefined;
  canvas: DrawnOnCanvas;
  /** What the renderer drew: always one element of the page, so it can be measured. */
  children: ReactElement;
}): ReactElement {
  const drawn = useRef<HTMLElement>(null);
  const height = useRef(0);
  const subscribe = useCallback(
    (listener: () => void) =>
      canvas.subscribe(() => {
        // Read before the change is drawn, while the widget still stands here.
        if (drawn.current !== null && instanceId !== undefined && canvas.draws(instanceId)) height.current = drawn.current.offsetHeight;
        listener();
      }),
    [canvas, instanceId],
  );
  const away = useSyncExternalStore(subscribe, () => instanceId !== undefined && canvas.draws(instanceId));
  const beside = useSyncExternalStore(canvas.subscribe, canvas.beside);
  if (!away || instanceId === undefined) return cloneElement(children as ReactElement<RefAttributes<HTMLElement>>, { ref: drawn });
  return beside ? <AwayOnCanvas instanceId={instanceId} canvas={canvas} /> : <div data-on-canvas={instanceId} style={{ height: `${String(height.current)}px` }} />;
}
