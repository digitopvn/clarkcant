import { useEffect, type RefObject } from "react";

import type { CanvasController } from "./canvas-controller.ts";
import { canvasKey, type CanvasKeyAction, type CanvasKeyPlace } from "./canvas-keys.ts";
import { shownItems } from "./canvas-state.ts";
import { ZOOM, nearestInDirection, rectOf } from "./geometry.ts";
import { selectRange, toggleSelected } from "./selection.ts";

const ARROW_OR_END = /^(Arrow(Left|Right|Up|Down)|Home|End)$/;
const FIELD = "input:not([type=checkbox]), textarea, select, [contenteditable=true]";

/** The item an element stands for, on the canvas or in the list. */
const heldItem = (element: Element | null): HTMLElement | null => element?.closest<HTMLElement>("[data-canvas-item], [data-canvas-row]") ?? null;

/**
 * The whole canvas from the keyboard.
 *
 * Listened for at the end of a key press's way through the page, so a widget, a field or a menu that has its own use for
 * a key has already taken it. Escape goes back one step at a time: out of a widget to its item, out of an item shown on
 * its own, out of a selection, and only then out of the canvas.
 */
export function useCanvasKeys(root: RefObject<HTMLElement | null>, controller: CanvasController, onClose: () => void): void {
  useEffect(() => {
    /** Where a range starts: the last item chosen one by one. */
    let anchor: string | undefined;

    const step = (from: string | undefined, to: Extract<CanvasKeyAction, { do: "step" }>["to"], presented: boolean): void => {
      const { space, store } = controller.getState();
      const order = controller.order();
      const at = from === undefined ? -1 : order.indexOf(from);
      let next: string | undefined;
      if (to === "first" || at === -1) next = order[0];
      else if (to === "last") next = order.at(-1);
      else if (presented) next = order[to === "left" || to === "up" ? at - 1 : at + 1];
      else if (space === "list") next = to === "up" ? order[at - 1] : to === "down" ? order[at + 1] : undefined;
      else {
        const others = shownItems(store?.scene?.items ?? [], store?.view.collapsedGroupIds ?? []).map((item) => ({ id: item.itemId as string, rect: rectOf(item) }));
        const start = others.find((entry) => entry.id === from);
        next = start === undefined ? order[0] : nearestInDirection(start.rect, to, others.filter((entry) => entry !== start))?.id;
      }
      if (next === undefined) return;
      if (presented) controller.focus(next);
      else if (space === "map") controller.reveal(next);
      controller.askFocus(next);
    };

    const leave = (target: HTMLElement, holder: HTMLElement | null): void => {
      const { store, tool } = controller.getState();
      if (holder !== null && target !== holder) holder.focus({ preventScroll: true });
      else if (store?.view.focusItemId != null) controller.leaveFocus();
      else if ((store?.view.selection.length ?? 0) > 0) controller.select([]);
      else if (tool === "select") controller.setTool("move");
      else onClose();
    };

    const act = (action: CanvasKeyAction, target: HTMLElement, holder: HTMLElement | null): void => {
      const { store } = controller.getState();
      const itemId = holder?.dataset.canvasItem ?? holder?.dataset.canvasRow;
      const selection: readonly string[] = store?.view.selection ?? [];
      const presented = store?.view.focusItemId != null;
      const chosen = itemId === undefined ? selection : selection.includes(itemId) ? selection : [itemId];
      const item = store?.scene?.items.find((entry) => entry.itemId === itemId);
      switch (action.do) {
        case "leave":
          leave(target, holder);
          return;
        case "step":
          step(itemId ?? controller.getState().cursor, action.to, presented);
          return;
        case "undo":
          controller.undo();
          return;
        case "redo":
          controller.redo();
          return;
        case "search":
          controller.setSheet("search");
          return;
        case "overview":
          controller.overview();
          return;
        case "remove":
          controller.remove(chosen);
          return;
      }
      // What is left arranges items among each other, which one shown on its own is not.
      if (presented) return;
      switch (action.do) {
        case "open":
          if (itemId !== undefined) controller.focus(itemId);
          return;
        case "zoom":
          controller.zoomBy(action.in ? ZOOM.step : 1 / ZOOM.step);
          return;
        case "arrange":
          controller.arrange();
          return;
        case "all":
          controller.select(controller.order(), { bulk: true });
          return;
        case "nudge":
          controller.move(chosen, action.dx, action.dy);
          if (itemId !== undefined) controller.reveal(itemId);
          return;
        case "grow":
          if (item !== undefined) controller.resize(item.itemId, { width: item.size.width + action.dx, height: item.size.height + action.dy });
          return;
        case "swap":
          if (itemId !== undefined && controller.swap(itemId, action.by)) controller.askFocus(itemId);
          return;
        case "toggle":
          if (itemId === undefined) return;
          anchor = itemId;
          controller.select(toggleSelected(selection, itemId));
          return;
        case "range":
          if (itemId !== undefined) controller.select(selectRange(controller.order(), anchor ?? selection[0] ?? itemId, itemId));
          return;
        case "rename":
          if (itemId !== undefined) controller.startRenaming({ kind: "item", id: itemId });
          return;
        case "group":
          controller.group(chosen);
          return;
        case "ungroup":
          controller.ungroup(chosen);
      }
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      const { target } = event;
      const frame = root.current;
      if (event.defaultPrevented || event.isComposing || frame === null || !(target instanceof HTMLElement) || !frame.contains(target)) return;
      if (document.querySelector('[data-modal="true"]') !== null) return;
      const holder = heldItem(target);
      const place: CanvasKeyPlace = target === holder ? "item" : target.matches(FIELD) || target.closest("[data-canvas-content]") !== null ? "content" : "stage";
      const { space, store } = controller.getState();
      // From the canvas itself, or one of an item's own buttons, the arrows go to the items.
      const stepping = place === "stage" && ARROW_OR_END.test(event.key) && !event.shiftKey && (target === frame || holder !== null);
      const action = canvasKey(event, stepping ? "item" : place, store?.view.focusItemId == null ? space : "map");
      if (action === undefined) return;
      event.preventDefault();
      act(action, target, holder);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [controller, onClose, root]);
}
