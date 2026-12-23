import type { PhotoEditIntent } from "./voice.ts";

const brighten = /^(?:brighten (?:this|the) (?:photo|image)|(?:make (?:it|this photo|this image) )?brighter|làm sáng (?:ảnh|hình)(?: này)?)$/u;
const remove = /^(?:remove (?:the |this )?(?:object|selected object|trash can|bin|blemish)(?: (?:from|in) (?:this|the) (?:photo|image))?|(?:xóa|xoá)(?: bỏ)? (?:vật thể|đồ vật|vết bẩn|thùng rác)(?: này| đã chọn| bên cạnh| bên trái| bên phải)?(?: (?:khỏi|trong) (?:ảnh|hình)(?: này)?)?)$/u;
const namesPhoto = /(?<!\p{L})(?:photo|image|ảnh|hình)(?!\p{L})/u;

/** Only complete commands qualify. A removal request asks for a marked area, never guesses its coordinates. */
export function photoEditIntent(text: string): PhotoEditIntent {
  const command = text.normalize("NFC").toLowerCase().trim().replace(/[ \t]+/gu, " ")
    .replace(/^(?:(?:hey )?clark,? )?(?:(?:please|hãy|làm ơn) )?/u, "")
    .replace(/(?: please| nhé| nha)?[.!]?$/u, "");

  if (/^(?:undo|hoàn tác)$/u.test(command)) return { kind: "undo" };
  if (/^(?:redo|làm lại)$/u.test(command)) return { kind: "redo" };
  if (/^(?:show (?:the )?original(?: photo| image)?|xem (?:ảnh|hình|bản) gốc)$/u.test(command)) return { kind: "before" };
  if (/^(?:show edits|show (?:the )?edited(?: photo| image)?|xem bản sửa|xem (?:ảnh|hình|bản) đã chỉnh(?: sửa)?)$/u.test(command)) return { kind: "after" };

  if (remove.test(command)) return { kind: "select-removal", brighten: false };
  const parts = command.split(/(?:, ?(?:and |và |rồi )?| and | và | rồi )/u);
  if (parts.length === 2 && brighten.test(parts[0]!) && remove.test(parts[1]!)) {
    return { kind: "select-removal", brighten: true };
  }
  if (brighten.test(command)) {
    return { kind: "adjust", field: "brightness", delta: 10 };
  }
  if (/^(?:darken (?:this|the) (?:photo|image)|(?:make (?:it|this photo|this image) )?darker|làm tối (?:ảnh|hình)(?: này)?)$/u.test(command)) {
    return { kind: "adjust", field: "brightness", delta: -10 };
  }
  const adjustment = /^(increase|decrease|reduce) (?:the )?(brightness|contrast)(?: (?:by )?([1-9]\d{0,2}))?$/u.exec(command)
    ?? /^(tăng|giảm) (độ sáng|độ tương phản|tương phản)(?: (?:thêm )?([1-9]\d{0,2}))?$/u.exec(command);
  if (!adjustment) return { kind: "clarify" };
  const [, verb, target, amount] = adjustment;
  const step = Number(amount ?? 10);
  if (step > 100) return { kind: "clarify" };
  return {
    kind: "adjust",
    field: target === "brightness" || target === "độ sáng" ? "brightness" : "contrast",
    delta: verb === "increase" || verb === "tăng" ? step : -step,
  };
}

/**
 * A message typed beside an attached picture, when it is a command to change that picture and nothing else.
 *
 * Spoken into the photo editor, "increase contrast" can only be about the photo. Typed to Clark beside a screenshot it
 * is as likely a request about the thing in it: a page's contrast, a button with a trash can on it. So a typed command
 * has to name the photo itself, and every other sentence reaches Clark.
 */
export function typedPhotoEditIntent(text: string): Extract<PhotoEditIntent, { kind: "adjust" | "select-removal" }> | undefined {
  const intent = photoEditIntent(text);
  if (intent.kind !== "adjust" && intent.kind !== "select-removal") return undefined;
  return namesPhoto.test(text.normalize("NFC").toLowerCase()) ? intent : undefined;
}
