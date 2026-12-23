import { useRef, useState, type ReactElement } from "react";

import type { Timeline } from "../api.ts";
import { useT } from "../i18n/locale-context.tsx";
import { firstWords } from "./item-names.ts";
import { SignIcon } from "./canvas-icons.tsx";

/** Cards a reply cannot go on without. They are answered in the conversation, where the whole of them is. */
const ASKS = new Set(["approval-card", "question-card", "credential-card", "connection-card", "form-card", "project-picker-card", "reconnect-card"]);

type Message = Timeline["messages"][number];

function newestReply(messages: readonly Message[]): Message | undefined {
  return messages.findLast((message) => message.role === "assistant" && message.hostWritten === undefined);
}

/** The start of what a reply says, without the marks its words are written with. */
export function replyWords(message: Message): string {
  const text = message.blocks.find((block) => block.type === "text" && typeof block.content === "string");
  return firstWords(String(text?.content ?? "").replace(/[*_`#>]+/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"), 140);
}

/** The newest widget a message shows. */
export function widgetIn(message: Message): string | undefined {
  for (const block of message.blocks.toReversed()) {
    const instanceId = (block.snapshot as { instanceId?: unknown } | undefined)?.instanceId;
    if (typeof instanceId === "string") return instanceId;
  }
  return undefined;
}

/**
 * What Clark answered while the canvas is over the conversation, in one line.
 *
 * It says that something arrived and offers the way to it. It moves nothing, takes no focus, and stays until it is
 * dismissed or the next reply takes its place.
 */
export function CanvasReply({ messages, replying, onOpenChat, onAdd }: {
  messages: readonly Message[];
  replying: boolean;
  onOpenChat: () => void;
  onAdd: (instanceId: string) => void;
}): ReactElement | null {
  const t = useT();
  const newest = newestReply(messages);
  /** What was there when the canvas was opened is not news. */
  const seen = useRef(newest?.messageId);
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);
  const fresh = newest !== undefined && newest.messageId !== seen.current && newest.messageId !== dismissed ? newest : undefined;
  const asks = fresh?.blocks.some((block) => typeof block.type === "string" && ASKS.has(block.type)) === true;
  const widget = fresh === undefined ? undefined : widgetIn(fresh);
  const words = fresh === undefined ? "" : replyWords(fresh);
  return (
    <div className="cc-canvas-reply-place" role="status">
      {replying ? (
        <p className="cc-canvas-reply" data-canvas-reply="writing">
          <span className="cc-canvas-reply-words">{t("canvas.reply.writing")}</span>
        </p>
      ) : (
        fresh !== undefined && (
          <div className="cc-canvas-reply" data-canvas-reply="new" data-tone={asks ? "warning" : undefined}>
            <span className="cc-canvas-reply-words">{asks ? t("canvas.reply.needsYou") : words === "" ? t("canvas.reply.done") : words}</span>
            {widget !== undefined && !asks && (
              <button
                type="button"
                className="cc-action"
                onClick={() => {
                  onAdd(widget);
                  setDismissed(fresh.messageId);
                }}
              >
                {t("canvas.put.label")}
              </button>
            )}
            <button type="button" className="cc-action" onClick={onOpenChat}>
              {t("canvas.reply.openChat")}
            </button>
            <button type="button" className="cc-canvas-knob" aria-label={t("canvas.reply.dismiss")} title={t("canvas.reply.dismiss")} onClick={() => setDismissed(fresh.messageId)}>
              <SignIcon sign="close" size={14} />
            </button>
          </div>
        )
      )}
    </div>
  );
}
