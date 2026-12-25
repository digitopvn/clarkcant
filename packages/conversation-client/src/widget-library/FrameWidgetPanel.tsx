import { useRef, useState, type ReactElement } from "react";

import type { WidgetCatalogEntry } from "@clarkcant/widget-catalog";

import { GatewayError } from "../api.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import type { InstalledPlacement } from "./installed-entries.ts";
import type { PlaceWidget } from "./use-place-widget.ts";

/**
 * The detail of a widget that runs in its own frame, with the one way to put it into the conversation.
 *
 * There is no preview: drawing one would run the package's code in a surface where nothing asked it to run. The
 * widget's own text alternative stands for it, and the action says where it will appear.
 *
 * A widget whose button needs the package's service is handed to Clark, because which capability goes into which
 * button is not declared anywhere: placed without it, the widget could not do its work.
 */
export function FrameWidgetPanel({
  entry,
  placement,
  placing,
  onClose,
}: {
  entry: WidgetCatalogEntry;
  placement: InstalledPlacement | undefined;
  placing: { onPlace: PlaceWidget; onAskClark: (text: string) => void } | undefined;
  onClose: () => void;
}): ReactElement {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<MessageKey | undefined>(undefined);
  // Named once per card view, so a press after a lost answer is the same request and places nothing twice.
  const requestId = useRef(`place_${crypto.randomUUID()}`);

  const add = async (): Promise<void> => {
    if (placement === undefined || placing === undefined || busy) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await placing.onPlace({ widgetId: placement.widgetId, packageId: placement.packageId, requestId: requestId.current });
    } catch (cause) {
      setFailure(failureKey(cause));
    } finally {
      setBusy(false);
    }
  };

  const ask = (): void => {
    if (placement === undefined || placing === undefined) return;
    onClose();
    placing.onAskClark(
      t("widgets.frame.askMessage").replace("{name}", placement.name).replace("{widgetId}", placement.widgetId),
    );
  };

  return (
    <div className="cc-widget-frame-panel" data-widget-frame-panel={entry.cardId}>
      <p className="cc-widget-card-text">{entry.definition.textFallback}</p>
      <p className="cc-card-note">{t("widgets.frame.runsInConversation")}</p>
      {placement === undefined || placing === undefined ? (
        <p className="cc-card-note" data-widget-place="unavailable">
          {t("widgets.frame.unavailable")}
        </p>
      ) : (
        <>
          {placement.mode === "ask-clark" && <p className="cc-card-note">{t("widgets.frame.askNote")}</p>}
          <div className="cc-card-actions">
            {placement.mode === "direct" ? (
              <button
                type="button"
                className="cc-action"
                data-emphasis="primary"
                data-widget-place={entry.cardId}
                disabled={busy}
                onClick={() => void add()}
              >
                {busy ? t("widgets.frame.adding") : t("widgets.frame.add")}
              </button>
            ) : (
              <button type="button" className="cc-action" data-emphasis="primary" data-widget-ask={entry.cardId} onClick={ask}>
                {t("widgets.frame.askClark")}
              </button>
            )}
          </div>
        </>
      )}
      {failure !== undefined && (
        <p className="cc-card-note" role="alert" data-widget-place-failed="true">
          {t(failure)}
        </p>
      )}
    </div>
  );
}

function failureKey(cause: unknown): MessageKey {
  const code = cause instanceof GatewayError ? cause.code : undefined;
  if (code === "WIDGET_NEEDS_INPUT") return "widgets.frame.failedNeedsInput";
  if (code === "WIDGET_CHANGED") return "widgets.frame.failedChanged";
  return "widgets.frame.failed";
}
