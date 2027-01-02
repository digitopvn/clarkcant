import { useLayoutEffect, type RefObject } from "react";

/** Over the chat, a frame ends where the composer and the trays above it begin, however tall the message being written is. */
export function useAboveComposer(root: RefObject<HTMLElement | null>, beside: boolean): void {
  useLayoutEffect(() => {
    const frame = root.current;
    const body = frame?.parentElement;
    if (frame == null || body == null) return;
    if (beside) {
      frame.style.bottom = "";
      return;
    }
    const measure = (): void => {
      const below = [...body.children].filter((element) => element.matches(".cc-composer-wrap, .cc-desk, .cc-local-photos"));
      // Only what is under the canvas: on the stage the composer stands in the chat drawer beside it.
      const across = frame.getBoundingClientRect();
      const tops = below
        .map((element) => element.getBoundingClientRect())
        .filter((box) => box.height > 0 && box.left < across.right && box.right > across.left)
        .map((box) => box.top);
      const bottom = body.getBoundingClientRect().bottom;
      frame.style.bottom = `${String(Math.max(0, bottom - Math.min(bottom, ...tops)))}px`;
    };
    measure();
    const watching = new ResizeObserver(measure);
    for (const element of body.children) if (element !== frame) watching.observe(element);
    watching.observe(body);
    return () => watching.disconnect();
  }, [beside, root]);
}
