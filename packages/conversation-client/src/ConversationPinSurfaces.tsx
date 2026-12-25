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
                // Collapsing is an unpin: the expanded view exists because the pin says so, and
                // leaving the pin behind would make the next render open it again.
                void client
                  .unpin(conversationId, pin.pinId)
                  .then((result) => applyTimeline(result.timeline))
                  .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
                  .finally(() => {
                    const trigger = liveTrigger.current;
                    liveTrigger.current = null;
                    if (trigger !== null && trigger.isConnected) trigger.focus();
                    else scroller.current?.focus();
                  });
              }}
            />
          </div>
        ))}
      {shelf}
    </>
  );
}
