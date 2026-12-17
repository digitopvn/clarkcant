import { z } from "zod";

import { conversationIdSchema, digestSchema, taskIdSchema } from "./primitives.ts";

const shot = z.strictObject({ slot: z.enum(["overview", "section"]), digest: digestSchema });

/** A client observation, never a grant. The host must match both shots to one live result. */
export const websiteReviewSchema = z.strictObject({
  version: z.literal(1),
  taskId: taskIdSchema,
  cardId: z.string().min(1).max(128),
  conversationId: conversationIdSchema,
  revision: z.string().min(1).max(128),
  shots: z.tuple([shot, shot]).refine(([a, b]) => a.slot !== b.slot && a.digest !== b.digest),
});
export type WebsiteReview = z.infer<typeof websiteReviewSchema>;

function reviewCommand(text: string): string {
  return text.normalize().toLowerCase().trim().replace(/[ \t]+/g, " ")
    .replace(/^(?:(?:hey )?clark,? )?(?:(?:please|hãy|giúp mình|giúp tôi|làm ơn) )?/u, "")
    .replace(/(?: please| nhé| nha| giúp mình| giúp tôi)?[.!]?$/u, "");
}

/** A dashboard retry refers to the original pair. It never selects a public image or grants capture. */
export function websiteReviewIntent(text: string): ReturnType<typeof websiteRetakeIntent> | { dashboardRetry: true } {
  const command = reviewCommand(text);
  const retry = /^(?:retry (?:the )?dashboard screen ?shot|thử lại (?:ảnh|hình)(?: màn hình)? dashboard)/u.exec(command);
  if (retry) return retry[0] === command ? { dashboardRetry: true } : "clarify";
  if (/^(?:retry (?:the )?|thử lại )dashboard\??$/u.test(command)) return "clarify";
  return numberedRetake(command);
}

export function websiteRetakeIntent(text: string) {
  return numberedRetake(reviewCommand(text));
}

/** Only a complete, single, numbered request can select an image. Never infer a URL or a different crop. */
function numberedRetake(command: string): { index: 0 | 1; withoutSidebar: boolean; chartOnly?: true } | "clarify" | undefined {
  if (/^(?:retake(?: the)?|chụp lại)$/u.test(command)) return "clarify";
  if (!/^(?:retake (?:the )?(?:screen ?shot|shot|image|photo|picture|first|second|number|#?\d)|chụp lại (?:ảnh|hình|số|screen ?shot|thứ|#?\d))/u.test(command)) return;
  const sidebarSuffix = /,? (?:without (?:the )?side ?bar|omit (?:the )?side ?bar|bỏ (?:thanh bên|sidebar)|không lấy (?:thanh bên|sidebar))$/u;
  const beforeSidebar = command.replace(sidebarSuffix, "");
  const request = beforeSidebar.replace(/,? (?:(?:only|just) the chart|(?:the )?chart only|chỉ lấy biểu đồ)$/u, "");
  const match = /^(?:retake (?:the )?(?:screen ?shot |shot |image |picture )?(?:number )?#?([12]|one|two)|retake (?:the )?(first|second) (?:screen ?shot|shot|image|picture)|chụp lại (?:(?:ảnh|hình)(?: màn hình)? |screen ?shot )?(?:thứ |số )?#?([12]|một|hai|nhất))$/u.exec(request);
  if (!match) return "clarify";
  const ordinal = match[1] ?? match[2] ?? match[3]!;
  return {
    index: /^(?:2|two|second|hai)$/.test(ordinal) ? 1 : 0,
    withoutSidebar: command !== beforeSidebar,
    ...(beforeSidebar !== request ? { chartOnly: true as const } : {}),
  };
}
