import type { ReactElement, RefObject } from "react";

import type { AttachmentRef } from "@clarkcant/contracts";

import type { GatewayClient, Timeline } from "./api.ts";
import { AwayOnCanvas, type DrawnOnCanvas } from "./canvas/chat-surface.tsx";
import { LiveSlot } from "./canvas/live-surfaces.tsx";
import { useT } from "./i18n/locale-context.tsx";

export interface ConversationPinSurfacesProps {
  client: GatewayClient;
  conversationId: string | undefined;
  pins: Timeline["pins"];
  instanceById: Map<string, Timeline["instances"][number]>;
  liveRefresh: number;
  applyTimeline: (timeline: Timeline) => void;
  setError: (message: string | undefined) => void;
  liveTrigger: RefObject<HTMLElement | null>;
  scroller: RefObject<HTMLDivElement | null>;
  /** A widget attached a finalized file: it goes into the composer as a chip the person may send or remove. */
  onAttachArtifact?: (attachment: AttachmentRef) => void;
  /** The canvas lies over the conversation: an Escape pressed there is not meant for a view that cannot be seen. */
  covered?: boolean;
  /** The canvas, and the widgets it is running, while it stands beside the conversation: a pin whose widget is there says so. */
  canvas?: (DrawnOnCanvas & { running: readonly string[]; bringBack: (instanceId: string) => void }) | undefined;
}

/**
 * What a pin is called on the shelf: the name the widget was given, never its definition id.
 *
 * A composed surface and most views carry a `title`; an action button carries a `label`. The id is kept on the element
 * for tooling and tests, not shown, because a person pinned "Bảng có liên kết", not `canvas.overview@1`.
 */
export function pinLabel(props: Record<string, unknown> | undefined): string | undefined {
  for (const key of ["title", "label"]) {
    const value = props?.[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

/**
 * The pins this tab opened from the shelf, so closing one puts it back there. A view opened from a card pins itself only
 * to be shown, and closing that one unpins as it always did. Kept for the tab, so a reload does not lose the person's pin.
 */
const FROM_SHELF_KEY = "cc-pins-from-shelf";
function fromShelf(): Set<string> {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(FROM_SHELF_KEY) ?? "[]");
    return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}
function keepFromShelf(pinId: string, kept: boolean): void {
  const ids = fromShelf();
  if (kept) ids.add(pinId);
  else ids.delete(pinId);
  try {
    sessionStorage.setItem(FROM_SHELF_KEY, JSON.stringify([...ids].slice(-32)));
  } catch {
    // Storage refused: closing unpins, which is what closing did before the shelf could open a view.
  }
}

/**
 * The pinned widgets: the expanded live view of whichever instance is pinned that way, and the
 * shelf of every other pin.
 *
 * The expanded view is the only place a composed surface can be acted on — the copy in the
 * transcript is history, and mounting a second live instance beside it would be two owners for
 * one logical widget.
 */
export function ConversationPinSurfaces({
  client,
  conversationId,
  pins,
  instanceById,
  liveRefresh,
  applyTimeline,
  setError,
  liveTrigger,
  scroller,
  onAttachArtifact,
  covered = false,
  canvas,
}: ConversationPinSurfacesProps): ReactElement {
  const t = useT();
  const shelf =
    pins.length === 0 ? null : (
      <div className="cc-pins" data-pin-shelf="true">
        {pins.map((pin) => {
          const instance = instanceById.get(pin.instanceId);
          return (
            <span
              key={pin.pinId}
              className="cc-pin"
              data-pin-id={pin.pinId}
              data-pin-definition={instance?.definitionId}
              data-refresh-policy={pin.refreshPolicy}
            >
              <span>{pinLabel(instance?.props) ?? t("widgets.pins.untitled")}</span>
              {pin.displayMode === "expanded" || instance === undefined ? null : (
                <button
                  type="button"
                  aria-label={`${t("widgets.pins.expand")}: ${pinLabel(instance.props) ?? t("widgets.pins.untitled")}`}
                  title={t("widgets.pins.expand")}
                  data-expand-pin={pin.pinId}
                  onClick={(event) => {
                    if (conversationId === undefined) return;
                    liveTrigger.current = event.currentTarget;
                    keepFromShelf(pin.pinId, true);
                    void client
                      .setPinDisplayMode(conversationId, pin.pinId, "expanded")
                      .then((result) => applyTimeline(result.timeline))
                      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
                  }}
                >
                  ⤢
                </button>
              )}
              <button
                aria-label={t("widgets.pins.unpin")}
                data-unpin={pin.pinId}
                onClick={() => {
                  if (conversationId === undefined) return;
                  void client
                    .unpin(conversationId, pin.pinId)
                    .then((result) => applyTimeline(result.timeline))
                    .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
                }}
              >
                ×
              </button>
            </span>
          );
        })}
      </div>
    );

  return (
    <>
      {conversationId !== undefined &&
        pins
          .filter((pin) => pin.displayMode === "expanded" && instanceById.get(pin.instanceId) !== undefined)
          .map((pin) => (
          <div key={`live-${pin.pinId}`} className="cc-pin-expanded" data-pin-live={pin.pinId} data-away={canvas?.running.includes(pin.instanceId) === true ? "true" : undefined}>
            {canvas?.running.includes(pin.instanceId) === true && <AwayOnCanvas instanceId={pin.instanceId} canvas={canvas} />}
            <LiveSlot
              view="chat"
              client={client}
              conversationId={conversationId}
              instanceId={pin.instanceId}
              pinId={pin.pinId}
              refreshPolicy={pin.refreshPolicy}
              refreshSignal={liveRefresh}
              knownRevision={instanceById.get(pin.instanceId)?.revision}
              title={typeof instanceById.get(pin.instanceId)?.props.title === "string" ? String(instanceById.get(pin.instanceId)?.props.title) : undefined}
              onTimeline={applyTimeline}
              {...(onAttachArtifact === undefined ? {} : { onAttachArtifact })}
              onClose={() => {
                if (covered) return;
                // The canvas takes the widget over before this view of it goes, so it goes on instead of starting again.
                canvas?.bringBack(pin.instanceId);
                // A view opened from the shelf goes back there. Any other expanded pin exists only because its view does,
                // and leaving it behind would make the next render open it again.
                const shelved = fromShelf().has(pin.pinId);
                keepFromShelf(pin.pinId, false);
                void (shelved
                  ? client.setPinDisplayMode(conversationId, pin.pinId, "compact")
                  : client.unpin(conversationId, pin.pinId))
                  .then((result) => applyTimeline(result.timeline))
                  .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
                  // After the shelf has been drawn again, so the pin's Expand button is there to take focus.
                  .finally(() => requestAnimationFrame(() => {
                    const trigger = liveTrigger.current;
                    liveTrigger.current = null;
                    // The pin's own Expand button is where the view went, so focus goes there when nothing opened it.
                    const shelf = document.querySelector<HTMLElement>(`[data-expand-pin="${CSS.escape(pin.pinId)}"]`);
                    if (trigger !== null && trigger.isConnected) trigger.focus();
                    else if (shelf !== null) shelf.focus();
                    else scroller.current?.focus();
                  }));
              }}
            />
          </div>
        ))}
      {shelf}
    </>
  );
}
