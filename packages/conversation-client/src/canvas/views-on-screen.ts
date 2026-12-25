/**
 * The composed views on this screen, as a typed request means them: the one the person is working in, and the newest
 * change one of them can still take back.
 *
 * Both are read from what is drawn. A view is changed by pressing its own Undo, so a typed "undo" and a press do
 * exactly the same thing.
 */

const VIEW = "[data-surface-composition]";
const BAR = '[data-composition-bar][data-editable="true"]';

export interface ViewHistory {
  /** The newest change a view on screen can still take back. */
  newest: () => { instanceId: string; at: string } | undefined;
  /** Presses that view's own Undo or Redo, and says which step it was; nothing when it has none to press. */
  press: (instanceId: string, way: "undo" | "redo") => string | undefined;
}

export function viewHistoryIn(root: () => ParentNode): ViewHistory {
  const bars = () =>
    [...root().querySelectorAll<HTMLElement>(BAR)].flatMap((bar) => {
      const instanceId = bar.closest<HTMLElement>(VIEW)?.dataset.surfaceInstance;
      return instanceId === undefined ? [] : [{ instanceId, bar }];
    });
  return {
    newest: () =>
      bars()
        .flatMap(({ instanceId, bar }) => (bar.dataset.changedAt === undefined ? [] : [{ instanceId, at: bar.dataset.changedAt }]))
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0],
    press: (instanceId, way) => {
      const bar = bars().find((entry) => entry.instanceId === instanceId)?.bar;
      const what = way === "undo" ? bar?.dataset.changedWhat : bar?.dataset.redoWhat;
      if (what === undefined) return undefined;
      bar?.querySelector<HTMLButtonElement>(`[data-composition-${way}]`)?.click();
      return what;
    },
  };
}

/**
 * Undo and Redo asked for in words, which mean the newest thing wherever it was done. Each returns what a view did; with
 * nothing, it is the canvas's own history that is meant.
 */
export function createTypedUndo(views: ViewHistory, canvas: { latestAt: () => string | undefined; redoable: () => boolean; version: () => number }) {
  /** The views something was taken back in, with where the canvas's history stood then. */
  const undone: { instanceId: string; version: number }[] = [];
  return {
    undo(): string | undefined {
      const change = views.newest();
      const mine = canvas.latestAt();
      if (change === undefined || (mine !== undefined && Date.parse(mine) >= Date.parse(change.at))) return undefined;
      const what = views.press(change.instanceId, "undo");
      if (what !== undefined) undone.push({ instanceId: change.instanceId, version: canvas.version() });
      return what;
    },
    redo(): string | undefined {
      const last = undone.at(-1);
      // Something the canvas took back after this one comes first.
      if (last === undefined || (last.version !== canvas.version() && canvas.redoable())) return undefined;
      undone.pop();
      return views.press(last.instanceId, "redo");
    },
  };
}

/**
 * The composed view the person is working in: the one they last pressed or typed in, on the canvas or in the
 * conversation. Pressing the composer, the header or anything else that is not a thing of its own keeps it. It is let go
 * once it is off the screen, or once a newer widget has been put in the conversation: that one has their attention.
 */
export function watchWorkingView(root: Pick<Document, "addEventListener" | "removeEventListener" | "querySelectorAll">) {
  let touched: { view: HTMLElement; newest: string | undefined } | undefined;
  const newest = (): string | undefined => [...root.querySelectorAll<HTMLElement>(".cc-timeline [data-widget-instance]")].at(-1)?.dataset.widgetInstance;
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
