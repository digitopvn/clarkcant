import { PHOTO_LEVEL_LIMIT, type PhotoEdit, type PhotoLevel } from "@clarkcant/contracts";

import { fillMessage } from "./i18n/fill-message.ts";
import type { MessageKey } from "./i18n/messages.ts";
import type { PhotoRevision } from "./local-photo-removal.ts";
import { sameArea, squareOf, type PhotoAdjustment, type PhotoRegion } from "./local-photo.ts";

/** What became of a request: whether it was carried out, and the sentence that says so. */
export interface PhotoOutcome { done: boolean; said: string }

/** What a version looks like, without its place in the history or what was filled before it. */
export type PhotoLook = PhotoAdjustment & Pick<PhotoRevision, "crop">;

type PictureEdit = Extract<PhotoEdit, { kind: "adjust" | "set" | "crop" }>;
export const changesPicture = (edit: PhotoEdit): edit is PictureEdit => edit.kind === "adjust" || edit.kind === "set" || edit.kind === "crop";

/** A look without what says nothing, so the same picture is always written the same way. */
export function lookOf({ brightness, contrast, saturation, region, crop }: PhotoLook): PhotoLook {
  return { brightness, contrast, ...(saturation && { saturation }), ...(region && { region }), ...(crop && { crop }) };
}

export function sameLook(one: PhotoLook, other: PhotoLook): boolean {
  return one.brightness === other.brightness && one.contrast === other.contrast && (one.saturation ?? 0) === (other.saturation ?? 0)
    && sameArea(one.region, other.region) && sameArea(one.crop, other.crop);
}

type Translate = (key: MessageKey) => string;

/**
 * Everything one sentence asks of the picture, as the one look it ends in, and what to say about it.
 *
 * A level is held to its control's range, and what is said is the value it really got. `around` is the area a square is
 * cut around: the one being marked, or the one the levels apply to.
 */
export function editLook(
  from: PhotoLook, edits: readonly PictureEdit[], full: PhotoRegion, t: Translate, around: PhotoRegion | undefined = from.region,
): { look: PhotoLook; said: string } {
  const look: PhotoLook = { ...from };
  // Said once for each control, with where it ended.
  const levels = new Map<PhotoLevel, string>();
  let cut: string | undefined;
  for (const edit of edits) {
    if (edit.kind === "crop") {
      const shown = look.crop ?? full;
      if (edit.shape === "whole") {
        cut = t(look.crop ? "photo.uncropped" : "photo.notCropped");
        delete look.crop;
      } else if (shown.width === shown.height) {
        cut = t("photo.alreadySquare");
      } else {
        look.crop = squareOf(shown, around);
        cut = fillMessage(t("photo.squared"), { size: look.crop.width });
      }
      continue;
    }
    const { field } = edit;
    const asked = edit.kind === "set" ? edit.value : (look[field] ?? 0) + edit.delta;
    const value = Math.max(-PHOTO_LEVEL_LIMIT, Math.min(PHOTO_LEVEL_LIMIT, asked));
    look[field] = value;
    const end = value === asked ? "" : `, ${t(value > 0 ? "photo.highest" : "photo.lowest")}`;
    levels.set(field, `${t(`photo.${field}`)} ${value}${end}`);
  }
  return { look: lookOf(look), said: [...levels.values(), ...(cut === undefined ? [] : [cut])].map((part) => `${part}.`).join(" ") };
}
