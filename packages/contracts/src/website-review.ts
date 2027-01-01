import { z } from "zod";

import { conversationIdSchema, digestSchema, taskIdSchema } from "./primitives.ts";

/** How many pictures one request can end in: the homepage, one more public page and a dashboard. */
export const MAX_WEBSITE_SHOTS = 3;
/** What a picture shows: the homepage, one more public page, or the page behind the person's own sign-in. */
export const websiteShotSlotSchema = z.enum(["overview", "section", "dashboard"]);

const publicShot = z.strictObject({ slot: websiteShotSlotSchema.exclude(["dashboard"]), digest: digestSchema });
/** Taken by the person behind their own sign-in. It only holds its place in the count: nothing here vouches for it. */
const dashboardShot = z.strictObject({ slot: websiteShotSlotSchema.extract(["dashboard"]) });

/** A client observation, never a grant. The host must match every public shot to one live result. */
export const websiteReviewSchema = z.strictObject({
  version: z.literal(1),
  taskId: taskIdSchema,
  cardId: z.string().min(1).max(128),
  conversationId: conversationIdSchema,
  revision: z.string().min(1).max(128),
  /** The pictures that are chosen now, in the order they are shown in. */
  shots: z.array(z.union([publicShot, dashboardShot])).min(1).max(MAX_WEBSITE_SHOTS).refine((shots) => {
    const digests = shots.flatMap((shot) => "digest" in shot ? [shot.digest] : []);
    return digests.length > 0 && new Set(shots.map(({ slot }) => slot)).size === shots.length && new Set(digests).size === digests.length;
  }),
});
export type WebsiteReview = z.infer<typeof websiteReviewSchema>;

const UNMARKED: Record<string, string> = {
  chup: "chụp", lai: "lại", anh: "ảnh", hinh: "hình", tam: "tấm", buc: "bức", so: "số", thu: "thứ", dau: "đầu", tien: "tiên", nhat: "nhất",
  cuoi: "cuối", cung: "cùng", bo: "bỏ", lay: "lấy", them: "thêm", xoa: "xoá", vua: "vừa", chu: "chủ", gia: "giá", huong: "hướng", dan: "dẫn", di: "đi", nhe: "nhé", gium: "giùm", minh: "mình", khong: "không", mot: "một", cai: "cái",
  bon: "bốn", va: "và", voi: "với",
};

/** The same request typed without the Vietnamese marks. Only a sentence that begins with it is read that way. */
function withMarks(text: string): string {
  if (/[^\p{ASCII}]/u.test(text) || !/^(?:chup lai|doi cho|dao thu tu|(?:bo|xoa|lay lai|them lai) (?:anh|hinh|tam|buc)) /iu.test(text)) return text;
  return text.toLowerCase().replace(/^doi cho/u, "đổi chỗ").replace(/^dao thu tu/u, "đảo thứ tự")
    .replace(/(?<!\p{L})[a-z]+(?!\p{L})/gu, (word) => UNMARKED[word] ?? word);
}

function reviewCommand(text: string): string {
  return withMarks(text.trim()).normalize().toLowerCase().trim().replace(/[ \t]+/g, " ")
    .replace(/^(?:(?:hey )?clark,? )?(?:(?:please|hãy|giúp mình|giúp tôi|giúp tui|làm ơn) )?/u, "")
    .replace(/(?:,? (?:please|nhé|nha|nhen|đi|(?:giúp|giùm|hộ)(?: (?:mình|tôi|tui|em))?)){0,3}[.!]?$/u, "");
}

/** A picture, by its number counted from 1 as it is shown, or by the page it shows. */
const positionSchema = z.int().min(1).max(9);
const shotRefSchema = z.union([positionSchema, z.enum(["home", "guide", "pricing", "dashboard"])]);
export type WebsiteShotRef = z.infer<typeof shotRefSchema>;
/** Local edits need no image data or capture authority. An omitted shot can still be restored. */
export const websiteShotEditSchema = z.union([
  z.strictObject({ swap: z.tuple([shotRefSchema, shotRefSchema]).refine(([one, other]) => one !== other) }),
  z.strictObject({ omit: shotRefSchema }),
  /** Bring back a picture that was left out. */
  z.strictObject({ restore: shotRefSchema }),
  z.literal("undo"),
]);
export type WebsiteShotEdit = z.infer<typeof websiteShotEditSchema>;
/**
 * What came of an edit. `missing`: there is no picture with that number. `last`: it would leave nothing.
 * `nothing`: there is no edit to undo, or no picture left out. `present`: it is there already. `unavailable`: no selection that is in front of the person could take it.
 */
export const websiteEditOutcomeSchema = z.enum(["applied", "missing", "last", "nothing", "present", "unavailable"]);
export type WebsiteEditOutcome = z.infer<typeof websiteEditOutcomeSchema>;
export const websiteEditBindingSchema = z.strictObject({
  version: z.literal(2),
  revision: websiteReviewSchema.shape.revision,
  /** How many pictures are shown, so that “the last one” and “the two pictures” can be told apart. */
  count: z.int().min(1).max(MAX_WEBSITE_SHOTS),
});
export const websiteEditRequestSchema = z.strictObject({
  type: z.literal("apply-website-edit"),
  requestId: z.string().min(1).max(128),
  revision: websiteEditBindingSchema.shape.revision,
  edit: websiteShotEditSchema,
});

const ORDINAL: readonly RegExp[] = [
  /^(?:1|một|nhất|đầu(?: tiên)?|one|first)$/u, /^(?:2|hai|nhì|two|second)$/u, /^(?:3|ba|three|third)$/u, /^(?:4|bốn|tư|four|fourth)$/u,
];
const NUMBER = "(?:[1-9]|một|nhất|đầu(?: tiên)?|hai|nhì|ba|bốn|tư|cuối(?: cùng)?|one|two|three|four|first|second|third|fourth|last)";
const NOUN_VI = "(?:(?:cái )?(?:tấm|bức)(?: (?:ảnh|hình))?|(?:cái )?(?:ảnh|hình)(?: (?:chụp )?màn hình)?|screen ?shot)";
const NOUN_EN = "(?:screen ?shot|shot|image|photo|picture)";
const PAGES: readonly [NonNullable<Extract<WebsiteShotRef, string>>, string][] = [
  ["home", "trang chủ|home ?page|home"], ["guide", "(?:trang )?hướng dẫn|guide(?: page)?"],
  ["pricing", "(?:trang|bảng) giá|pricing(?: page)?|prices(?: page)?"], ["dashboard", "dashboard|bảng điều khiển"],
];
const PAGE = `(?:${PAGES.map(([, words]) => words).join("|")})`;
const ITEM_VI = `${NOUN_VI} (?:(?:(?:thứ|số) )?#?(${NUMBER})|(?:(?:của )?(${PAGE})))`;
const ITEM_EN = `(?:the )?(?:(${NUMBER}|${PAGE}) (?:${NOUN_EN}|one)|${NOUN_EN}s? (?:(?:number )?#?(${NUMBER})|of (?:the )?(${PAGE})))`;
const SWAP_VI = "(?:đổi chỗ|hoán đổi|tráo|đảo chỗ|đảo thứ tự|đổi thứ tự|đổi vị trí|đổi)";
const SWAPS = [
  new RegExp(`^${SWAP_VI} (?:${ITEM_VI}|(?:số )?#?(${NUMBER})) (?:và|với|cho) (?:${ITEM_VI}|(?:(?:thứ|số) )?#?(${NUMBER}))$`, "u"),
  new RegExp(`^(?:swap|switch|exchange) (?:${ITEM_EN}|(?:the )?(?:number )?#?(${NUMBER})) (?:and|with|for) (?:${ITEM_EN}|(?:the )?(?:number )?#?(${NUMBER}))$`, "u"),
];
const PAIRS = [
  new RegExp(`^${SWAP_VI} (?:hai|2|cặp) ${NOUN_VI}(?: (đầu|cuối)(?: tiên| cùng)?| này)?$`, "u"),
  new RegExp(`^(?:swap|switch|exchange) (?:the )?(?:order of )?(?:the )?(?:(first|last) (?:two|2)(?: ${NOUN_EN}s)?|(?:(?:two|2|both) )?${NOUN_EN}s)$`, "u"),
];
const RESTORES = [
  new RegExp(`^(?:lấy lại|thêm lại|khôi phục|đưa lại) ${ITEM_VI}(?: vào(?: bộ ảnh| danh sách)?)?$`, "u"),
  new RegExp(`^(?:restore|bring back|put back|add back) ${ITEM_EN}$`, "u"),
  new RegExp(`^(?:bring|put|add) ${ITEM_EN} back(?: in)?$`, "u"),
];
const OMITS = [
  new RegExp(`^(?:bỏ|bỏ bớt|bỏ đi|xóa|xoá|không lấy|không dùng) ${ITEM_VI}(?: (?:ra|khỏi (?:bộ ảnh|danh sách)))?$`, "u"),
  new RegExp(`^(?:omit|remove|drop|delete|skip|leave out|take out) ${ITEM_EN}(?: out)?$`, "u"),
];

function ref(word: string, count: number): WebsiteShotRef {
  const page = PAGES.find(([, words]) => new RegExp(`^(?:${words})$`, "u").test(word));
  return page ? page[0] : position(word, count);
}

function position(word: string, count: number): number {
  if (/^(?:cuối|last)/u.test(word)) return count;
  const at = ORDINAL.findIndex((form) => form.test(word));
  return at < 0 ? Number(word) : at + 1;
}

/**
 * A change to the selection that is in front of the person. `count` is how many pictures it shows, and is absent when
 * no selection is open: then only words that say “screenshot” are about one. Bare Undo and pictures that go somewhere
 * (“bỏ ảnh 2 vào README”) belong to other workflows.
 */
export function websiteShotEditIntent(text: string, count?: number): WebsiteShotEdit | "clarify" | undefined {
  const command = reviewCommand(text);
  // A sentence that names the tray is about the tray, whatever preview is open beside it.
  if (/(?<!\p{L})(?:khay|tray)(?!\p{L})/u.test(command)) return undefined;
  if (count === undefined && !/screen ?shot|màn hình/u.test(command)) return undefined;
  const shown = count ?? 2;
  const numbers = (patterns: readonly RegExp[]) => {
    for (const pattern of patterns) {
      const found = pattern.exec(command)?.slice(1).filter((word) => word !== undefined);
      if (found?.length) return found.map((word) => ref(word, shown));
    }
    return undefined;
  };
  const swap = numbers(SWAPS);
  if (swap) return swap[0] === swap[1] ? "clarify" : { swap: [swap[0]!, swap[1]!] };
  for (const pattern of PAIRS) {
    const match = pattern.exec(command);
    if (!match) continue;
    const first = match[1] === undefined ? shown === 2 ? 1 : undefined : /^(?:đầu|first)$/u.test(match[1]) ? 1 : Math.max(1, shown - 1);
    return first === undefined ? "clarify" : { swap: [first, first + 1] };
  }
  if (/^(?:undo (?:the )?(?:screen ?shot|picture|image|photo) (?:edit|change)|hoàn tác (?:chỉnh sửa|thay đổi)(?: của)? (?:ảnh|hình|bộ ảnh)(?: (?:chụp )?màn hình)?|(?:put|bring) the (?:last )?picture back|(?:lấy lại|khôi phục) (?:ảnh|hình|tấm) vừa bỏ)$/u.test(command)
    || command === "khôi phục danh sách ảnh chụp màn hình trước đó") return "undo";
  const [restore] = numbers(RESTORES) ?? [];
  if (restore !== undefined) return typeof restore === "number" && restore > 9 ? "clarify" : { restore };
  const [omit] = numbers(OMITS) ?? [];
  if (omit !== undefined) return { omit };
  // A different object or destination (for example screenshots in a README) belongs to the agent.
  const target = (count === undefined
    ? /^(?:(?:swap|switch|omit|remove|undo) (?:the )?(?:(?:first|second|third|two) )?screen ?shots?(?: edit)?|(?:đổi chỗ|đảo thứ tự|bỏ|hoàn tác chỉnh sửa) (?:(?:hai|2) )?(?:ảnh|hình) (?:chụp )?màn hình)/u
    : /^(?:(?:swap|switch|omit|remove|drop|undo) (?:the |a )?(?:(?:first|second|third|two) )?(?:screen ?shot|image|photo|picture)s?(?: edit)?|(?:đổi chỗ|đảo thứ tự|bỏ|hoàn tác chỉnh sửa) (?:(?:một|hai|2) )?(?:ảnh|hình|tấm)(?: (?:chụp )?màn hình)?)/u).exec(command);
  if (target) {
    const suffix = command.slice(target[0].length)
      .replace(/^ (?:number |số |thứ )?(?:#?\d+|one|two|three|một|hai|ba|nhất)(?=$|[?.,!;:\s])/u, "");
    if (/^(?:[?.,!;:]?$|[.,!;:]?\n|[.,!;:]? (?:and|or|then|và|hoặc|rồi|hay)(?: |$))/u.test(suffix)) return "clarify";
  }
  return undefined;
}

const sidebarSuffix = /,? (?:without (?:the )?side ?bar|omit (?:the )?side ?bar|(?:bỏ|không lấy|không có) (?:thanh bên|side ?bar))$/u;

/** A dashboard retry refers to the original pair. It never selects a public image or grants capture. */
export function websiteReviewIntent(text: string, count = 2): ReturnType<typeof websiteRetakeIntent> | { dashboardRetry: true; withoutSidebar?: true } {
  const command = reviewCommand(text);
  const retry = /^(?:retry (?:the )?dashboard screen ?shot|thử lại (?:ảnh|hình)(?: màn hình)? dashboard)/u.exec(command);
  if (retry) {
    if (retry[0] === command) return { dashboardRetry: true };
    return retry[0] === command.replace(sidebarSuffix, "") ? { dashboardRetry: true, withoutSidebar: true } : "clarify";
  }
  if (/^(?:retry (?:the )?|thử lại )dashboard\??$/u.test(command)) return "clarify";
  return numberedRetake(command, count);
}

export function websiteRetakeIntent(text: string, count = 2) {
  return numberedRetake(reviewCommand(text), count);
}

/**
 * Only a complete, single, numbered request can select an image. Never infer a URL or a different crop. The number is
 * the one that was said, so it may name a picture that `count` pictures do not have.
 */
function numberedRetake(said: string, count: number): { index: number; withoutSidebar: boolean; chartOnly?: true } | "clarify" | undefined {
  // “The first one”, “tấm đầu tiên” and “the last one” are the first and the last picture that are shown.
  const command = said.replace(/^(?:can|could|would) you (?:please )?(retake .+)\?$/u, "$1")
    .replace(/^redo (?=(?:the )?(?:(?:first|second|third|last) (?:one|screen ?shot|shot|image|photo|picture)|(?:screen ?shot|shot|image|photo|picture) (?:number )?#?\d))/u, "retake ")
    .replace(/^(retake (?:the )?(?:first|second|third|last)) (?:one|photo)\b/u, "$1 image")
    .replace(/^chụp lại (?:(?:cái )?(?:tấm|bức)|cái)(?: (?:ảnh|hình))?(?= )/u, "chụp lại ảnh")
    .replace(/^(chụp lại (?:ảnh|hình)(?: màn hình)?) đầu(?: tiên)?(?=,| |$)/u, "$1 thứ nhất");
  if (/^(?:retake(?: the)?|chụp lại)$/u.test(command)) return "clarify";
  if (!/^(?:retake (?:the )?(?:screen ?shot|shot|image|photo|picture|first|second|third|last|number|#?\d)|chụp lại (?:ảnh|hình|số|screen ?shot|thứ|#?\d))/u.test(command)) return;
  const beforeSidebar = command.replace(sidebarSuffix, "");
  const request = beforeSidebar.replace(/,? (?:(?:only|just) the chart|(?:the )?chart only|chỉ lấy biểu đồ)$/u, "");
  const match = /^(?:retake (?:the )?(?:screen ?shot |shot |image |photo |picture )?(?:number )?#?([1-9]|one|two|three|four)|retake (?:the )?(first|second|third|fourth|last) (?:screen ?shot|shot|image|picture)|chụp lại (?:(?:ảnh|hình)(?: màn hình)? |screen ?shot )?(?:thứ |số )?#?([1-9]|một|hai|ba|bốn|tư|nhất|nhì|cuối(?: cùng)?))$/u.exec(request);
  if (!match) return "clarify";
  return {
    index: position(match[1] ?? match[2] ?? match[3]!, count) - 1,
    withoutSidebar: command !== beforeSidebar,
    ...(beforeSidebar !== request ? { chartOnly: true as const } : {}),
  };
}
