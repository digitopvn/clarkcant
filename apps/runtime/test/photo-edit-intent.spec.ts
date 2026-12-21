import { describe, expect, it } from "vitest";

import { photoEditIntent } from "../src/photo-edit-intent.ts";

describe("one local photo edit", () => {
  it.each([
    ["Brighten this photo", "brightness", 10],
    ["Làm sáng ảnh này.".normalize("NFD"), "brightness", 10],
    ["LÀM TỐI HÌNH NÀY!", "brightness", -10],
    ["Darken this photo.", "brightness", -10],
    ["Make it darker", "brightness", -10],
    ["Tăng độ sáng 20", "brightness", 20],
    ["Giảm độ sáng 20", "brightness", -20],
    ["Increase brightness by 20", "brightness", 20],
    ["Reduce brightness by 20", "brightness", -20],
    ["Increase contrast", "contrast", 10],
    ["Tăng độ tương phản", "contrast", 10],
    ["Decrease contrast", "contrast", -10],
    ["Giảm độ tương phản", "contrast", -10],
    ["Please increase the contrast by 1.", "contrast", 1],
    ["Clark, giảm tương phản 100 nhé.", "contrast", -100],
  ])("turns %s into a relative adjustment", (text, field, delta) => {
    expect(photoEditIntent(text)).toEqual({ kind: "adjust", field, delta });
  });

  it.each([
    ["Undo", "undo"], ["Hoàn tác", "undo"],
    ["Redo", "redo"], ["Làm lại", "redo"],
    ["Show original", "before"], ["Xem ảnh gốc", "before"],
    ["Show edited", "after"], ["Xem ảnh đã chỉnh", "after"],
    ["Show edits", "after"], ["Xem bản sửa", "after"],
  ])("uses the preview's own history for %s", (text, kind) => {
    expect(photoEditIntent(text)).toEqual({ kind });
  });

  it.each([
    ["Làm sáng ảnh này, xoá thùng rác bên cạnh", true],
    ["Làm sáng ảnh này, rồi xóa vật thể đã chọn.", true],
    ["Brighten this photo and remove the trash can", true],
    ["Remove the trash can", false], ["Xóa vết bẩn", false],
  ])("requests a local selection without authorizing removal for %j", (text, brighten) => {
    expect(photoEditIntent(text)).toEqual({ kind: "select-removal", brighten });
  });

  it.each([
    "", "Increase", "Increase brightness by", "Làm sáng ảnh này, xoá thùng rác bên cạnh và gửi đi",
    "Brighten this photo and remove the trash can and save", "Undo. Redo.", "Undo?", "don't undo",
    "Tăng độ sáng 0", "Giảm độ sáng 101", "Decrease contrast by -1", "Increase contrast by 2.5",
    "Reduce brightness by 3%", "Giảm độ sáng 2,5", "Tăng độ sáng 1e2", "Tăng độ sáng lên 20",
    "Show original and save", "Undo task", "Open settings", "yes", "stop", "Remove the file",
  ])("leaves the preview unchanged for %j", (text) => {
    expect(photoEditIntent(text)).toEqual({ kind: "clarify" });
  });
});
