import { describe, expect, it } from "vitest";

import { photoEditIntent, typedPhotoEditIntent } from "../src/index.ts";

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
    ["Make the photo brighter", 10], ["Make this picture a bit brighter, please", 5], ["Lighten it up", 10], ["Can you brighten this photo?", 10],
    ["Much brighter", 20], ["Less bright", -10], ["Dim the picture slightly", -5],
    ["Làm ảnh sáng hơn", 10], ["Cho tấm ảnh này sáng lên một chút", 5], ["Sáng hơn nữa đi", 10], ["Lam sang anh nay", 10], ["lam anh toi hon mot chut", -5],
    ["Giúp mình làm sáng bức hình này với", 10], ["Tối đi một chút", -5], ["Bớt sáng", -10], ["Làm sáng ảnh này được không?", 10],
  ])("understands how bright a person wants it: %s", (text, delta) => {
    expect(photoEditIntent(text)).toEqual({ kind: "adjust", field: "brightness", delta });
  });

  it.each([
    ["Turn the brightness up by 15", "brightness", 15], ["More contrast", "contrast", 10], ["Lower the contrast a little", "contrast", -5], ["Raise the contrast by twenty five", "contrast", 25],
    ["Boost the contrast of this photo", "contrast", 10],
    ["Tăng tương phản thêm 15", "contrast", 15], ["Tăng sáng", "brightness", 10], ["giam do sang hai muoi", "brightness", -20], ["Tăng độ sáng hai mươi lăm", "brightness", 25],
    ["Giảm độ tương phản một chút", "contrast", -5], ["tang do tuong phan cua anh nay", "contrast", 10], ["Hạ độ sáng xuống", "brightness", -10],
    ["Tăng độ sáng lên một chút", "brightness", 5],
  ])("reads the amount as it is said: %s", (text, field, delta) => {
    expect(photoEditIntent(text)).toEqual({ kind: "adjust", field, delta });
  });

  it.each([
    ["The photo is too dark, brighten it", "brightness", 10], ["This photo looks a bit dark, make it brighter", "brightness", 10],
    ["The picture is too bright, so darken it a little", "brightness", -5], ["It's too flat, increase the contrast", "contrast", 10],
    ["Ảnh hơi tối, làm sáng lên chút", "brightness", 5], ["Ảnh tối quá, làm sáng lên", "brightness", 10], ["anh nay toi qua, lam sang len giup em", "brightness", 10],
    ["Ảnh này bị sáng quá, giảm độ sáng xuống", "brightness", -10], ["Làm sáng ảnh này thêm chút nữa", "brightness", 5], ["Làm ảnh sáng thật nhiều", "brightness", 20],
  ] as const)("hears the request after its reason: %s", (text, field, delta) => {
    expect(photoEditIntent(text)).toEqual({ kind: "adjust", field, delta });
  });

  it.each(["Ảnh hơi tối", "This photo is too dark", "The photo is too dark, why?", "Ảnh này tối quá, chụp lại đi"])("takes a remark for no request: %s", (text) => {
    expect(photoEditIntent(text)).toEqual({ kind: "clarify" });
  });

  it.each([
    ["Undo that", "undo"], ["Go back one step", "undo"], ["Hoàn tác bước vừa rồi", "undo"], ["Quay lại bước trước", "undo"], ["hoan tac di", "undo"],
    ["Show me the original", "before"], ["Compare with the original", "before"], ["Cho tôi xem ảnh gốc", "before"], ["So với ảnh gốc", "before"],
    ["Show my changes", "after"], ["Cho xem bản đã sửa", "after"], ["Làm lại bước vừa rồi", "redo"], ["Redo the last change", "redo"],
  ])("moves through the versions for %s", (text, kind) => {
    expect(photoEditIntent(text)).toEqual({ kind });
  });

  it.each([
    "Remove the person on the left", "Erase the wires", "Get rid of the trash can", "Can you remove the man in the red shirt?", "Delete that sign from the picture", "Clean up the stains", "Remove all the people",
    "Xóa người này", "Xoá người đứng bên trái đi", "Bỏ cái biển quảng cáo", "Tẩy vết ố trên ảnh", "xoa day dien trong anh nay", "Xóa giúp mình cái xe máy phía sau",
    "Xóa anh áo đỏ", "Xóa quả bóng", "Xóa vũng nước", "Xóa khói trong ảnh", "Loại bỏ cái cây này", "Cắt bỏ người bên trái", "Xóa vết gỉ", "tay vet o tren anh nay",
  ])("asks where the thing is, whatever it is called: %s", (text) => {
    expect(photoEditIntent(text)).toEqual({ kind: "select-removal", brighten: false });
  });

  it.each([
    "Remove the photo", "Delete this picture", "Remove everything", "Remove all", "Remove the background", "Remove the selection", "Don't remove the car", "Remove the car and send it",
    "Xoá ảnh này", "Xóa tất cả", "Xóa phông nền", "Xóa vùng khoanh", "Đừng xóa người này", "Bỏ qua", "Xóa người này rồi gửi đi", "Tôi", "Cho tôi", "Tôi đi", "Bố ơi", "Sáng", "Sáng mai", "Tối nay", "Bỏ đi", "Cắt phần bên trái", "Loại này đẹp",
    "Giảm độ sáng xuống 20", "Increase brightness to 20",
  ])("does nothing to the picture for %j", (text) => {
    expect(photoEditIntent(text)).toEqual({ kind: "clarify" });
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

describe("a command typed beside an attached picture", () => {
  it.each([
    ["Làm sáng ảnh này, xoá thùng rác bên cạnh", "select-removal"],
    ["Brighten this photo and remove the trash can", "select-removal"],
    ["Remove the trash can from this photo", "select-removal"],
    ["Xóa vết bẩn trong ảnh này nhé", "select-removal"],
    ["Clark, làm tối hình này.", "adjust"],
    ["Please make this image brighter", "adjust"],
    ["Make this picture a bit brighter", "adjust"],
    ["Remove the person on the left from this photo", "select-removal"],
    ["Cho tấm ảnh này sáng lên một chút", "adjust"],
    ["Xóa người đứng bên trái trong ảnh này", "select-removal"],
    ["lam sang anh nay", "adjust"],
    ["Ảnh hơi tối, làm sáng lên chút", "adjust"],
  ])("edits the photo it names: %s", (text, kind) => {
    expect(typedPhotoEditIntent(text)?.kind).toBe(kind);
  });

  it.each([
    // About the thing in a screenshot as much as about the picture of it.
    "Increase contrast", "Tăng độ tương phản", "Giảm độ sáng 20", "Reduce the contrast by 10.", "Make it darker", "Brighter",
    "Remove the trash can", "Xoá thùng rác này", "Xóa thùng rác", "Remove the object", "Remove the bin",
    // Questions, negations and requests that only mention a picture.
    "Brighten this photo?", "Can you brighten this photo?", "Làm sáng ảnh này được không?", "Có nên làm sáng ảnh này không",
    "Don't brighten this photo", "Đừng làm sáng ảnh này", "Không làm tối hình này",
    "Brighten the image on the landing page", "Remove the trash can icon from this image component", "Làm sáng ảnh này trong CSS",
    "Xoá thùng rác trong ảnh này khỏi giao diện", "Thêm nút làm sáng ảnh", "Viết hàm xoá vật thể trong ảnh",
    "Undo", "Làm lại", "Xem ảnh gốc", "Show the original image",
    // Questions about a photo that begin with a word a removal also begins with.
    "Loài chim trong ảnh này", "Loại cây gì trong ảnh này", "loai xe gi trong hinh nay", "Tay ai trong ảnh này", "Cat breed in this photo",
    "Remove the alt text from this image", "Remove the border from the image", "Xóa chú thích trong ảnh này", "Xóa nút trong hình này", "Remove this image", "Xóa ảnh này",
    "lam sang anh oi", "cho anh toi hon", "Can you remove the person from this photo?",
  ])("leaves everything else for Clark: %s", (text) => {
    expect(typedPhotoEditIntent(text)).toBeUndefined();
  });
});
