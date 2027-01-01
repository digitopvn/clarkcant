import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactElement, type RefObject } from "react";

import { SignIcon } from "../canvas/canvas-icons.tsx";
import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { Lens, LensEntry, LensIntent, LensView } from "./lens-controller.ts";
import { refusalReason } from "../node-view-refusal.ts";

/**
 * The numbers, drawn over what they are on, and a bar that says what is chosen.
 *
 * It is one list: a screen reader reads it in number order, and the arrows, a typed number, Enter and a press all choose
 * from it. It is chrome of the page's own. It is never in a picture of the canvas, it is never something a sentence can
 * point at, and nothing is asked or allowed in it.
 */
const whole = (kind: string): boolean => ["item", "group", "widget", "artifact"].includes(kind);

export function LensOverlay({ lens, onUse }: {
  lens: Lens;
  /** Go on with what is chosen: the items stay selected on the canvas and the numbers go. Absent where nothing can be selected. */
  onUse: ((itemIds: string[]) => void) | undefined;
}): ReactElement {
  const t = useT();
  const { view, said } = useSyncExternalStore(lens.subscribe, lens.getState);
  /** What had the keyboard before there were numbers. It is still that when one set takes the place of another. */
  const opener = useRef<Element | null>(null);
  const open = view !== undefined;
  useLayoutEffect(() => {
    if (!open) return;
    return () => {
      const back = opener.current;
      opener.current = null;
      // Once this is gone from the page, and only when nothing else has taken the keyboard meanwhile.
      setTimeout(() => {
        if ((document.activeElement === null || document.activeElement === document.body) && back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
      }, 0);
    };
  }, [open]);
  return (
    <div className="cc-lens" data-canvas-chrome="lens" data-lens={view === undefined ? "closed" : "open"}>
      <p role="status">{said}</p>
      {view !== undefined && <Numbers key={view.lensId} lens={lens} view={view} opener={opener} onUse={onUse} t={t} />}
    </div>
  );
}

function Numbers({ lens, view, opener, onUse, t }: { lens: Lens; view: LensView; opener: RefObject<Element | null>; onUse: ((itemIds: string[]) => void) | undefined; t: ReturnType<typeof useT> }): ReactElement {
  const { lensId, entries, chosen, undoable, grid } = view;
  const list = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  /** Where the bar ends. A number on something behind it is drawn below it, where it can still be pressed. */
  const [clear, setClear] = useState(0);
  const standing = entries.filter((entry) => entry.stands);
  const [at, setAt] = useState(standing[0]?.number ?? 1);
  const [typed, setTyped] = useState("");
  /** Where a stretch of numbers begins. */
  const anchor = useRef<number | undefined>(undefined);
  const [problem, setProblem] = useState("");
  const active = standing.find((entry) => entry.number === at) ?? standing[0];

  // Words half written, and an open microphone, keep the keyboard. Anywhere else, whoever asked for numbers uses them next.
  useLayoutEffect(() => {
    const at = document.activeElement;
    opener.current ??= at;
    if (!(at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement)) list.current?.focus({ preventScroll: true });
  }, [opener]);
  useEffect(() => lens.touch(), [at, lens, typed]);
  useLayoutEffect(() => setClear(Math.ceil(bar.current?.getBoundingClientRect().bottom ?? 0) + 4));

  const run = (intent: LensIntent): void => {
    try {
      lens.run(intent);
      setProblem("");
    } catch (cause) {
      setProblem(refusalReason(cause));
    }
  };
  const choose = (numbers: readonly number[]): void => run({ kind: "lens.choose", lensId, lensNumbers: [...new Set(numbers)] });
  const toggle = (number: number, stretch: boolean): void => {
    setAt(number);
    const start = anchor.current;
    if (stretch && start !== undefined) {
      const [low, high] = [Math.min(start, number), Math.max(start, number)];
      return choose([...chosen, ...standing.map((entry) => entry.number).filter((entry) => entry >= low && entry <= high)]);
    }
    anchor.current = number;
    choose(chosen.includes(number) ? chosen.filter((entry) => entry !== number) : [...chosen, number]);
  };
  const byDigits = (digits: string): void => {
    setTyped("");
    const number = Number(digits);
    // A number that is not there is refused like a spoken one, not taken for the nearest.
    if (standing.some((entry) => entry.number === number)) toggle(number, false);
    else choose([...chosen, number]);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.altKey || event.nativeEvent.isComposing) return;
    const { key } = event;
    const index = active === undefined ? 0 : standing.indexOf(active);
    const command = event.ctrlKey || event.metaKey;
    const to = { ArrowDown: index + 1, ArrowRight: index + 1, ArrowUp: index - 1, ArrowLeft: index - 1, Home: 0, End: standing.length - 1 }[key];
    if (command && key.toLowerCase() === "z") run({ kind: "lens.undo" });
    else if (command && key.toLowerCase() === "a") choose(standing.map((entry) => entry.number));
    else if (command) return;
    else if (to !== undefined) {
      setTyped("");
      setAt(standing[Math.min(standing.length - 1, Math.max(0, to))]?.number ?? at);
    } else if (/^\d$/.test(key)) {
      const digits = `${typed}${key}`.replace(/^0+/, "");
      // Taken at once when no longer number begins with it, so "7" of nine needs no Enter and "1" of thirty waits.
      if (digits === "") return;
      if (Number(digits) * 10 > entries.length) byDigits(digits);
      else setTyped(digits);
    } else if (key === "Backspace" && typed !== "") setTyped(typed.slice(0, -1));
    else if (key === "Enter" || key === " ") {
      if (typed !== "") byDigits(typed);
      else if (active !== undefined) toggle(active.number, event.shiftKey);
    } else if (key === "Escape") {
      if (typed !== "") setTyped("");
      else run({ kind: "lens.close" });
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const picked = standing.filter((entry) => chosen.includes(entry.number));
  const items = [...new Set(picked.flatMap((entry) => (entry.kind === "item" && entry.itemId !== null ? [entry.itemId] : [])))];
  const named = grid === undefined ? t("lens.list") : fillMessage(t("lens.grid.list"), { name: grid.on.label === "" ? t("turn.unnamed") : grid.on.label.slice(0, 80) });
  const nameOf = (entry: LensEntry): string => fillMessage(t(grid === undefined ? "lens.option" : "lens.square"), { number: entry.number, name: entry.label === "" ? t("turn.unnamed") : entry.label.slice(0, 80) });
  return (
    <>
      <div
        ref={list}
        className="cc-lens-list"
        role="listbox"
        aria-multiselectable="true"
        aria-label={named}
        aria-describedby={`${lensId}-help`}
        aria-activedescendant={active === undefined ? undefined : `${lensId}-${String(active.number)}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        {standing.map((entry) => {
          const { number, kind, rect } = entry;
          const on = chosen.includes(number);
          const place = { left: rect.x, top: rect.y, width: rect.width, height: rect.height, "--cc-lens-down": `${String(Math.round(Math.min(rect.height - 28, clear - rect.y)))}px` } as CSSProperties;
          return (
            <div key={number} className="cc-lens-thing" style={place} data-part={whole(kind) || grid !== undefined ? undefined : "true"} data-square={grid === undefined ? undefined : "true"} data-chosen={on ? "true" : undefined} role="presentation">
              {/* A press on a number leaves the keyboard where it was, so words half written stay as they are. */}
              <div id={`${lensId}-${String(number)}`} className="cc-lens-number" role="option" aria-selected={on} aria-label={nameOf(entry)} data-lens-number={number} data-lens-ref={entry.ref} data-active={entry === active ? "true" : undefined} onPointerDown={(event) => event.preventDefault()} onClick={(event) => toggle(number, event.shiftKey)}>
                {number}
              </div>
            </div>
          );
        })}
      </div>
      <div ref={bar} className="cc-lens-bar" role="group" aria-label={named} onKeyDown={(event) => event.key === "Escape" && run({ kind: "lens.close" })}>
        <span id={`${lensId}-help`} className={problem === "" ? undefined : "cc-lens-problem"} role={problem === "" ? undefined : "alert"}>
          {problem !== "" ? problem : typed !== "" ? fillMessage(t("lens.typing"), { number: typed }) : picked.length > 0 ? fillMessage(t("lens.count"), { count: picked.length }) : t(grid === undefined ? "lens.help" : "lens.grid.help")}
        </span>
        <button type="button" className="cc-canvas-tool" disabled={!undoable} onClick={() => run({ kind: "lens.undo" })}>
          <SignIcon sign="undo" />
          <span>{t("canvas.tools.undo")}</span>
        </button>
        {lens.canDivide() && (
          <button type="button" className="cc-canvas-tool" data-lens-divide="true" onClick={() => run({ kind: "lens.divide", lensId, lensNumbers: [...chosen] })}>
            <span>{t("lens.divide")}</span>
          </button>
        )}
        {onUse !== undefined && items.length > 0 && (
          <button type="button" className="cc-canvas-tool" data-lens-use="true" onClick={() => onUse(items)}>
            <span>{t("lens.use")}</span>
          </button>
        )}
        <button type="button" className="cc-canvas-tool" data-lens-close="true" aria-label={t("lens.close")} title={t("lens.close")} onClick={() => run({ kind: "lens.close" })}>
          <SignIcon sign="close" />
        </button>
      </div>
    </>
  );
}
