import { createContext, useCallback, useContext, useSyncExternalStore, type ReactElement } from "react";

import { useT } from "../i18n/locale-context.tsx";
import { SignIcon } from "./canvas-icons.tsx";
import { thingKey, type CanvasResult, type CanvasThing } from "./canvas-results.ts";
import type { Canvas } from "./use-canvas.ts";
import { useScreenShape } from "../workspace/projection/screen-shape.ts";

/** Whether there is anything to go to: something on the canvas, or the canvas itself open. */
const reachable = ({ offered, known, open }: Canvas): boolean => offered && (known > 0 || open);

/**
 * The canvas in the header, from the first time something was put on it, on this screen or another.
 *
 * Until then a mark there would offer an empty room to a person who never asked for one; the canvas is then opened by a
 * result's own button, by its shortcut, or by asking.
 */
export function CanvasMark({ canvas }: { canvas: Canvas }): ReactElement | null {
  const t = useT();
  // On a phone the same place is the list of work, which has something to say before anything is on the canvas.
  const phone = useScreenShape() === "phone";
  if (!reachable(canvas) && !(phone && canvas.offered)) return null;
  const label = t(canvas.open ? "canvas.tools.close" : phone ? "phone.open" : "canvas.do.openCanvas");
  return (
    <button
      type="button"
      className="cc-icon-btn"
      aria-label={label}
      title={label}
      aria-pressed={canvas.open}
      aria-keyshortcuts="Control+\ Meta+\"
      data-canvas-mark="true"
      onClick={() => (canvas.open ? canvas.controller.close() : canvas.controller.open())}
    >
      <SignIcon sign={phone ? "list" : "map"} size={15} />
    </button>
  );
}

/** The way to the canvas from the Orb, offered when the header's is. The window grows first, so it goes the way every other command does. */
export function OrbCanvasButton({ canvas, onClick }: { canvas: Canvas; onClick: () => void }): ReactElement | null {
  const t = useT();
  if (!reachable(canvas)) return null;
  return (
    <button type="button" className="cc-icon-btn" aria-label={t("canvas.do.openCanvas")} title={t("canvas.do.openCanvas")} data-desktop-canvas="true" onClick={onClick}>
      <SignIcon sign="map" size={15} />
    </button>
  );
}

/** What a card in the conversation needs to put itself on the canvas. */
export interface CanvasPut {
  put: (result: CanvasResult) => void;
  subscribe: (listener: () => void) => () => void;
  holds: (thing: CanvasThing) => boolean;
}

const CanvasPutContext = createContext<CanvasPut | undefined>(undefined);

/** Around everything that shows results. Its value is `undefined` where there is no canvas, and then no card offers one. */
export const CanvasPutProvider = CanvasPutContext.Provider;

/** Beside a result in the conversation: put it on the canvas, or go to it there. Draws nothing where there is no canvas. */
export function PutOnCanvas({ result }: { result: CanvasResult | undefined }): ReactElement | null {
  const canvas = useContext(CanvasPutContext);
  return canvas === undefined || result === undefined ? null : <PutButton canvas={canvas} result={result} />;
}

function PutButton({ canvas, result }: { canvas: CanvasPut; result: CanvasResult }): ReactElement {
  const t = useT();
  const key = thingKey(result.thing);
  const { thing } = result;
  const there = useSyncExternalStore(
    canvas.subscribe,
    // The thing is made anew on every render of its card, and its key is what says whether it is another one.
    useCallback(() => canvas.holds(thing), [canvas, key]),
  );
  return (
    <button type="button" className="cc-action" data-put-on-canvas={key} onClick={() => canvas.put(result)}>
      {t(there ? "canvas.put.show" : "canvas.put.label")}
    </button>
  );
}
