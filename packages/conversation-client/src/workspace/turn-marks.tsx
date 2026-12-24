import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";

import type { TurnTargetReason } from "@clarkcant/contracts";

import { visibleBounds } from "../canvas/semantic-bounds.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { partsAt } from "../lens/lens-areas.ts";
import type { TurnMarks } from "./turn-screen.ts";

/**
 * What Clark took a sentence to mean, shown on the thing itself, with why.
 *
 * When Clark has to ask which one, each of them has a number to press, and pressing it is the same as saying it: it goes
 * out as an ordinary message. The marks are drawn over the page and belong to nothing on it, so they are never in a
 * picture of the canvas and never something a sentence can point at.
 */

/** Long enough to see what was meant, and gone before the next thing is done. */
const SHOWN_MS = 6_000;
/** As long as Clark waits for an answer. */
const ASKED_MS = 120_000;
const FOLLOW_MS = 100;

export interface TurnMarksStore {
  show: (marks: TurnMarks) => void;
  get: () => TurnMarks | undefined;
  subscribe: (changed: () => void) => () => void;
}

export function createTurnMarks(): TurnMarksStore {
  let marks: TurnMarks | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = new Set<() => void>();
  const set = (next: TurnMarks | undefined): void => {
    marks = next;
    for (const changed of heard) changed();
  };
  return {
    show(next) {
      clearTimeout(timer);
      if (next.state === "none" || next.targets.length === 0) return set(undefined);
      set(next);
      timer = setTimeout(set, next.state === "asking" ? ASKED_MS : SHOWN_MS, undefined);
    },
    get: () => marks,
    subscribe(changed) {
      heard.add(changed);
      return () => void heard.delete(changed);
    },
  };
}

const WHY: Readonly<Record<TurnTargetReason, MessageKey>> = {
  named: "turn.why.named",
  numbered: "turn.why.numbered",
  pressed: "turn.why.pressed",
  pinned: "turn.why.pinned",
  selected: "turn.why.selected",
  open: "turn.why.open",
  place: "turn.why.place",
  before: "turn.why.before",
  answered: "turn.why.answered",
};

interface Box {
  ref: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where the marked things are now, followed while they move. One that is not in view has no box. */
function useBoxes(marks: TurnMarks | undefined, root: () => Element | null): Box[] {
  const [boxes, setBoxes] = useState<Box[]>([]);
  const find = useRef(root);
  find.current = root;
  useEffect(() => {
    if (marks === undefined) return setBoxes([]);
    const wanted = new Set<string>(marks.targets.map((target) => target.ref));
    let last = "";
    const follow = (): void => {
      const at = find.current();
      const next = (at === null ? [] : [...visibleBounds(at).filter(({ ref }) => wanted.has(ref)), ...partsAt(at, wanted)]).map(({ ref, rect }) => ({ ref, left: Math.round(rect.x), top: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }));
      const key = JSON.stringify(next);
      if (key === last) return;
      last = key;
      setBoxes(next);
    };
    follow();
    const timer = setInterval(follow, FOLLOW_MS);
    return () => clearInterval(timer);
  }, [marks]);
  return boxes;
}

export function TurnMarksView({ store, root, onChoose }: { store: TurnMarksStore; root: () => Element | null; onChoose: (number: number) => void }): ReactElement {
  const t = useT();
  const marks = useSyncExternalStore(store.subscribe, store.get);
  const boxes = useBoxes(marks, root);
  const asking = marks?.state === "asking";
  const said =
    marks?.state === "found"
      ? marks.targets.map((target) => fillMessage(t("turn.meant"), { name: target.label === "" ? t("turn.unnamed") : target.label, why: t(WHY[target.why]) })).join(" ")
      : "";
  return (
    <div className="cc-turn-marks" data-canvas-chrome="targets" data-turn-marks={marks?.state ?? "none"}>
      <p role="status">{said}</p>
      {marks?.targets.map((target, index) => {
        const box = boxes.find((entry) => entry.ref === target.ref);
        if (box === undefined) return null;
        const { ref, ...place } = box;
        const name = target.label === "" ? t("turn.unnamed") : target.label;
        return (
          <div key={ref} className="cc-turn-mark" data-turn-target={ref} data-why={target.why} style={place}>
            {asking ? (
              <button type="button" className="cc-turn-choice" aria-label={fillMessage(t("turn.choose"), { number: String(index + 1), name })} onClick={() => onChoose(index + 1)}>
                {index + 1}
              </button>
            ) : (
              <span aria-hidden="true">{t(WHY[target.why])}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
