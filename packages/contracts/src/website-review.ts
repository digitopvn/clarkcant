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

const UNMARKED: Record<string, string> = {
  chup: "chụp", lai: "lại", anh: "ảnh", hinh: "hình", tam: "tấm", buc: "bức", so: "số", thu: "thứ", dau: "đầu", tien: "tiên", nhat: "nhất",
  cuoi: "cuối", cung: "cùng", bo: "bỏ", di: "đi", nhe: "nhé", gium: "giùm", minh: "mình", khong: "không", lay: "lấy", mot: "một", cai: "cái",
};

/** The same request typed without the Vietnamese marks. Only a sentence that begins with it is read that way. */
function withMarks(text: string): string {
  if (/[^\p{ASCII}]/u.test(text) || !/^chup lai /iu.test(text)) return text;
  return text.toLowerCase().replace(/[a-z]+/gu, (word) => UNMARKED[word] ?? word);
}

function reviewCommand(text: string): string {
  return withMarks(text.trim()).normalize().toLowerCase().trim().replace(/[ \t]+/g, " ")
    .replace(/^(?:(?:hey )?clark,? )?(?:(?:please|hãy|giúp mình|giúp tôi|làm ơn) )?/u, "")
    .replace(/(?:,? (?:please|nhé|nha|nhen|đi|(?:giúp|giùm|hộ)(?: (?:mình|tôi|em))?)){0,3}[.!]?$/u, "");
}

/** Local edits need no image data or capture authority. An omitted shot can still be restored. */
export const websiteShotEditSchema = z.enum(["swap", "omit-first", "omit-second", "undo"]);
export type WebsiteShotEdit = z.infer<typeof websiteShotEditSchema>;
export const websiteEditBindingSchema = z.strictObject({
  version: z.literal(1),
  revision: websiteReviewSchema.shape.revision,
});
export const websiteEditRequestSchema = z.strictObject({
  type: z.literal("apply-website-edit"),
  requestId: z.string().min(1).max(128),
  revision: websiteEditBindingSchema.shape.revision,
  edit: websiteShotEditSchema,
});

/** Only direct commands naming screenshots qualify. Bare Undo and ordinary photos belong to other workflows. */
export function websiteShotEditIntent(text: string): WebsiteShotEdit | "clarify" | undefined {
  const command = reviewCommand(text);
  if (/^(?:(?:swap|switch) (?:the )?(?:two )?screen ?shots|(?:đổi chỗ|đảo thứ tự) (?:hai|2) (?:ảnh|hình) (?:chụp )?màn hình)$/u.test(command)) return "swap";
  if (/^(?:undo (?:the )?screen ?shot edit|hoàn tác chỉnh sửa (?:ảnh|hình) (?:chụp )?màn hình)$/u.test(command)
    || command === "khôi phục danh sách ảnh chụp màn hình trước đó") return "undo";
  const omit = /^(?:(?:omit|remove) (?:the )?(?:(first|second) screen ?shot|screen ?shot (?:number )?#?([12]|one|two))|bỏ (?:ảnh|hình) (?:chụp )?màn hình (?:thứ |số )?#?([12]|một|hai|nhất))$/u.exec(command);
  if (omit) return /^(?:second|two|hai|2)$/u.test(omit[1] ?? omit[2] ?? omit[3]!) ? "omit-second" : "omit-first";
  // A different object or destination (for example screenshots in a README) belongs to the agent.
  const target = /^(?:(?:swap|switch|omit|remove|undo) (?:the )?(?:(?:first|second|third|two) )?screen ?shots?(?: edit)?|(?:đổi chỗ|đảo thứ tự|bỏ|hoàn tác chỉnh sửa) (?:(?:hai|2) )?(?:ảnh|hình) (?:chụp )?màn hình)/u.exec(command);
  if (target) {
    const suffix = command.slice(target[0].length)
      .replace(/^ (?:number |số |thứ )?(?:#?\d+|one|two|three|một|hai|ba|nhất)(?=$|[?.,!;:\s])/u, "");
    if (/^(?:[?.,!;:]?$|[.,!;:]?\n|[.,!;:]? (?:and|or|then|và|hoặc|rồi|hay)(?: |$))/u.test(suffix)) return "clarify";
  }
  return undefined;
}

const sidebarSuffix = /,? (?:without (?:the )?side ?bar|omit (?:the )?side ?bar|(?:bỏ|không lấy|không có) (?:thanh bên|side ?bar))$/u;

/** A dashboard retry refers to the original pair. It never selects a public image or grants capture. */
export function websiteReviewIntent(text: string): ReturnType<typeof websiteRetakeIntent> | { dashboardRetry: true; withoutSidebar?: true } {
  const command = reviewCommand(text);
  const retry = /^(?:retry (?:the )?dashboard screen ?shot|thử lại (?:ảnh|hình)(?: màn hình)? dashboard)/u.exec(command);
  if (retry) {
    if (retry[0] === command) return { dashboardRetry: true };
    return retry[0] === command.replace(sidebarSuffix, "") ? { dashboardRetry: true, withoutSidebar: true } : "clarify";
  }
  if (/^(?:retry (?:the )?|thử lại )dashboard\??$/u.test(command)) return "clarify";
  return numberedRetake(command);
}

export function websiteRetakeIntent(text: string) {
  return numberedRetake(reviewCommand(text));
}

/** Only a complete, single, numbered request can select an image. Never infer a URL or a different crop. */
function numberedRetake(said: string): { index: 0 | 1; withoutSidebar: boolean; chartOnly?: true } | "clarify" | undefined {
  // “The first one”, “tấm đầu tiên” and “the last one” of a pair are its first and its second picture.
  const command = said.replace(/^(?:can|could|would) you (?:please )?(retake .+)\?$/u, "$1")
    .replace(/^redo (?=(?:the )?(?:(?:first|second|last) (?:one|screen ?shot|shot|image|photo|picture)|(?:screen ?shot|shot|image|photo|picture) (?:number )?#?\d))/u, "retake ")
    .replace(/^(retake (?:the )?)last(?= )/u, "$1second").replace(/^(retake (?:the )?(?:first|second)) (?:one|photo)\b/u, "$1 image")
    .replace(/^chụp lại (?:(?:cái )?(?:tấm|bức)|cái)(?: (?:ảnh|hình))?(?= )/u, "chụp lại ảnh")
    .replace(/^(chụp lại (?:ảnh|hình)(?: màn hình)?) đầu(?: tiên)?(?=,| |$)/u, "$1 thứ nhất")
    .replace(/^(chụp lại (?:ảnh|hình)(?: màn hình)?) cuối(?: cùng)?(?=,| |$)/u, "$1 thứ hai");
  if (/^(?:retake(?: the)?|chụp lại)$/u.test(command)) return "clarify";
  if (!/^(?:retake (?:the )?(?:screen ?shot|shot|image|photo|picture|first|second|number|#?\d)|chụp lại (?:ảnh|hình|số|screen ?shot|thứ|#?\d))/u.test(command)) return;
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
