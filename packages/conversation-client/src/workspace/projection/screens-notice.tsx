import type { ReactElement } from "react";

import type { ScreenShape } from "@clarkcant/contracts";

import { fillMessage } from "../../i18n/fill-message.ts";
import type { MessageKey } from "../../i18n/messages.ts";
import { useT } from "../../i18n/locale-context.tsx";
import type { Screens } from "./use-screens.ts";

const nameOf = (shape: ScreenShape, t: (key: MessageKey) => string): string => t(`screens.name.${shape}`);

/**
 * Which screen the person is talking to, when that is in question: asked before a microphone opens while another screen
 * has it, and said on the screen the talk was taken from.
 */
export function ScreensNotice({ screens, conversationId, onOpenConversation, onFailed }: {
  screens: Screens;
  conversationId: string | undefined;
  onOpenConversation?: ((conversationId: string) => void) | undefined;
  onFailed: (reason: string) => void;
}): ReactElement | null {
  const t = useT();
  const { asking, movedTo, taking } = screens;
  if (asking === undefined && movedTo === undefined) return null;
  const where = nameOf(asking?.shape ?? movedTo ?? "desktop", t);
  const there = asking?.conversationId ?? undefined;
  const apart = there !== undefined && there !== conversationId && onOpenConversation !== undefined;
  return (
    <section className="cc-screens-notice" role="status" data-over-dialogs data-screens-notice={asking === undefined ? "moved" : "asking"}>
      <p>{fillMessage(t(asking === undefined ? "screens.moved" : apart ? "screens.askApart" : "screens.ask"), { screen: where })}</p>
      <div className="cc-card-actions">
        {apart && (
          <button type="button" className="cc-action" data-screens-open="true" onClick={() => onOpenConversation(there)}>
            {t("screens.openThat")}
          </button>
        )}
        <button
          type="button"
          className="cc-action"
          data-emphasis={apart ? undefined : "primary"}
          data-screens-here="true"
          disabled={taking}
          onClick={() => {
            screens.goOnHere().then(
              (failed) => failed === undefined || onFailed(failed),
              () => onFailed(t("screens.failed")),
            );
          }}
        >
          {t(taking ? "screens.taking" : "screens.here")}
        </button>
        <button type="button" className="cc-action" data-screens-stay="true" disabled={taking} onClick={screens.stayThere}>
          {t(asking === undefined ? "screens.dismiss" : "screens.stay")}
        </button>
      </div>
    </section>
  );
}
