import { cloneElement, useCallback, useRef, useSyncExternalStore, type ReactElement, type RefAttributes } from "react";

/** Which widgets the canvas is drawing itself. The live ones are not among them: those share one mounted copy (`LiveSlot`). */
export interface DrawnOnCanvas {
  subscribe: (listener: () => void) => () => void;
  draws: (instanceId: string) => boolean;
}

/**
 * A widget in the conversation, or the room it takes while the canvas is drawing it.
 *
 * Drawn in both places it would be two of them: two players with one recording, two drafts of one form. The one here
 * makes way and keeps its height, so the conversation is where it was left; drawn again it reads the view the canvas
 * left it in, which both keep in one place.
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
  return away ? <div data-on-canvas={instanceId} style={{ height: `${String(height.current)}px` }} /> : cloneElement(children as ReactElement<RefAttributes<HTMLElement>>, { ref: drawn });
}
