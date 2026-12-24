import { describe, expect, it } from "vitest";

import { photoEditIntent, photoEditIntentOf, photoEdits, photoEditsOf, photoEditsSchema, typedPhotoEdits, type PhotoEdit } from "../src/index.ts";

describe("one photo edit for a client that takes a single one", () => {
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
    "Xoá ảnh này", "Xóa toàn bộ", "Xóa tất cả", "Xóa phông nền", "Xóa vùng khoanh", "Đừng xóa người này", "Bỏ qua", "Xóa người này rồi gửi đi", "Tôi", "Cho tôi", "Tôi đi", "Bố ơi", "Sáng", "Sáng mai", "Tối nay", "Bỏ đi", "Cắt phần bên trái", "Loại này đẹp",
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

const by = (field: "brightness" | "contrast" | "saturation", delta: number): PhotoEdit => ({ kind: "adjust", field, delta });
const to = (field: "brightness" | "contrast" | "saturation", value: number): PhotoEdit => ({ kind: "set", field, value });
const square: PhotoEdit = { kind: "crop", shape: "square" };
const removal: PhotoEdit = { kind: "select-removal" };

describe("a level that is set to a value", () => {
  it.each([
    ["Đặt độ sáng 20", to("brightness", 20)], ["Set brightness to 20", to("brightness", 20)], ["set the brightness 20", to("brightness", 20)],
    ["Độ bão hòa về 0", to("saturation", 0)], ["do bao hoa ve 0", to("saturation", 0)], ["Đưa độ tương phản về không", to("contrast", 0)],
    ["Chỉnh độ sáng của ảnh này thành 35 nhé", to("brightness", 35)], ["Để tương phản ở mức 15", to("contrast", 15)], ["Độ sáng 20", to("brightness", 20)],
    ["Tăng độ sáng lên 20", to("brightness", 20)], ["Giảm độ sáng xuống 20", to("brightness", 20)], ["Giảm tương phản còn 10", to("contrast", 10)],
    ["Increase brightness to 20", to("brightness", 20)], ["Turn the contrast down to 5", to("contrast", 5)], ["Bring the saturation of this photo back to zero", to("saturation", 0)],
    ["Set contrast to minus 30", to("contrast", -30)], ["Đặt độ sáng âm 20", to("brightness", -20)], ["Đặt độ sáng -20", to("brightness", -20)],
    ["Đặt độ sáng hai mươi lăm", to("brightness", 25)], ["Set brightness to twenty five percent", to("brightness", 25)], ["Đặt độ sáng 20%", to("brightness", 20)],
    ["Đặt độ sáng tối đa", to("brightness", 100)], ["Đưa độ sáng về mặc định", to("brightness", 0)], ["Reset the contrast", to("contrast", 0)],
    // Past the end of the control: the editor says what it could set.
    ["Đặt độ sáng 150", to("brightness", 150)], ["Đặt độ sáng một trăm", to("brightness", 100)],
  ])("%s", (text, edit) => {
    expect(photoEdits(text)).toEqual([edit]);
  });

  it.each([
    ["Tăng độ sáng 20", by("brightness", 20)], ["Tăng độ sáng lên một chút", by("brightness", 5)], ["Chỉnh độ sáng lên một chút", by("brightness", 5)], ["Tăng độ sáng lên thêm 20", by("brightness", 20)],
    ["Turn the brightness up by 15", by("brightness", 15)], ["Hạ độ sáng xuống", by("brightness", -10)],
    ["Tăng độ bão hòa", by("saturation", 10)], ["Reduce the saturation by 30", by("saturation", -30)], ["Ảnh này sáng hơn một chút", by("brightness", 5)], ["Độ sáng thêm 20", by("brightness", 20)], ["Độ tương phản bớt 15", by("contrast", -15)], ["Làm ảnh tối đi 15", by("brightness", -15)], ["Make it 20 brighter", by("brightness", 20)], ["Màu rực hơn một chút", by("saturation", 5)], ["Make it more colorful", by("saturation", 10)], ["Màu nhạt đi", by("saturation", -10)],
    ["Tương phản cao hơn", by("contrast", 10)], ["Độ bão hòa thấp hơn một chút", by("saturation", -5)],
  ])("goes on moving a level when that is what is said: %s", (text, edit) => {
    expect(photoEdits(text)).toEqual([edit]);
  });

  it.each(["Chuyển ảnh sang đen trắng", "Make this photo black and white", "Grayscale", "anh den trang"])("takes the color out for %s", (text) => {
    expect(photoEdits(text)).toEqual([to("saturation", -100)]);
  });

  it.each(["Đặt độ sáng", "Set brightness to", "Đặt độ sáng 2,5", "Đặt độ sáng 5000", "Set brightness to blue", "Độ sáng", "Sáng", "Độ bão hòa là gì"])("is not guessed at: %s", (text) => {
    expect(photoEdits(text)).toEqual([{ kind: "clarify" }]);
  });
});

describe("a square crop", () => {
  it.each(["Cắt vuông", "Cắt ảnh thành hình vuông", "cat anh nay thanh hinh vuong", "Cắt vuông ảnh này lại giúp mình", "Crop vuông", "Crop to a square", "Crop this photo square", "Make it square", "Square crop, please"])("%s", (text) => {
    expect(photoEdits(text)).toEqual([square]);
  });
  it.each(["Bỏ cắt", "Không cắt nữa", "Remove the crop", "Uncrop it", "Lấy lại toàn bộ ảnh"])("is taken back by %s", (text) => {
    expect(photoEdits(text)).toEqual([{ kind: "crop", shape: "whole" }]);
  });
  it("is not what cutting something out means", () => {
    expect(photoEdits("Cắt bỏ người đứng sau")).toEqual([removal]);
    // "Cắt" alone may mean cut down to as well as cut away, so it changes nothing by itself.
    expect(photoEdits("Cắt cái cây bên trái")).toEqual([{ kind: "clarify" }]);
  });
});

describe("several edits in one sentence", () => {
  it.each([
    ["Sáng hơn một chút, tăng tương phản rồi cắt vuông", [by("brightness", 5), by("contrast", 10), square]],
    ["sang hon mot chut, tang tuong phan roi cat vuong", [by("brightness", 5), by("contrast", 10), square]],
    ["A bit brighter, more contrast and then crop to a square", [by("brightness", 5), by("contrast", 10), square]],
    ["Ảnh hơi tối, làm sáng lên chút và tăng độ bão hòa 20 nhé", [by("brightness", 5), by("saturation", 20)]],
    ["Đặt độ sáng 20 và độ tương phản 10", [to("brightness", 20), to("contrast", 10)]],
    ["Set brightness to 20, contrast to -10", [to("brightness", 20), to("contrast", -10)]],
    ["Tăng độ sáng 20, tương phản 10", [by("brightness", 20), by("contrast", 10)]],
    ["Tăng độ sáng và tương phản", [by("brightness", 10), by("contrast", 10)]],
    ["Increase brightness and contrast by 20", [by("brightness", 20), by("contrast", 20)]],
    ["Đặt độ sáng và độ tương phản về 0", [to("brightness", 0), to("contrast", 0)]],
    ["Đưa độ sáng, độ tương phản và độ bão hòa về 0", [to("brightness", 0), to("contrast", 0), to("saturation", 0)]],
    ["Tăng độ sáng, giảm tương phản 20", [by("brightness", 10), by("contrast", -20)]],
    ["Làm sáng ảnh. Tăng tương phản.", [by("brightness", 10), by("contrast", 10)]],
    ["Cắt vuông rồi chuyển sang đen trắng", [square, to("saturation", -100)]],
    ["Make it brighter, then black and white", [by("brightness", 10), to("saturation", -100)]],
    ["Làm sáng ảnh này, xoá thùng rác bên cạnh", [by("brightness", 10), removal]],
    // Marking what to remove waits for the person, so everything else is done before it.
    ["Xóa người bên trái rồi tăng độ sáng 15", [by("brightness", 15), removal]],
    ["Tăng độ sáng 10, tăng tương phản 5, độ bão hòa về 0 rồi cắt vuông", [by("brightness", 10), by("contrast", 5), to("saturation", 0), square]],
  ])("%s", (text, edits) => {
    expect(photoEdits(text)).toEqual(edits);
    expect(photoEditsSchema.parse(edits)).toEqual(edits);
  });

  it.each([
    "Tăng độ sáng rồi gửi cho Nam", "Làm sáng ảnh này rồi hoàn tác", "Undo and crop it square", "Xóa người này và xóa cái ghế", "Đặt độ sáng rồi cắt vuông",
    "Tăng độ sáng 10, tăng tương phản 5, tăng bão hòa 5, cắt vuông rồi làm tối", "Sáng hơn và đẹp hơn", "Brighter and send it",
  ])("does all of it or nothing: %s", (text) => {
    expect(photoEdits(text)).toEqual([{ kind: "clarify" }]);
  });

  it("refuses a list that a sentence can never make", () => {
    for (const edits of [[], [{ kind: "undo" }, square], [removal, square], [removal, removal], [square, { kind: "clarify" }], Array.from({ length: 5 }, () => square), [{ kind: "set", field: "exposure", value: 1 }], [{ ...by("contrast", 1), delta: 0 }]]) {
      expect(photoEditsSchema.safeParse(edits).success).toBe(false);
    }
  });

  it("tells an older client only what it can carry out", () => {
    expect(photoEditIntentOf([by("brightness", 5)])).toEqual({ kind: "adjust", field: "brightness", delta: 5 });
    expect(photoEditIntentOf([by("brightness", 5), removal])).toEqual({ kind: "select-removal", brighten: true });
    for (const edits of [[to("brightness", 20)], [by("saturation", 5)], [square], [by("brightness", 5), by("contrast", 5)], [by("brightness", -5), removal]]) {
      expect(photoEditIntentOf(edits)).toEqual({ kind: "clarify" });
    }
    expect(photoEditsOf({ kind: "select-removal", brighten: true })).toEqual([by("brightness", 10), removal]);
    expect(photoEditsOf({ kind: "undo" })).toEqual([{ kind: "undo" }]);
  });
});

describe("a command typed beside an attached picture", () => {
  it.each([
    ["Ảnh này sáng hơn một chút, tăng tương phản rồi cắt vuông", [by("brightness", 5), by("contrast", 10), square]],
    ["Đặt độ sáng của ảnh này 20", [to("brightness", 20)]],
    ["Set the saturation of this photo to 0", [to("saturation", 0)]],
    ["Crop this photo to a square", [square]],
  ])("reads the same edits as a spoken one: %s", (text, edits) => {
    expect(typedPhotoEdits(text)).toEqual(edits);
  });

  it.each(["Đặt độ sáng 20", "Set brightness to 20", "Cắt vuông", "Make it square", "Đặt độ sáng của ảnh trong CSS"])("leaves what names no photo for Clark: %s", (text) => {
    expect(typedPhotoEdits(text)).toBeUndefined();
  });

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
    expect(typedPhotoEdits(text)?.at(-1)?.kind).toBe(kind);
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
    expect(typedPhotoEdits(text)).toBeUndefined();
  });
});
