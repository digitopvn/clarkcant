import { describe, expect, it } from "vitest";

import type { AttachmentChip } from "../src/attachments.ts";
import { photoCommandTarget, typedPhotoCommand } from "../src/typed-photo-edit.ts";

/** What sending a photo command does with the files beside it. */

const png = (id: string, over: Partial<AttachmentChip> = {}): AttachmentChip => ({
  id, filename: `${id}.png`, mime: "image/png", sizeBytes: 10, state: "ready", attachmentId: `att_${id}`, localImage: new Blob(["x"]), ...over,
});
const held = (id: string): AttachmentChip => {
  const { attachmentId: _none, ...chip } = png(id, { state: "local" });
  return chip;
};
const other = (filename: string, mime: string): AttachmentChip => ({ id: filename, filename, mime, sizeBytes: 10, state: "ready", attachmentId: "att_other" });

describe("a photo command typed beside files", () => {
  it("opens the one photo, and asks which one when there are more", () => {
    expect(photoCommandTarget([png("a")])).toBe("open");
    expect(photoCommandTarget([png("a"), png("b")])).toBe("choose");
    expect(photoCommandTarget([png("a"), other("b.jpg", "image/jpeg")])).toBe("choose");
  });

  it.each([["image/jpeg", "bien.jpg"], ["image/webp", "bien.webp"]])("opens what a camera or a page makes too: %s", (mime, filename) => {
    expect(photoCommandTarget([png("a", { mime, filename })])).toBe("open");
    expect(photoCommandTarget([{ ...held("a"), mime, filename }])).toBe("choose");
  });

  it("waits for a photo that has not left this browser instead of sending it to Clark as a message", () => {
    expect(photoCommandTarget([held("a")])).toBe("choose");
    expect(photoCommandTarget([{ ...held("a"), state: "checking" }])).toBe("choose");
  });

  it("is a message for Clark beside a file that is not a picture, or with no photo that can be edited", () => {
    expect(photoCommandTarget([])).toBeUndefined();
    expect(photoCommandTarget([png("a"), other("theme.css", "text/css")])).toBeUndefined();
    expect(photoCommandTarget([other("b.jpg", "image/jpeg")])).toBeUndefined();
  });

  it("keeps the person's own words with the command", () => {
    expect(typedPhotoCommand("  Làm sáng ảnh này ")).toEqual({ edits: [{ kind: "adjust", field: "brightness", delta: 10 }], text: "Làm sáng ảnh này" });
    expect(typedPhotoCommand("Đặt độ sáng ảnh 20 rồi cắt vuông")?.edits).toEqual([{ kind: "set", field: "brightness", value: 20 }, { kind: "crop", shape: "square" }]);
    expect(typedPhotoCommand("Increase contrast")).toBeUndefined();
  });
});
