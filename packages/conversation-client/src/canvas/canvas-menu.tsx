import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";

export interface CanvasMenuEntry {
  id: string;
  label: string;
  run: () => void;
  danger?: boolean;
}

export interface CanvasMenuRequest {
  /** What the menu is for, read out when it opens. */
  label: string;
  entries: readonly CanvasMenuEntry[];
  /** The button that opened it: the menu stands beside it, and focus goes back to it. */
  anchor: HTMLElement;
}

/**
 * The actions of one thing on the canvas, over it.
 *
 * Drawn at the canvas's own scale rather than inside the item, which may be a tenth of its size. It takes focus when it
 * opens, since a person's press opened it, and gives it back unless the chosen action took it somewhere.
 */
export function CanvasMenu({ request, onClose }: { request: CanvasMenuRequest; onClose: () => void }): ReactElement {
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number }>();
  const { anchor, entries, label } = request;

  useLayoutEffect(() => {
    const box = menu.current;
    const frame = box?.offsetParent;
    if (box === null || frame === null || frame === undefined) return;
    const [at, area] = [anchor.getBoundingClientRect(), frame.getBoundingClientRect()];
    const below = at.bottom - area.top + 4;
    const fits = below + box.offsetHeight <= area.height - 8;
    setPlace({
      left: Math.max(8, Math.min(at.right - area.left - box.offsetWidth, area.width - box.offsetWidth - 8)),
      top: Math.max(8, fits ? below : Math.min(at.top - area.top - box.offsetHeight - 4, area.height - box.offsetHeight - 8)),
    });
  }, [anchor, entries]);

  // Until it has its place it is not drawn, and what is not drawn takes no focus.
  const placed = place !== undefined;
  useEffect(() => {
    if (placed) menu.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
  }, [placed]);

  useEffect(() => {
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && menu.current?.contains(event.target) !== true && !anchor.contains(event.target)) onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [anchor, onClose]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to =
      event.key === "ArrowDown" ? (at + 1) % items.length : event.key === "ArrowUp" ? (at - 1 + items.length) % items.length : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : undefined;
    if (to !== undefined) items[to]?.focus();
    else if (event.key === "Escape" || event.key === "Tab") {
      anchor.focus({ preventScroll: true });
      onClose();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      ref={menu}
      className="cc-canvas-menu"
      role="menu"
      aria-label={label}
      data-canvas-chrome="menu"
      style={place === undefined ? { visibility: "hidden" } : place}
      onKeyDown={onKeyDown}
    >
      {entries.map((entry) => (
        <button
          key={entry.id}
          type="button"
          role="menuitem"
          tabIndex={-1}
          data-menu-entry={entry.id}
          data-tone={entry.danger === true ? "danger" : undefined}
          onClick={() => {
            anchor.focus({ preventScroll: true });
            onClose();
            entry.run();
          }}
        >
          {entry.label}
        </button>
      ))}
    </div>
  );
}
