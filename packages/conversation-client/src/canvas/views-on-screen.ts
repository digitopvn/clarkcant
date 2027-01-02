/** What a typed request is about among the composed views on this screen. */

const VIEW = "[data-surface-composition]";

/**
 * The composed view the person is working in: the one they last pressed or typed in, on the canvas or in the
 * conversation. Pressing the composer, the header or anything else that is not a thing of its own keeps it. It is let go
 * once it is off the screen, or once a newer widget has been put in the conversation: that one has their attention.
 */
export function watchWorkingView(root: Pick<Document, "addEventListener" | "removeEventListener" | "querySelectorAll">) {
  let touched: { view: HTMLElement; newest: string | undefined } | undefined;
  const drawn = (selector: string): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(selector)];
  const newest = (): string | undefined => {
    // The stage takes the latest results out of the conversation into its columns, where each card's `order` says when
    // it was made.
    const lifted = drawn(".cc-onstage-result").sort((one, other) => Number(one.style.order) - Number(other.style.order));
    const onStage = lifted.flatMap((card) => [...card.querySelectorAll<HTMLElement>("[data-widget-instance]")]).at(-1);
    return (onStage ?? drawn(".cc-timeline [data-widget-instance]").at(-1))?.dataset.widgetInstance;
  };
  const touch = (event: Event): void => {
    const target = event.target as Partial<Element> | null;
    if (typeof target?.closest !== "function") return;
    // A press on a canvas item's own frame is a press on what it holds.
    const item = target.closest("[data-canvas-item]");
    const view = target.closest<HTMLElement>(VIEW) ?? item?.querySelector<HTMLElement>(VIEW);
    if (view != null) touched = { view, newest: newest() };
    // Another thing on the canvas, or another widget, is what they are working in now.
    else if (item != null || target.closest("[data-widget-instance], [data-live-instance]") != null) touched = undefined;
  };
  const events = ["pointerdown", "focusin"] as const;
  for (const event of events) root.addEventListener(event, touch, true);
  return {
    current: (): string | undefined =>
      touched !== undefined && touched.view.isConnected && touched.view.getClientRects().length > 0 && newest() === touched.newest
        ? touched.view.dataset.surfaceInstance
        : undefined,
    stop: (): void => {
      for (const event of events) root.removeEventListener(event, touch, true);
    },
  };
}
