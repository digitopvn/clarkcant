import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement } from "react";

import type { SceneItem, SceneItemContents } from "@clarkcant/contracts";

import { useT } from "../i18n/locale-context.tsx";
import type { CanvasController } from "./canvas-controller.ts";
import { LookIcon, SignIcon } from "./canvas-icons.tsx";
import { groupTitle, lookName, lookOf } from "./item-names.ts";
import type { CanvasState } from "./canvas-state.ts";

const SHOWN = 8;

/**
 * Finding something on the canvas by its name, by what is in it, or by "the photo from before".
 *
 * Before anything is typed it lists what was open here lately, so going back to a thing is one press. It is read by the
 * same matcher the node reads a spoken sentence with.
 */
export function CanvasFinder({ state, controller, contents, onClose }: {
  state: CanvasState;
  controller: CanvasController;
  contents: ReadonlyMap<string, SceneItemContents>;
  onClose: () => void;
}): ReactElement {
  const t = useT();
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const found = controller.search(query);
  const items = found.slice(0, SHOWN);
  const current = Math.min(at, Math.max(0, items.length - 1));

  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && sheet.current?.contains(event.target) !== true) onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [onClose]);

  const go = (item: SceneItem | undefined): void => {
    if (item !== undefined) controller.focus(item.itemId);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") setAt((current + 1) % Math.max(1, items.length));
    else if (event.key === "ArrowUp") setAt((current - 1 + items.length) % Math.max(1, items.length));
    else if (event.key === "Enter") go(items[current]);
    else if (event.key === "Escape") onClose();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const about = (item: SceneItem): string => {
    const entry = contents.get(item.itemId);
    const group = item.groupId === null ? undefined : state.store?.scene?.groups.find((candidate) => candidate.groupId === item.groupId);
    return [lookName(lookOf(item, entry), t), group === undefined ? undefined : groupTitle(group, t), entry?.conversationTitle ?? undefined].filter(Boolean).join(" · ");
  };

  return (
    <div ref={sheet} className="cc-canvas-finder" role="search" aria-label={t("canvas.search.label")} data-canvas-chrome="search">
      <div className="cc-canvas-finder-field">
        <SignIcon sign="search" />
        <input
          ref={field}
          type="text"
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls={`${id}-found`}
          aria-activedescendant={items.length === 0 ? undefined : `${id}-${String(current)}`}
          aria-label={t("canvas.search.label")}
          placeholder={t("canvas.search.placeholder")}
          value={query}
          data-canvas-search="true"
          onChange={(event) => {
            setQuery(event.target.value);
            setAt(0);
          }}
          onKeyDown={onKeyDown}
        />
        <button type="button" className="cc-canvas-knob" aria-label={t("canvas.search.close")} onClick={onClose}>
          <SignIcon sign="close" size={14} />
        </button>
      </div>
      <p className="cc-canvas-finder-head" role="status">
        {items.length === 0 ? t("canvas.search.none") : query.trim() === "" ? t("canvas.search.recent") : t("canvas.search.found").replace("{count}", String(found.length))}
      </p>
      <ul id={`${id}-found`} role="listbox" aria-label={t("canvas.search.results")}>
        {items.map((item, index) => (
          <li
            key={item.itemId}
            id={`${id}-${String(index)}`}
            role="option"
            aria-selected={index === current}
            data-canvas-found={item.itemId}
            onPointerMove={() => setAt(index)}
            onClick={() => go(item)}
          >
            <LookIcon look={lookOf(item, contents.get(item.itemId))} size={18} />
            <span>
              <span className="cc-canvas-row-title">{controller.named(item)}</span>
              <span className="cc-canvas-row-about">{about(item)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
