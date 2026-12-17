import type { PhotoEditIntent } from "@clarkcant/contracts";

/** Only a whole, single local edit qualifies. Never salvage a prefix of a mixed request. */
export function photoEditIntent(text: string): PhotoEditIntent {
  const command = text.normalize("NFC").toLowerCase().trim().replace(/[ \t]+/gu, " ")
    .replace(/^(?:(?:hey )?clark,? )?(?:(?:please|hãy|làm ơn) )?/u, "")
    .replace(/(?: please| nhé| nha)?[.!]?$/u, "");

  if (/^(?:undo|hoàn tác)$/u.test(command)) return { kind: "undo" };
  if (/^(?:redo|làm lại)$/u.test(command)) return { kind: "redo" };
  if (/^(?:show (?:the )?original(?: photo| image)?|xem (?:ảnh|hình|bản) gốc)$/u.test(command)) return { kind: "before" };
  if (/^(?:show edits|show (?:the )?edited(?: photo| image)?|xem bản sửa|xem (?:ảnh|hình|bản) đã chỉnh(?: sửa)?)$/u.test(command)) return { kind: "after" };

  if (/^(?:brighten (?:this|the) (?:photo|image)|(?:make (?:it|this photo|this image) )?brighter|làm sáng (?:ảnh|hình)(?: này)?)$/u.test(command)) {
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
