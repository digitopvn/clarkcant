import { useState, type ReactElement } from "react";

import type { Timeline } from "../api.ts";
import { useT } from "../i18n/locale-context.tsx";
import { SignIcon } from "./canvas-icons.tsx";
import { isReply, readReply, resultIn, type CanvasResult } from "./canvas-results.ts";
import { firstWords } from "./item-names.ts";

/** Cards a reply cannot go on without. They are answered in the conversation, where the whole of them is. */
const ASKS = new Set(["approval-card", "question-card", "credential-card", "connection-card", "form-card", "project-picker-card", "reconnect-card"]);

type Message = Timeline["messages"][number];

/** Emphasis is written around words, so the same character inside one, as in "edit_view" or "2*3", is part of it. */
const EMPHASIS = /(?<![\p{L}\p{N}])(\*{1,3}|_{1,3})(?=\S)((?:(?!\1).)*?\S)\1(?![\p{L}\p{N}])/gu;

/** The start of what a reply says, without the marks its words are written with. */
export function replyWords(message: Message): string {
  const text = message.blocks.find((block) => block.type === "text" && typeof block.content === "string");
  // Code is set aside while the marks come off, so a name such as "__init__" stays as written.
  const code: string[] = [];
  const marked = String(text?.content ?? "")
    .replace(/`+([^`]*)`+/g, (_, inside: string) => `\uE000${String(code.push(inside) - 1)}\uE000`)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:(?:#{1,6}|>|[*+])[ \t]+)+/gm, "")
    .replace(EMPHASIS, "$2")
    .replace(EMPHASIS, "$2");
  return firstWords(marked.replace(/\uE000(\d+)\uE000/g, (_, index: string) => code[Number(index)] ?? ""), 140);
}

/**
 * What Clark answered while the canvas is over the conversation, in one line.
 *
 * It says that something arrived and offers the way to it. It moves nothing, takes no focus, and stays until it is
 * dismissed or the next reply takes its place.
 */
export function CanvasReply({ messages, conversationId, replying, onOpenChat, onAdd }: {
  messages: readonly Message[];
  conversationId: string | undefined;
  replying: boolean;
  onOpenChat: () => void;
  onAdd: (result: CanvasResult) => void;
}): ReactElement | null {
  const t = useT();
  const newest = messages.findLast(isReply);
  /** What was there when the canvas was opened is not news. */
  const [seen] = useState(() => readReply(messages, replying));
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);
  const fresh = newest !== undefined && newest.messageId !== seen && newest.messageId !== dismissed ? newest : undefined;
  const asks = fresh?.blocks.some((block) => typeof block.type === "string" && ASKS.has(block.type)) === true;
  const result = fresh === undefined || conversationId === undefined ? undefined : resultIn(fresh, conversationId);
  const words = fresh === undefined ? "" : replyWords(fresh);
  return (
    <div className="cc-canvas-reply-place" role="status" data-canvas-chrome="reply">
      {replying ? (
        <p className="cc-canvas-reply" data-canvas-reply="writing">
          <span className="cc-canvas-reply-words">{t("canvas.reply.writing")}</span>
        </p>
      ) : (
        fresh !== undefined && (
          <div className="cc-canvas-reply" data-canvas-reply="new" data-tone={asks ? "warning" : undefined}>
            <span className="cc-canvas-reply-words">{asks ? t("canvas.reply.needsYou") : words === "" ? t("canvas.reply.done") : words}</span>
            {result !== undefined && !asks && (
              <button
                type="button"
                className="cc-action"
                onClick={() => {
                  onAdd(result);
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
