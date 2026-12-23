import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactElement,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";

import { DEFAULT_SCENE_VIEW, type SceneItem, type SceneItemId, type SceneSize } from "@clarkcant/contracts";

import { useT } from "../i18n/locale-context.tsx";
import { groupEntries, itemEntries, type CanvasActionDeps } from "./canvas-actions.ts";
import type { CanvasController } from "./canvas-controller.ts";
import { CanvasFinder } from "./canvas-finder.tsx";
import { attachCanvasGestures, worldTransform } from "./canvas-gestures.ts";
import { CanvasGroup } from "./canvas-group.tsx";
import { CanvasItem, type ItemDetail } from "./canvas-item.tsx";
import { CanvasList } from "./canvas-list.tsx";
import { CanvasMenu, type CanvasMenuRequest } from "./canvas-menu.tsx";
import { CanvasReply } from "./canvas-reply.tsx";
import { resultIn } from "./canvas-results.ts";
import { CanvasReview } from "./canvas-review.tsx";
import { shownItems } from "./canvas-state.ts";
import { CanvasStatus } from "./canvas-status.tsx";
import { CanvasSelection, CanvasToolbar, CanvasZoom } from "./canvas-toolbar.tsx";
import { CanvasHomeProvider, type CanvasHome } from "./canvas-widget.tsx";
import { toScene, type Camera, type Rect } from "./geometry.ts";
import { groupBoxes, type GroupBox } from "./group-boxes.ts";
import { activityOf, groupTitle, lookName, lookOf, stateSentence } from "./item-names.ts";
import { LIVE_ZOOM } from "./live-budget.ts";
import { useCanvasKeys } from "./use-canvas-keys.ts";

export interface CanvasViewProps {
  controller: CanvasController;
  /** This screen, to tell its own words in a disagreement from another's. */
  clientId: string;
  home: CanvasHome;
  /** The composer's own frame. It stays where it is, below the canvas, and takes focus back when nothing else can. */
  composerWrap: RefObject<HTMLElement | null>;
  voiceOpen: boolean;
  /** Clark is answering in the conversation under the canvas. */
  replying: boolean;
  /** The chat stands beside it, whole: it says itself what Clark answered, and stays when something is opened there. */
  beside: boolean;
  /** Another conversation can be opened, by a host that has more than one. */
  onOpenConversation?: ((conversationId: string) => void) | undefined;
  onClose: () => void;
  /** Puts numbers on what is shown, to choose by. */
  onNumber: () => void;
}

/** On screen, the least width a name can be read in. */
const NAME_WIDTH = 72;
/** Smaller than this, text drawn at the canvas's own scale can no longer be read, so names are drawn larger. */
const TEXT_ZOOM = 0.9;
/** What is shown on its own has a comfortable width of its own: a page of a widget, a column of words. */
const PRESENTED_WIDTH = { widget: 1120, words: 720 } as const;

/** Whether nothing on the page has keyboard focus. */
const unfocused = (): boolean => document.activeElement === null || document.activeElement === document.body;

/**
 * The canvas: what Clark made, kept in one place that a person arranges.
 *
 * It lies over the conversation, or beside it where there is room, and is not a place of its own: the composer and Stop
 * stay where they are, and leaving it shows the conversation exactly as it was. Both draw a widget with the same renderer
 * and share a live one.
 */
export function CanvasView(props: CanvasViewProps): ReactElement | null {
  const { controller, composerWrap } = props;
  const open = useSyncExternalStore(controller.subscribe, () => controller.getState().open);
  const opener = useRef<Element | null | undefined>(undefined);
  useLayoutEffect(() => {
    if (open) {
      opener.current = document.activeElement;
      return;
    }
    const from = opener.current;
    opener.current = undefined;
    // Focus that is in the composer, or in a panel that was opened meanwhile, is where the person put it.
    if (from === undefined || !unfocused()) return;
    const back = from instanceof HTMLElement && from !== document.body && from.isConnected && from.checkVisibility() ? from : undefined;
    (back ?? composerWrap.current?.querySelector<HTMLElement>("textarea"))?.focus({ preventScroll: true });
  }, [composerWrap, open]);
  return open ? <OpenCanvas {...props} /> : null;
}

function OpenCanvas({ controller, clientId, home, composerWrap, voiceOpen, replying, beside, onOpenConversation, onClose, onNumber }: CanvasViewProps): ReactElement {
  const t = useT();
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const root = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const lasso = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<CanvasMenuRequest | undefined>(undefined);
  const closeMenu = useCallback(() => setMenu(undefined), []);

  const { store, contents, area } = state;
  const scene = store?.scene ?? null;
  const view = store?.view ?? DEFAULT_SCENE_VIEW;
  const zoom = view.zoom;
  const all = useMemo(() => scene?.items ?? [], [scene]);
  const groups = useMemo(() => scene?.groups ?? [], [scene]);
  const items = shownItems(all, view.collapsedGroupIds);
  const boxes = useMemo(() => groupBoxes(all, groups, view.collapsedGroupIds), [all, groups, view.collapsedGroupIds]);
  const focused = all.find((item) => item.itemId === view.focusItemId);
  const order = controller.order();
  const cursor = state.cursor !== undefined && order.includes(state.cursor) ? state.cursor : order[0];
  const disputed = new Set((scene?.conflicts ?? []).filter((conflict) => conflict.subject.kind === "item").map((conflict) => conflict.subject.id as string));
  const presented = usePresentedRect(focused, { ...view.camera, zoom }, area);

  /*
   * An item keeps its place among its siblings in the page for as long as it is there: a frame that is moved within the
   * page is loaded again, so what lies over what is said with `z-index` instead.
   */
  const places = useRef(new Map<string, number>());
  for (const itemId of order) if (!places.current.has(itemId)) places.current.set(itemId, places.current.size);
  const layers = new Map(items.map((item, index) => [item.itemId, index + 1]));
  const drawn = [...items].sort((a, b) => (places.current.get(a.itemId) ?? 0) - (places.current.get(b.itemId) ?? 0));

  /* ---------------------------------- where it is drawn ---------------------------------- */

  /* Over the chat it ends where the composer and the trays above it begin, however tall the message being written is. */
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
      const tops = below.map((element) => element.getBoundingClientRect()).filter((box) => box.height > 0).map((box) => box.top);
      const bottom = body.getBoundingClientRect().bottom;
      frame.style.bottom = `${String(Math.max(0, bottom - Math.min(bottom, ...tops)))}px`;
    };
    measure();
    const watching = new ResizeObserver(measure);
    for (const element of body.children) if (element !== frame) watching.observe(element);
    watching.observe(body);
    return () => watching.disconnect();
  }, [beside]);

  useLayoutEffect(() => {
    const element = stage.current;
    if (element === null) return;
    const measure = (): void => {
      // A window folded into the Orb draws nothing for a while. What was running goes on.
      if (element.clientWidth > 0 && element.clientHeight > 0) controller.setArea({ width: element.clientWidth, height: element.clientHeight });
    };
    measure();
    const watching = new ResizeObserver(measure);
    watching.observe(element);
    return () => watching.disconnect();
  }, [controller]);

  useLayoutEffect(() => {
    if (stage.current === null || world.current === null || lasso.current === null) return;
    return attachCanvasGestures(stage.current, world.current, lasso.current, controller);
  }, [controller]);

  /* A move of the camera that a command made is drawn as a movement; one a hand made was already followed. */
  const glided = useRef(state.glides);
  useLayoutEffect(() => {
    const element = world.current;
    if (element === null || glided.current === state.glides) return;
    glided.current = state.glides;
    element.dataset.gliding = "true";
    const timer = setTimeout(() => delete element.dataset.gliding, 400);
    return () => clearTimeout(timer);
  }, [state.glides]);

  /* ---------------------------------- where the keyboard is ---------------------------------- */

  useCanvasKeys(root, controller, onClose);
  const elementOf = useCallback((id: string): HTMLElement | null => {
    const now = controller.getState();
    const listed = now.space === "list" && now.store?.view.focusItemId == null;
    return root.current?.querySelector<HTMLElement>(listed ? `[data-canvas-row="${CSS.escape(id)}"]` : `[data-canvas-item="${CSS.escape(id)}"]`) ?? null;
  }, [controller]);

  /* Opened by hand, the canvas takes the keyboard. Words half written in the composer, or an open microphone, keep it. */
  useEffect(() => {
    const composer = composerWrap.current;
    const writing = composer?.contains(document.activeElement) === true && [...composer.querySelectorAll("textarea")].some((field) => field.value.trim() !== "");
    if (!voiceOpen && !writing) root.current?.focus({ preventScroll: true });
    // Only as it opens.
  }, []);
  useEffect(() => controller.setNumbered(voiceOpen), [controller, voiceOpen]);

  const { attention } = state;
  useEffect(() => {
    if (attention === undefined) return;
    if (!unfocused() && root.current?.contains(document.activeElement) !== true) return;
    const { kind, id, write } = attention;
    const element = kind === "item" ? elementOf(id) : (root.current?.querySelector<HTMLElement>(`${controller.getState().space === "list" ? "[data-canvas-run" : "[data-canvas-group"}="${CSS.escape(id)}"] button`) ?? null);
    const field = write ? element?.querySelector<HTMLElement>("[data-canvas-note]") : undefined;
    (field ?? element)?.focus({ preventScroll: state.space === "map" });
    if (state.space === "list") element?.scrollIntoView({ block: "nearest" });
    // A request is answered once, when it is made.
  }, [attention?.count]);

  const focusItemId = focused?.itemId;
  useEffect(() => {
    if (focusItemId === undefined) return;
    const active = document.activeElement;
    const element = elementOf(focusItemId);
    if (element === null || element.contains(active) || (!unfocused() && root.current?.contains(active) !== true)) return;
    element.focus({ preventScroll: true });
  }, [elementOf, focusItemId]);

  /* A button that did its work and went takes the keyboard with it. It goes back to the item that was being worked on. */
  useEffect(() => {
    const frame = root.current;
    if (frame === null) return;
    const onFocusOut = (event: FocusEvent): void => {
      if (event.relatedTarget !== null) return;
      const { target: left } = event;
      setTimeout(() => {
        if (!frame.isConnected || !unfocused() || (left instanceof HTMLElement && left.isConnected && left.checkVisibility({ visibilityProperty: true }))) return;
        const at = controller.getState().cursor;
        ((at === undefined ? null : elementOf(at)) ?? frame).focus({ preventScroll: true });
      }, 0);
    };
    frame.addEventListener("focusout", onFocusOut);
    return () => frame.removeEventListener("focusout", onFocusOut);
  }, [controller, elementOf]);

  /* The search gives the keyboard back to where it was called from, unless it led somewhere. */
  const searchedFrom = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (state.sheet === "search") searchedFrom.current = document.activeElement;
  }, [state.sheet]);
  const closeSheet = useCallback(() => {
    controller.setSheet(undefined);
    const from = searchedFrom.current;
    searchedFrom.current = null;
    if (from instanceof HTMLElement && from.isConnected && root.current?.contains(from) === true) from.focus({ preventScroll: true });
    else root.current?.focus({ preventScroll: true });
  }, [controller]);
  const closeReview = useCallback(() => controller.setSheet(undefined), [controller]);

  /* A widget of this conversation that changed somewhere else is read again, by the one timeline both views draw from. */
  const { refreshTimeline } = home;
  const readAt = useRef(new Map<string, string>());
  useEffect(() => {
    let changed = false;
    for (const item of all) {
      const at = contents.get(item.itemId)?.changedAt;
      if (at === undefined || item.target.kind !== "widget" || item.target.conversationId !== home.conversationId) continue;
      const before = readAt.current.get(item.itemId);
      changed ||= before !== undefined && before !== at && state.live.has(item.itemId);
      readAt.current.set(item.itemId, at);
    }
    if (changed) refreshTimeline();
  }, [all, contents, home.conversationId, refreshTimeline, state.live]);

  /* ---------------------------------- what is done from here ---------------------------------- */

  const { client, conversationId, applyTimeline } = home;
  const goToChat = useRef<(item: SceneItem) => (() => void) | undefined>(() => undefined);
  goToChat.current = (item) => {
    const { target } = item;
    const from = "conversationId" in target ? target.conversationId : contents.get(item.itemId)?.conversationId;
    if (from == null) return undefined;
    /** Beside the chat the canvas stays, and only the widget goes over. */
    const leave = (): void => {
      if (!beside) onClose();
      else if (target.kind === "widget") controller.showInChat(target.instanceId);
    };
    if (from !== conversationId) {
      if (onOpenConversation === undefined) return undefined;
      return () => {
        if (!beside) onClose();
        onOpenConversation(from);
      };
    }
    // The conversation is on screen already.
    if (beside && target.kind !== "widget") return undefined;
    return () => {
      if (target.kind === "widget" && contents.get(item.itemId)?.live === true) {
        // The conversation's open view of it is there before the canvas goes, so the widget moves across instead of ending.
        void client
          .pin(target.conversationId, target.instanceId, "expanded")
          .then(
            (result) => {
              flushSync(() => applyTimeline(result.timeline));
              leave();
            },
            // Left now, the canvas would end the widget with nothing in chat to go on with it.
            () => controller.notMoved(item),
          );
        return;
      }
      leave();
      if (target.kind !== "widget") return;
      // It is only drawn there again once the canvas has let go of it.
      requestAnimationFrame(() => {
        const id = CSS.escape(target.instanceId);
        document.querySelector(`.cc-timeline :is([data-widget-instance="${id}"], [data-on-canvas="${id}"])`)?.scrollIntoView({ block: "center" });
      });
    };
  };
  const openInChat = useCallback((item: SceneItem) => goToChat.current(item), []);
  const actions = useMemo<CanvasActionDeps>(() => ({ controller, t, openInChat }), [controller, openInChat, t]);
  const itemMenu = useCallback(
    (item: SceneItem, anchor: HTMLElement) => setMenu({ label: controller.named(item), entries: itemEntries(item, controller.getState().space, actions), anchor }),
    [actions, controller],
  );
  const groupMenu = useCallback((box: GroupBox, anchor: HTMLElement) => setMenu({ label: groupTitle(box.group, t), entries: groupEntries(box, actions), anchor }), [actions, t]);

  const spoken = (item: SceneItem): string => {
    const entry = contents.get(item.itemId);
    const group = groups.find((candidate) => candidate.groupId === item.groupId);
    return [
      controller.named(item),
      lookName(lookOf(item, entry), t),
      activityOf(entry, t)?.words,
      group === undefined ? undefined : t("canvas.group.label").replace("{title}", groupTitle(group, t)),
      entry === undefined ? undefined : stateSentence(entry, t),
      item.pinned ? t("canvas.item.pinned") : undefined,
      view.selection.includes(item.itemId) ? t("canvas.item.chosen") : undefined,
    ]
      .filter(Boolean)
      .join(", ");
  };
  const detailOf = (item: SceneItem): ItemDetail =>
    item === focused || zoom >= LIVE_ZOOM.leave || state.live.has(item.itemId) ? "full" : item.size.width * zoom >= NAME_WIDTH ? "name" : "mark";

  const map = state.space === "map";
  const empty = scene !== null && all.length === 0;
  return (
    <>
      <section
        ref={root}
        className="cc-canvas"
        aria-label={t("canvas.region")}
        tabIndex={-1}
        data-canvas="true"
        data-space={state.space}
        data-place={beside ? "beside" : "instead"}
        data-canvas-status={store?.status ?? "loading"}
        data-live-count={state.live.size}
      >
        {focused === undefined && <CanvasToolbar state={state} controller={controller} conversationId={conversationId} onMenu={setMenu} onNumber={onNumber} onClose={onClose} />}
        <CanvasHomeProvider value={home}>
          <div
            ref={stage}
            className="cc-canvas-stage"
            role="group"
            aria-label={t("canvas.map")}
            data-canvas-stage="true"
            data-tool={state.tool}
            data-focused={focused === undefined ? undefined : "true"}
            style={{ "--cc-canvas-grid-x": `${String(-view.camera.x * zoom)}px`, "--cc-canvas-grid-y": `${String(-view.camera.y * zoom)}px` } as CSSProperties}
          >
            <div
              ref={world}
              className="cc-canvas-world"
              style={
                {
                  transform: worldTransform({ ...view.camera, zoom }),
                  "--cc-canvas-inverse": 1 / zoom,
                  "--cc-canvas-text": Math.max(1, TEXT_ZOOM / zoom),
                } as CSSProperties
              }
            >
              {boxes.map((box) => (
                <CanvasGroup
                  key={box.group.groupId}
                  box={box}
                  zoom={zoom}
                  renaming={state.renaming?.kind === "group" && state.renaming.id === box.group.groupId}
                  names={box.folded ? box.members.filter((item) => !item.pinned).slice(0, 4).map(controller.named) : []}
                  controller={controller}
                  onMenu={groupMenu}
                />
              ))}
              {drawn.map((item) => (
                <CanvasItem
                  key={item.itemId}
                  item={item}
                  title={controller.named(item)}
                  look={lookOf(item, contents.get(item.itemId))}
                  spoken={spoken(item)}
                  contents={contents.get(item.itemId)}
                  running={state.live.has(item.itemId)}
                  inChat={item.target.kind === "widget" && state.inChat.has(item.target.instanceId)}
                  note={state.notes.get(item.itemId)}
                  detail={detailOf(item)}
                  layer={layers.get(item.itemId) ?? 1}
                  chosen={view.selection.includes(item.itemId as SceneItemId)}
                  cursor={cursor === item.itemId}
                  presented={item === focused ? presented : undefined}
                  number={state.numbered ? order.indexOf(item.itemId) + 1 : undefined}
                  disputed={disputed.has(item.itemId)}
                  renaming={state.renaming?.kind === "item" && state.renaming.id === item.itemId && (map || item === focused)}
                  controller={controller}
                  openInChat={openInChat}
                  onMenu={itemMenu}
                />
              ))}
            </div>
            <div ref={lasso} className="cc-canvas-lasso" data-canvas-chrome="lasso" aria-hidden="true" />
          </div>
        </CanvasHomeProvider>

        {!map && focused === undefined && (
          <CanvasList items={all} boxes={boxes} contents={contents} state={{ ...state, cursor }} controller={controller} named={controller.named} onMenu={itemMenu} onGroupMenu={groupMenu} />
        )}
        {scene === null && (
          <p className="cc-canvas-blank" role="status">
            {store?.status === "offline" ? t("canvas.problem.away") : store?.status === "refused" ? t("canvas.problem.refused") : t("canvas.blank.loading")}
          </p>
        )}
        {empty && <EmptyCanvas controller={controller} canAdd={conversationId !== undefined && home.messages.some((message) => resultIn(message, conversationId) !== undefined)} />}

        <div className="cc-canvas-foot">
          <div className="cc-canvas-foot-start">
            <CanvasStatus state={state} controller={controller} />
            {!beside && <CanvasReply messages={home.messages} conversationId={conversationId} replying={replying} onOpenChat={onClose} onAdd={controller.addResult} />}
          </div>
          {focused === undefined && <CanvasSelection state={state} controller={controller} />}
          {map && focused === undefined && !empty && scene !== null && <CanvasZoom zoom={zoom} controller={controller} />}
        </div>

        {state.sheet === "search" && <CanvasFinder state={state} controller={controller} contents={contents} onClose={closeSheet} />}
        {menu !== undefined && <CanvasMenu request={menu} onClose={closeMenu} />}
      </section>
      {/* Beside the canvas, whose own layer is under the composer: while it asks, it is over everything. */}
      <CanvasReview state={state} controller={controller} ownClientId={clientId} named={controller.named} onClose={closeReview} />
    </>
  );
}

/** Where an item shown on its own is drawn: over the area, in the canvas's own coordinates, at its own size. */
function usePresentedRect(item: SceneItem | undefined, camera: Camera, area: SceneSize): (Rect & { zoom: number }) | undefined {
  const inset = area.width < 640 ? 0 : 16;
  const most = item === undefined ? 0 : item.target.kind === "widget" || item.target.kind === "artifact" ? PRESENTED_WIDTH.widget : PRESENTED_WIDTH.words;
  const width = Math.max(1, Math.min(most, area.width - 2 * inset));
  const height = Math.max(1, area.height - 2 * inset);
  const at = toScene({ x: (area.width - width) / 2, y: inset }, camera, area);
  const { zoom } = camera;
  return useMemo(() => (most === 0 ? undefined : { x: at.x, y: at.y, width, height, zoom }), [most, at.x, at.y, width, height, zoom]);
}

function EmptyCanvas({ controller, canAdd }: { controller: CanvasController; canAdd: boolean }): ReactElement {
  const t = useT();
  return (
    <div className="cc-canvas-blank" data-canvas-empty="true">
      <h2>{t("canvas.blank.title")}</h2>
      <p>{t(canAdd ? "canvas.blank.about" : "canvas.blank.aboutNothing")}</p>
      <div className="cc-canvas-side-actions">
        {canAdd && (
          <button type="button" className="cc-action" data-emphasis="primary" onClick={() => controller.addLatest()}>
            {t("canvas.add.result")}
          </button>
        )}
        <button type="button" className="cc-action" onClick={() => controller.addNote()}>
          {t("canvas.add.note")}
        </button>
      </div>
    </div>
  );
}
