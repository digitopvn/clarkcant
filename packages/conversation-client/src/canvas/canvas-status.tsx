import { useEffect, useRef, type ReactElement } from "react";

import { useT } from "../i18n/locale-context.tsx";
import type { CanvasController } from "./canvas-controller.ts";
import { SignIcon } from "./canvas-icons.tsx";
import type { CanvasState } from "./canvas-state.ts";

const SHOWN_MS = { said: 5_000, undoable: 10_000 } as const;

/**
 * One line for what the canvas just did, and one for what stands in the way of it.
 *
 * The first is also what a screen reader hears, so everything that can be seen to happen is said once, briefly. The
 * second stays for as long as it is true: edits that wait for the node, and edits a person has to look at.
 */
export function CanvasStatus({ state, controller }: { state: CanvasState; controller: CanvasController }): ReactElement {
  const t = useT();
  const line = useRef<HTMLDivElement>(null);
  const { said, store } = state;
  const count = said?.count;
  const undoable = said?.undoable === true;
  const failed = said?.failed === true;
  useEffect(() => {
    if (count === undefined || failed) return;
    const hide = (): void => {
      // Not from under a hand on its way to Undo.
      if (line.current?.matches(":hover, :focus-within") === true) timer = setTimeout(hide, 1_000);
      else controller.quiet();
    };
    let timer = setTimeout(hide, undoable ? SHOWN_MS.undoable : SHOWN_MS.said);
    return () => clearTimeout(timer);
  }, [controller, count, failed, undoable]);

  const review = (store?.scene?.conflicts.length ?? 0) + (store?.refused.length ?? 0);
  const waiting = store?.unsent ?? 0;
  const problem =
    store?.status === "offline"
      ? waiting === 0
        ? t("canvas.status.offline")
        : t("canvas.status.waiting").replace("{count}", String(waiting))
      : store?.status === "refused"
        ? t("canvas.problem.refused")
        : undefined;
  const unreadable = store?.unreadableItemIds.length ?? 0;
  return (
    <div className="cc-canvas-status" data-canvas-chrome="status">
      {problem !== undefined && (
        <p className="cc-canvas-line" data-tone="warning" data-canvas-problem={store?.status}>
          <span>{problem}</span>
          <button type="button" className="cc-action" onClick={() => controller.refresh()}>
            {t("canvas.status.again")}
          </button>
        </p>
      )}
      {unreadable > 0 && <p className="cc-canvas-line">{t("canvas.status.unreadable").replace("{count}", String(unreadable))}</p>}
      {review > 0 && (
        <button type="button" className="cc-canvas-line" data-tone="warning" data-canvas-review="true" onClick={() => controller.setSheet("review")}>
          <SignIcon sign="warn" />
          <span>{t("canvas.status.review").replace("{count}", String(review))}</span>
        </button>
      )}
      <div ref={line} role="status" aria-live="polite">
        {said !== undefined && (
          // Drawn again for every sentence: the same words twice are two things that happened.
          <p key={said.count} className="cc-canvas-line" data-canvas-said="true" data-tone={said.failed ? "warning" : undefined}>
            <span>{said.text}</span>
            {said.undoable && state.undoable && (
              <button type="button" className="cc-action" data-canvas-undo="true" onClick={() => controller.undo()}>
                {t("canvas.do.undo")}
              </button>
            )}
          </p>
        )}
      </div>
    </div>
  );
}
