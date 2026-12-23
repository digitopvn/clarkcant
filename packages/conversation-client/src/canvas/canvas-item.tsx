import { memo, useEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactElement } from "react";

import type { SceneItem, SceneItemLook } from "@clarkcant/contracts";

import { useT } from "../i18n/locale-context.tsx";
import { CanvasBody, type CanvasBodyProps } from "./canvas-body.tsx";
import { LookIcon, SignIcon } from "./canvas-icons.tsx";
import type { Rect } from "./geometry.ts";

/** How much of an item can be made out at the size it is drawn: everything, its name, or only what kind of thing it is. */
export type ItemDetail = "full" | "name" | "mark";

export interface CanvasItemProps extends CanvasBodyProps {
  look: SceneItemLook;
  /** Its name and everything about it that is otherwise only seen. */
  spoken: string;
  detail: ItemDetail;
  /** Its place in the scene's order, front last. */
  layer: number;
  chosen: boolean;
  /** Tab leads to this one, and the arrow keys start from it. */
  cursor: boolean;
  /** Shown on its own, over this part of the canvas's area. */
  presented: (Rect & { zoom: number }) | undefined;
  number: number | undefined;
  disputed: boolean;
  renaming: boolean;
  onMenu: (item: SceneItem, anchor: HTMLElement) => void;
}

function CanvasItemComponent(props: CanvasItemProps): ReactElement {
  const { item, title, look, spoken, detail, layer, chosen, cursor, presented, number, disputed, renaming, running, controller, onMenu } = props;
  const t = useT();
  const { itemId } = item;
  const tab = cursor ? 0 : -1;
  const style: CSSProperties =
    presented === undefined
      ? { left: item.position.x, top: item.position.y, width: item.size.width, height: item.size.height, zIndex: layer }
      : { left: presented.x, top: presented.y, width: presented.width, height: presented.height, transform: `scale(${String(1 / presented.zoom)})`, zIndex: 2_000 };
  return (
    <div
      className="cc-canvas-item"
      role="group"
      aria-label={spoken}
      tabIndex={tab}
      data-canvas-item={itemId}
      data-item-revision={item.revision}
      data-item-kind={item.target.kind}
      data-detail={detail}
      data-chosen={chosen ? "true" : undefined}
      data-pinned={item.pinned ? "true" : undefined}
      data-presented={presented === undefined ? undefined : "true"}
      data-running={running ? "true" : undefined}
      // A card is held by any part of it; a widget only by its name, because the rest is the widget's to press.
      data-canvas-grip={detail === "full" ? undefined : "true"}
      style={style}
      onFocus={(event) => {
        if (event.target === event.currentTarget) controller.setCursor(itemId);
      }}
    >
      {detail === "full" ? (
        <>
          <div className="cc-canvas-head" data-canvas-grip={presented === undefined ? "true" : undefined}>
            {presented !== undefined && (
              <button type="button" className="cc-canvas-tool" data-canvas-leave="true" onClick={() => controller.leaveFocus()}>
                <SignIcon sign="back" />
                <span>{t("canvas.focus.leave")}</span>
              </button>
            )}
            <span className="cc-canvas-look" title={t(`canvas.look.${look}`)}>
              <LookIcon look={look} />
            </span>
            {renaming ? (
              <NameField label={t("canvas.do.rename")} value={item.title ?? ""} placeholder={title} onDone={(text, byKey) => controller.rename("item", itemId, text, byKey)} />
            ) : (
              <span className="cc-canvas-title" title={title}>
                {title}
              </span>
            )}
            {disputed && (
              <button type="button" className="cc-canvas-mark" tabIndex={tab} aria-label={t("canvas.review.open")} title={t("canvas.review.open")} onClick={() => controller.setSheet("review")}>
                <SignIcon sign="warn" />
              </button>
            )}
            {item.pinned && (
              <span className="cc-canvas-pin" title={t("canvas.item.pinned")}>
                <SignIcon sign="pin" size={14} />
              </span>
            )}
            {presented === undefined && (
              <button type="button" className="cc-canvas-knob" tabIndex={tab} aria-label={`${t("canvas.do.open")}: ${title}`} title={t("canvas.do.open")} data-canvas-focus={itemId} onClick={() => controller.focus(itemId)}>
                <SignIcon sign="expand" size={14} />
              </button>
            )}
            <button
              type="button"
              className="cc-canvas-knob"
              tabIndex={presented === undefined ? tab : 0}
              aria-haspopup="menu"
              aria-label={`${t("canvas.item.more")}: ${title}`}
              title={t("canvas.item.more")}
              data-canvas-more={itemId}
              onClick={(event) => onMenu(item, event.currentTarget)}
            >
              <SignIcon sign="more" />
            </button>
          </div>
          <div className="cc-canvas-body" data-canvas-content="true">
            <CanvasBody {...props} />
          </div>
          {presented === undefined && !item.pinned && <span className="cc-canvas-corner" data-canvas-chrome="resize" data-canvas-resize="true" aria-hidden="true" />}
        </>
      ) : (
        <span className="cc-canvas-small">
          <LookIcon look={look} size={18} />
          {detail === "name" && <span>{title}</span>}
          {item.pinned && detail === "name" && <SignIcon sign="pin" size={12} />}
        </span>
      )}
      {chosen && presented === undefined && <span className="cc-canvas-outline" data-canvas-chrome="outline" aria-hidden="true" />}
      {number !== undefined && presented === undefined && (
        <span className="cc-canvas-number" data-canvas-chrome="number" aria-hidden="true">
          {number}
        </span>
      )}
    </div>
  );
}

export const CanvasItem = memo(CanvasItemComponent);

/** A name being written where it stands. Enter keeps it, Escape does not, and leaving the field keeps it. */
export function NameField({ label, value, placeholder, onDone }: {
  label: string;
  value: string;
  placeholder: string;
  /** `text` is `undefined` when the name stays as it was; `byKey` when the keyboard should go back to what was named. */
  onDone: (text: string | undefined, byKey: boolean) => void;
}): ReactElement {
  const field = useRef<HTMLInputElement>(null);
  const settled = useRef(false);
  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, []);
  const settle = (text: string | undefined, byKey: boolean): void => {
    // A field taken away while it has focus also loses it, which must not count as a second answer.
    if (settled.current) return;
    settled.current = true;
    onDone(text, byKey);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // Enter and Escape belong to the input method while a Vietnamese syllable is still being composed.
    if ((event.key !== "Enter" && event.key !== "Escape") || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    settle(event.key === "Enter" ? event.currentTarget.value : undefined, true);
  };
  return (
    <input
      ref={field}
      className="cc-canvas-name-field"
      aria-label={label}
      defaultValue={value}
      placeholder={placeholder}
      maxLength={200}
      data-canvas-still="true"
      onKeyDown={onKeyDown}
      onBlur={(event) => settle(event.currentTarget.value, false)}
    />
  );
}
