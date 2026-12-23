import { useCallback, useSyncExternalStore, type ReactElement } from "react";

import { useT } from "../i18n/locale-context.tsx";
import { SignIcon } from "./canvas-icons.tsx";
import type { Canvas } from "./use-canvas.ts";

/**
 * The canvas in the header, from the first time something was put on it.
 *
 * Until then a mark there would offer an empty room to a person who never asked for one; the canvas is then opened by a
 * result's own button, by its shortcut, or by asking.
 */
export function CanvasMark({ canvas }: { canvas: Canvas }): ReactElement | null {
  const t = useT();
  if (canvas.known === 0 && !canvas.open) return null;
  const label = t(canvas.open ? "canvas.tools.close" : "canvas.do.openCanvas");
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
      <SignIcon sign="map" size={15} />
    </button>
  );
}

/** The way to the canvas from the Orb. The window grows first, so it goes the way every other command does. */
export function OrbCanvasButton({ onClick }: { onClick: () => void }): ReactElement {
  const t = useT();
  return (
    <button type="button" className="cc-icon-btn" aria-label={t("canvas.do.openCanvas")} title={t("canvas.do.openCanvas")} data-desktop-canvas="true" onClick={onClick}>
      <SignIcon sign="map" size={15} />
    </button>
  );
}

/** Beside a result in the conversation. */
export function PutOnCanvas({ canvas, instanceId }: { canvas: Canvas; instanceId: string }): ReactElement {
  const t = useT();
  const { controller, put } = canvas;
  const there = useSyncExternalStore(
    controller.subscribe,
    useCallback(() => controller.holds(instanceId), [controller, instanceId]),
  );
  return (
    <button type="button" className="cc-action" style={{ marginTop: "var(--cc-space-xs)" }} data-put-on-canvas={instanceId} onClick={() => put(instanceId)}>
      {t(there ? "canvas.put.show" : "canvas.put.label")}
    </button>
  );
}
