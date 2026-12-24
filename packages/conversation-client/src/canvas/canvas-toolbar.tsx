import { useEffect, useRef, type KeyboardEvent, type ReactElement, type ReactNode } from "react";

import { useT } from "../i18n/locale-context.tsx";
import type { CanvasController } from "./canvas-controller.ts";
import { SignIcon, type CanvasSign } from "./canvas-icons.tsx";
import type { CanvasMenuEntry, CanvasMenuRequest } from "./canvas-menu.tsx";
import { isBeside, type CanvasState } from "./canvas-state.ts";
import { useScreenShape } from "../workspace/projection/screen-shape.ts";

/** A row of controls that is one stop for Tab, with the arrow keys going along it. */
export function ToolRow({ label, className, children }: { label: string; className?: string; children: ReactNode }): ReactElement {
  const row = useRef<HTMLDivElement>(null);
  const buttons = (): HTMLButtonElement[] => [...(row.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
  const stopAt = (current: Element | null): void => {
    const all = buttons();
    const stop = all.find((button) => button === current) ?? all.find((button) => button.tabIndex === 0) ?? all[0];
    for (const button of all) button.tabIndex = button === stop ? 0 : -1;
  };
  useEffect(() => stopAt(document.activeElement));
  const onKeyDown = (event: KeyboardEvent): void => {
    const all = buttons();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? all.length - 1 : undefined;
    if (at === -1 || to === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    all[(to + all.length) % all.length]?.focus();
  };
  return (
    <div ref={row} className={`cc-canvas-tools${className === undefined ? "" : ` ${className}`}`} role="toolbar" aria-label={label} data-canvas-chrome="tools" onKeyDown={onKeyDown} onFocus={(event) => stopAt(event.target)}>
      {children}
    </div>
  );
}

export function Tool({ sign, label, text, shortcut, pressed, disabled, menu, name, onClick }: {
  sign: CanvasSign;
  label: string;
  /** Written beside the sign where there is room. */
  text?: string;
  shortcut?: string;
  pressed?: boolean;
  disabled?: boolean;
  menu?: boolean;
  name: string;
  onClick: (button: HTMLButtonElement) => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="cc-canvas-tool"
      aria-label={label}
      title={shortcut === undefined ? label : `${label} (${shortcut})`}
      aria-keyshortcuts={shortcut}
      aria-pressed={pressed}
      aria-haspopup={menu === true ? "menu" : undefined}
      disabled={disabled}
      data-canvas-tool={name}
      onClick={(event) => onClick(event.currentTarget)}
    >
      <SignIcon sign={sign} />
      {text !== undefined && <span>{text}</span>}
    </button>
  );
}

/** What the whole canvas can do, over its top edge. Every one of these also has a key, a typed line or a spoken one. */
export function CanvasToolbar({ state, controller, conversationId, onMenu, onNumber, onClose }: {
  state: CanvasState;
  controller: CanvasController;
  conversationId: string | undefined;
  onMenu: (request: CanvasMenuRequest) => void;
  /** Puts numbers on what is shown, the way "number everything" does. */
  onNumber: () => void;
  onClose: () => void;
}): ReactElement {
  const t = useT();
  const empty = (state.store?.scene?.items.length ?? 0) === 0;
  const ready = state.store?.scene != null;
  const beside = isBeside(state);
  const adding: CanvasMenuEntry[] = [
    { id: "note", label: t("canvas.add.note"), run: () => controller.addNote() },
    ...(conversationId === undefined ? [] : [{ id: "conversation", label: t("canvas.add.conversation"), run: () => controller.addConversation(conversationId) }]),
    ...(conversationId === undefined ? [] : [{ id: "result", label: t("canvas.add.result"), run: () => void controller.addLatest() }]),
  ];
  return (
    <ToolRow label={t("canvas.tools.label")} className="cc-canvas-bar">
      {beside ? (
        <Tool name="close" sign="close" label={t("canvas.tools.closeBeside")} shortcut="Control+\\" onClick={onClose} />
      ) : (
        <Tool name="close" sign="back" label={t("canvas.tools.close")} text={t("canvas.tools.closeShort")} shortcut="Control+\\" onClick={onClose} />
      )}
      {state.roomy && (
        <Tool name="beside" sign="beside" label={t("canvas.tools.beside")} shortcut="Control+Shift+\\" pressed={beside} onClick={() => controller.setPlace(beside ? "instead" : "beside")} />
      )}
      <span className="cc-canvas-tools-gap" />
      <Tool name="map" sign="map" label={t("canvas.tools.map")} pressed={state.space === "map"} onClick={() => controller.setSpace("map")} />
      <Tool name="list" sign="list" label={t("canvas.tools.list")} pressed={state.space === "list"} onClick={() => controller.setSpace("list")} />
      <span className="cc-canvas-tools-gap" />
      <Tool name="add" sign="add" label={t("canvas.tools.add")} menu disabled={!ready} onClick={(anchor) => onMenu({ label: t("canvas.tools.add"), entries: adding, anchor })} />
      <Tool name="search" sign="search" label={t("canvas.tools.search")} shortcut="/" disabled={empty} onClick={() => controller.setSheet("search")} />
      <Tool name="arrange" sign="tidy" label={t("canvas.tools.arrange")} shortcut="T" disabled={empty} onClick={() => controller.arrange()} />
      {(state.store?.scene?.groups.length ?? 0) > 1 && <Tool name="fold" sign="folded" label={t("canvas.tools.foldIdle")} onClick={() => controller.foldInactive()} />}
      {state.space === "map" && (
        <Tool name="lasso" sign="lasso" label={t("canvas.tools.lasso")} pressed={state.tool === "select"} disabled={empty} onClick={() => controller.setTool(state.tool === "select" ? "move" : "select")} />
      )}
      <Tool name="number" sign="number" label={t("canvas.tools.number")} disabled={empty} onClick={onNumber} />
      <Tool name="undo" sign="undo" label={t("canvas.tools.undo")} shortcut="Control+Z" disabled={!state.undoable} onClick={() => controller.undo()} />
      {state.redoable && <Tool name="redo" sign="redo" label={t("canvas.tools.redo")} shortcut="Control+Shift+Z" onClick={() => controller.redo()} />}
    </ToolRow>
  );
}

export function CanvasZoom({ zoom, controller }: { zoom: number; controller: CanvasController }): ReactElement {
  const t = useT();
  return (
    <ToolRow label={t("canvas.zoom.label")} className="cc-canvas-zoom">
      <Tool name="zoom-out" sign="minus" label={t("canvas.zoom.out")} shortcut="-" onClick={() => controller.zoomBy(1 / 1.25)} />
      <span className="cc-canvas-percent" role="img" aria-label={t("canvas.zoom.now").replace("{percent}", String(Math.round(zoom * 100)))}>
        {Math.round(zoom * 100)}%
      </span>
      <Tool name="zoom-in" sign="add" label={t("canvas.zoom.in")} shortcut="+" onClick={() => controller.zoomBy(1.25)} />
      <Tool name="overview" sign="fit" label={t("canvas.zoom.all")} shortcut="0" onClick={() => controller.overview()} />
    </ToolRow>
  );
}

/** What can be done to several items at once, while several are chosen. */
export function CanvasSelection({ state, controller }: { state: CanvasState; controller: CanvasController }): ReactElement | null {
  const t = useT();
  const selection = state.store?.view.selection ?? [];
  const items = (state.store?.scene?.items ?? []).filter((item) => selection.includes(item.itemId));
  // With a mouse one item has its own menu a pixel away. A finger gets the same things in a row it can hit.
  const touched = useScreenShape() !== "desktop";
  if (items.length < (state.space === "list" || touched ? 1 : 2)) return null;
  const [only] = items.length === 1 ? items : [];
  const pinned = items.every((item) => item.pinned);
  return (
    <ToolRow label={t("canvas.choice.label")} className="cc-canvas-choice">
      <span className="cc-canvas-percent">{t("canvas.choice.count").replace("{count}", String(items.length))}</span>
      {only !== undefined && <Tool name="note" sign="note" label={t("canvas.do.noteBeside")} text={t("canvas.do.noteBesideShort")} onClick={() => controller.addNote(only.itemId)} />}
      <Tool name="group" sign="group" label={t("canvas.do.group")} text={t("canvas.do.groupShort")} shortcut="G" onClick={() => controller.group(selection)} />
      {items.some((item) => item.groupId !== null) && <Tool name="ungroup" sign="unfolded" label={t("canvas.do.ungroup")} onClick={() => controller.ungroup(selection)} />}
      <Tool name="pin" sign="pin" label={t(pinned ? "canvas.do.unpin" : "canvas.do.pin")} pressed={pinned} onClick={() => controller.pin(selection, !pinned)} />
      <Tool name="remove" sign="remove" label={t("canvas.do.remove")} text={t("canvas.do.removeShort")} shortcut="Delete" onClick={() => controller.remove(selection)} />
      <Tool name="clear" sign="close" label={t("canvas.choice.clear")} text={t("canvas.choice.clearShort")} shortcut="Escape" onClick={() => controller.select([])} />
    </ToolRow>
  );
}
