import { photoEdits } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { CATALOGS } from "../src/i18n/messages.ts";
import type { PhotoRegion } from "../src/local-photo.ts";
import { changesPicture, editLook, lookOf, sameLook, type PhotoLook } from "../src/photo-edits.ts";

const full: PhotoRegion = { x: 0, y: 0, width: 300, height: 200 };
const neutral: PhotoLook = { brightness: 0, contrast: 0 };
const square = { x: 50, y: 0, width: 200, height: 200 };

/** What a sentence does to a version, and what the person is told. */
function say(sentence: string, from: PhotoLook = neutral, language: "vi" | "en" = "vi") {
  return editLook(from, photoEdits(sentence).filter(changesPicture), full, (key) => CATALOGS[language][key]);
}

describe("one sentence carried out on the version on screen", () => {
  it("does everything it asks for at once and says where each control ended", () => {
    expect(say("Sáng hơn một chút, tăng tương phản rồi cắt vuông")).toEqual({
      look: { brightness: 5, contrast: 10, crop: square }, said: "Độ sáng 5. Độ tương phản 10. Đã cắt vuông, 200 × 200.",
    });
    expect(say("Set brightness to 20", { ...neutral, brightness: 70 }, "en")).toEqual({ look: { brightness: 20, contrast: 0 }, said: "Brightness 20." });
    expect(say("Độ bão hòa về 0", { ...neutral, saturation: 40 })).toEqual({ look: neutral, said: "Độ bão hòa 0." });
  });

  it("holds a value to its control and says the one that was really set", () => {
    expect(say("Đặt độ sáng 150")).toEqual({ look: { brightness: 100, contrast: 0 }, said: "Độ sáng 100, mức cao nhất." });
    expect(say("Set contrast to -300", neutral, "en")).toEqual({ look: { brightness: 0, contrast: -100 }, said: "Contrast -100, the lowest." });
    expect(say("Tăng độ sáng 20", { ...neutral, brightness: 90 }).said).toBe("Độ sáng 100, mức cao nhất.");
    expect(say("Tăng độ sáng 10", { ...neutral, brightness: 90 }).said).toBe("Độ sáng 100.");
  });

  it("says one control once, with the value it ended at", () => {
    expect(say("Tăng độ sáng 10, đặt độ sáng 30")).toEqual({ look: { brightness: 30, contrast: 0 }, said: "Độ sáng 30." });
  });

  it("cuts around the marked area, leaves a square alone and brings the whole picture back", () => {
    const region = { x: 270, y: 0, width: 20, height: 20 };
    const cut = say("Cắt vuông", { ...neutral, region });
    expect(cut.look).toEqual({ ...neutral, region, crop: { x: 100, y: 0, width: 200, height: 200 } });
    expect(say("Cắt vuông", cut.look)).toEqual({ look: cut.look, said: "Ảnh đã vuông sẵn." });
    expect(say("Bỏ cắt", cut.look)).toEqual({ look: { ...neutral, region }, said: "Đã bỏ phần cắt." });
    expect(say("Bỏ cắt")).toEqual({ look: neutral, said: "Ảnh chưa bị cắt." });
  });

  it("knows when nothing changed, however the version was written", () => {
    expect(sameLook(neutral, { ...neutral, saturation: 0 })).toBe(true);
    expect(sameLook({ ...neutral, crop: square }, { ...neutral, crop: { ...square } })).toBe(true);
    expect(sameLook({ ...neutral, crop: square }, neutral)).toBe(false);
    expect(sameLook({ ...neutral, saturation: 5 }, neutral)).toBe(false);
    expect(lookOf({ ...neutral, saturation: 0 })).toEqual(neutral);
  });
});
