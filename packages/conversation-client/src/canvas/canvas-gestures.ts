import { flushSync } from "react-dom";

import { readingOrder, type SceneItem, type ScenePoint } from "@clarkcant/contracts";

import { SMALLEST_ITEM, type CanvasController } from "./canvas-controller.ts";
import { shownItems } from "./canvas-state.ts";
import { clampZoom, intersects, panBy, rectBetween, rectOf, toViewport, zoomAbout, type Camera } from "./geometry.ts";
import { selectLasso, toggleSelected } from "./selection.ts";

/** Further than this and a press is a drag. A finger is less steady than a mouse. */
const SLOP = { mouse: 4, touch: 9 } as const;
const SETTLE_MS = 140;

export const worldTransform = (camera: Camera): string =>
  `scale(${String(camera.zoom)}) translate(${String(-camera.x)}px, ${String(-camera.y)}px)`;

/** Whether something under the pointer can still scroll the way the wheel turned, so the turn is its own. */
function scrolls(from: Element | null, until: Element, dx: number, dy: number): boolean {
  for (let element = from; element !== null && element !== until; element = element.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(element);
    const down = element.scrollHeight - element.clientHeight;
    const across = element.scrollWidth - element.clientWidth;
    if (/auto|scroll/.test(overflowY) && down > 1 && ((dy < 0 && element.scrollTop > 0) || (dy > 0 && element.scrollTop < down - 1))) return true;
    if (/auto|scroll/.test(overflowX) && across > 1 && ((dx < 0 && element.scrollLeft > 0) || (dx > 0 && element.scrollLeft < across - 1))) return true;
  }
  return false;
}

type Gesture =
  | { kind: "pan"; from: ScenePoint; camera: Camera; moved: boolean }
  | { kind: "pinch"; middle: ScenePoint; spread: number; camera: Camera }
  | { kind: "drag"; from: ScenePoint; itemId: string | undefined; itemIds: readonly string[]; moved: boolean; add: boolean; elements: HTMLElement[] }
  | { kind: "resize"; from: ScenePoint; item: SceneItem; element: HTMLElement; size: { width: number; height: number } }
  | { kind: "lasso"; from: ScenePoint; to: ScenePoint; moved: boolean; already: readonly string[] };

/**
 * Pointer, touch and wheel on the canvas.
 *
 * While something moves, only the elements that move are touched, straight from the event: nothing is sent and nothing is
 * drawn again. Letting go is what makes it one change. A press inside a widget is the widget's; an item is held by its
 * name bar, by its corner, or by any part of it when it is only a card.
 */
export function attachCanvasGestures(stage: HTMLElement, world: HTMLElement, lasso: HTMLElement, controller: CanvasController): () => void {
  const pointers = new Map<number, ScenePoint>();
  let gesture: Gesture | undefined;
  let settling: ReturnType<typeof setTimeout> | undefined;
  let seen: Camera | undefined;
  /** The press before this one. A capturing pointer hides which item a browser's own double click was on. */
  let lastPress: { itemId: string; at: number } | undefined;

  const camera = (): Camera => seen ?? controller.camera();
  const at = (event: { clientX: number; clientY: number }): ScenePoint => {
    const box = stage.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const draw = (next: Camera): void => {
    seen = next;
    world.style.transform = worldTransform(next);
    stage.style.setProperty("--cc-canvas-grid-x", `${String(-next.x * next.zoom)}px`);
    stage.style.setProperty("--cc-canvas-grid-y", `${String(-next.y * next.zoom)}px`);
  };
  /** The camera a gesture left becomes the view: what is drawn, kept for this screen, and decides which widgets run. */
  const commit = (): void => {
    clearTimeout(settling);
    settling = undefined;
    const next = seen;
    if (next === undefined) return;
    flushSync(() => controller.look(next, { glide: false }));
    draw(controller.camera());
    seen = undefined;
  };
  const busy = (on: string | undefined): void => {
    if (on === undefined) delete stage.dataset.gesture;
    else stage.dataset.gesture = on;
  };
  const itemElement = (itemId: string): HTMLElement | null => stage.querySelector(`[data-canvas-item="${CSS.escape(itemId)}"]`);
  const shown = (): SceneItem[] => {
    const { store } = controller.getState();
    return shownItems(store?.scene?.items ?? [], store?.view.collapsedGroupIds ?? []);
  };
  const under = (from: ScenePoint, to: ScenePoint, already: readonly string[]): string[] => {
    const { area } = controller.getState();
    return selectLasso(readingOrder(shown()).map((item) => ({ id: item.itemId, rect: toViewport(rectOf(item), camera(), area) })), from, to, already);
  };

  function begin(event: PointerEvent): void {
    const state = controller.getState();
    const target = event.target as Element;
    if (state.store?.scene == null || target.closest("[data-canvas-still]") !== null) return;
    const point = at(event);
    if (event.pointerType === "touch") {
      pointers.set(event.pointerId, point);
      if (pointers.size === 2) {
        startPinch();
        return;
      }
      if (pointers.size > 2) return;
    } else if (event.button !== 0 && event.button !== 1) return;

    const focused = state.store.view.focusItemId !== null;
    const control = target.closest("button, a, input, textarea, select, summary, [contenteditable=true]");
    const element = target.closest<HTMLElement>("[data-canvas-item]");
    const itemId = element?.dataset.canvasItem;
    const item = state.store.scene.items.find((entry) => entry.itemId === itemId);
    const middle = event.button === 1;
    if (!middle && !focused && element !== null && item !== undefined && target.closest("[data-canvas-resize]") !== null) {
      if (item.pinned) return;
      gesture = { kind: "resize", from: point, item, element, size: item.size };
    } else if (!middle && !focused && control === null && element !== null && item !== undefined && target.closest("[data-canvas-grip]") !== null) {
      const add = event.shiftKey || event.ctrlKey || event.metaKey;
      const { selection } = state.store.view;
      const itemIds = selection.includes(item.itemId) ? selection : [item.itemId];
      gesture = { kind: "drag", from: point, itemId: item.itemId, itemIds, moved: false, add, elements: [] };
    } else if (!middle && !focused && control === null && target.closest("[data-canvas-group-grip]") !== null) {
      const groupId = target.closest<HTMLElement>("[data-canvas-group]")?.dataset.canvasGroup;
      const itemIds = state.store.scene.items.filter((entry) => entry.groupId === groupId).map((entry) => entry.itemId);
      gesture = { kind: "drag", from: point, itemId: undefined, itemIds, moved: false, add: false, elements: [] };
    } else if (element !== null && !middle) {
      if (itemId !== undefined) {
        controller.setCursor(itemId);
        if (target.closest("[data-canvas-content]") !== null) controller.used(itemId);
      }
      return;
    } else if (control !== null || focused) return;
    else if (!middle && (state.tool === "select" || event.shiftKey)) {
      gesture = { kind: "lasso", from: point, to: point, moved: false, already: event.shiftKey ? state.store.view.selection : [] };
    } else gesture = { kind: "pan", from: point, camera: camera(), moved: false };
    clearTimeout(settling);
    busy(gesture.kind);
    stage.setPointerCapture(event.pointerId);
    if (middle) event.preventDefault();
  }

  function startPinch(): void {
    const [a, b] = [...pointers.values()];
    if (a === undefined || b === undefined || controller.getState().store?.view.focusItemId != null) return;
    cancel();
    gesture = { kind: "pinch", middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, spread: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), camera: camera() };
    busy("pinch");
  }

  function follow(event: PointerEvent): void {
    if (pointers.has(event.pointerId)) pointers.set(event.pointerId, at(event));
    if (gesture === undefined) return;
    const { area } = controller.getState();
    if (gesture.kind === "pinch") {
      const [a, b] = [...pointers.values()];
      if (a === undefined || b === undefined) return;
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const zoom = clampZoom((gesture.camera.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / gesture.spread);
      draw(panBy(zoomAbout(gesture.camera, zoom, gesture.middle, area), middle.x - gesture.middle.x, middle.y - gesture.middle.y));
      return;
    }
    const point = at(event);
    const [dx, dy] = [point.x - gesture.from.x, point.y - gesture.from.y];
    if (gesture.kind === "resize") {
      const { zoom } = camera();
      gesture.size = {
        width: Math.max(SMALLEST_ITEM.width, gesture.item.size.width + dx / zoom),
        height: Math.max(SMALLEST_ITEM.height, gesture.item.size.height + dy / zoom),
      };
      gesture.element.style.width = `${String(gesture.size.width)}px`;
      gesture.element.style.height = `${String(gesture.size.height)}px`;
      return;
    }
    if (!gesture.moved) {
      if (Math.hypot(dx, dy) < (event.pointerType === "touch" ? SLOP.touch : SLOP.mouse)) return;
      gesture.moved = true;
      if (gesture.kind === "drag") {
        const wanted = new Set(gesture.itemIds);
        gesture.elements = shown().flatMap((item) => (wanted.has(item.itemId) && !item.pinned ? (itemElement(item.itemId) ?? []) : []));
        for (const element of gesture.elements) element.dataset.dragging = "true";
      }
    }
    if (gesture.kind === "pan") draw(panBy(gesture.camera, dx, dy));
    else if (gesture.kind === "drag") {
      const { zoom } = camera();
      for (const element of gesture.elements) element.style.translate = `${String(dx / zoom)}px ${String(dy / zoom)}px`;
    } else if (gesture.kind === "lasso") {
      gesture.to = point;
      const box = rectBetween(gesture.from, point);
      Object.assign(lasso.style, { display: "block", left: `${String(box.x)}px`, top: `${String(box.y)}px`, width: `${String(box.width)}px`, height: `${String(box.height)}px` });
      const touched = new Set(under(gesture.from, point, gesture.already));
      for (const element of stage.querySelectorAll<HTMLElement>("[data-canvas-item]")) {
        if (touched.has(element.dataset.canvasItem ?? "")) element.dataset.lassoed = "true";
        else delete element.dataset.lassoed;
      }
    }
  }

  /** Put back everything a gesture touched and forget it. What it changed, if anything, is drawn by then. */
  function cancel(): void {
    const ended = gesture;
    gesture = undefined;
    busy(undefined);
    if (ended?.kind === "drag") {
      for (const element of ended.elements) {
        element.style.translate = "";
        delete element.dataset.dragging;
      }
    } else if (ended?.kind === "resize") {
      const item = controller.getState().store?.scene?.items.find((entry) => entry.itemId === ended.item.itemId) ?? ended.item;
      ended.element.style.width = `${String(item.size.width)}px`;
      ended.element.style.height = `${String(item.size.height)}px`;
    } else if (ended?.kind === "lasso") {
      lasso.style.display = "none";
      for (const element of stage.querySelectorAll<HTMLElement>("[data-lassoed]")) delete element.dataset.lassoed;
    }
  }

  function end(event: PointerEvent): void {
    const known = pointers.delete(event.pointerId);
    const ended = gesture;
    if (ended === undefined) return;
    if (ended.kind === "pinch") {
      if (!known || pointers.size >= 2) return;
      cancel();
      commit();
      return;
    }
    const point = at(event);
    const { zoom } = camera();
    const [dx, dy] = [(point.x - ended.from.x) / zoom, (point.y - ended.from.y) / zoom];
    // Drawn where it was dropped before the drag's own offset goes, so it does not jump back for a frame.
    flushSync(() => {
      if (ended.kind === "resize") {
        if (dx !== 0 || dy !== 0) controller.resize(ended.item.itemId, ended.size);
      } else if (ended.kind === "drag") {
        if (ended.moved) {
          // Dropping a thing on top of another is one thing the hand did.
          controller.asOne(() => {
            controller.move(ended.itemIds, dx, dy);
            uncover(ended.itemIds);
          });
        } else press(ended.itemId, ended.itemIds, ended.add);
      } else if (ended.kind === "lasso") {
        if (ended.moved) controller.select(under(ended.from, ended.to, ended.already), { bulk: true });
        else controller.select([]);
      } else if (!ended.moved) controller.select([]);
    });
    cancel();
    if (ended.kind === "pan" && ended.moved) commit();
  }

  /**
   * Bring items in front of what lies over them, still over one another as they were. Those that nothing else covers stay
   * in their order, so a press is not an edit.
   */
  function uncover(itemIds: readonly string[]): void {
    const wanted = new Set(itemIds);
    const items = shown();
    const covered = items.some(
      (item, index) => wanted.has(item.itemId) && items.slice(index + 1).some((above) => !wanted.has(above.itemId) && intersects(rectOf(above), rectOf(item))),
    );
    if (covered) for (const item of items) if (wanted.has(item.itemId)) controller.raise(item.itemId, "front");
  }

  /** A press that went nowhere: it chooses what is under it. */
  function press(itemId: string | undefined, itemIds: readonly string[], add: boolean): void {
    if (itemId === undefined) {
      controller.select(itemIds, { bulk: true });
      return;
    }
    const again = !add && lastPress?.itemId === itemId && performance.now() - lastPress.at < 400;
    lastPress = again ? undefined : { itemId, at: performance.now() };
    if (again) {
      controller.focus(itemId);
      return;
    }
    const selection = controller.getState().store?.view.selection ?? [];
    controller.select(add ? toggleSelected(selection, itemId) : [itemId]);
    uncover([itemId]);
    controller.setCursor(itemId);
    itemElement(itemId)?.focus({ preventScroll: true });
  }

  function onCancel(event: PointerEvent): void {
    pointers.delete(event.pointerId);
    if (gesture === undefined) return;
    cancel();
    commit();
  }

  function onWheel(event: WheelEvent): void {
    const { store, area } = controller.getState();
    if (store?.scene == null || store.view.focusItemId !== null) return;
    const zooming = event.ctrlKey || event.metaKey;
    // Lines and pages, which some mice report, in pixels.
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? area.height : 1;
    const [dx, dy] = event.shiftKey && event.deltaX === 0 ? [event.deltaY * unit, 0] : [event.deltaX * unit, event.deltaY * unit];
    if (!zooming && scrolls(event.target as Element, stage, dx, dy)) return;
    event.preventDefault();
    if (gesture !== undefined) return;
    const turn = Math.max(-60, Math.min(60, dy));
    draw(zooming ? zoomAbout(camera(), camera().zoom * Math.exp(-turn * 0.008), at(event), area) : panBy(camera(), -dx, -dy));
    clearTimeout(settling);
    settling = setTimeout(commit, SETTLE_MS);
  }

  const never = (event: Event): void => {
    // Two fingers in a widget would otherwise zoom the whole page.
    event.preventDefault();
  };
  stage.addEventListener("pointerdown", begin);
  stage.addEventListener("pointermove", follow);
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", onCancel);
  stage.addEventListener("wheel", onWheel, { passive: false });
  stage.addEventListener("gesturestart", never);
  return () => {
    clearTimeout(settling);
    if (seen !== undefined) controller.look(seen, { glide: false });
    cancel();
    stage.removeEventListener("pointerdown", begin);
    stage.removeEventListener("pointermove", follow);
    stage.removeEventListener("pointerup", end);
    stage.removeEventListener("pointercancel", onCancel);
    stage.removeEventListener("wheel", onWheel);
    stage.removeEventListener("gesturestart", never);
  };
}
