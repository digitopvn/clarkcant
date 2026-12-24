import { describe, expect, it } from "vitest";

import { callsOff, readCaptureWords, readTurnWords, type TurnReference } from "../src/index.ts";

const ref = (by: TurnReference["by"], rest: Partial<TurnReference> = {}): TurnReference => ({ by, place: null, count: 1, named: "", part: null, ...rest });

describe("what a sentence points at", () => {
  it("reads places in either language, mixed, and without tone marks", () => {
    for (const [said, place] of [
      ["xóa cái bên trái", "left"], ["Xoá cái bên trái đi nhé.", "left"], ["xoa cai ben trai", "left"], ["delete cái bên trái", "left"],
      ["xóa cái on the left", "left"], ["remove the one on the right", "right"], ["delete the left one please", "left"], ["xóa cái ở trên cùng", "top"],
      ["bỏ cái dưới cùng khỏi canvas", "bottom"], ["remove the middle one", "middle"], ["xóa bên phải", "right"],
    ] as const) {
      expect(readTurnWords(said), said).toEqual({ references: [ref("place", { place })], verb: "remove" });
    }
  });

  it("reads pointing words, how many, and the words that narrow them", () => {
    expect(readTurnWords("xóa cái này")).toEqual({ references: [ref("this")], verb: "remove" });
    expect(readTurnWords("gom hai cái này lại")).toEqual({ references: [ref("this", { count: 2 })], verb: "group" });
    expect(readTurnWords("chọn mấy cái này")).toEqual({ references: [ref("this", { count: null })], verb: "select" });
    expect(readTurnWords("group these two")).toEqual({ references: [ref("this", { count: 2 })], verb: "group" });
    expect(readTurnWords("open this")).toEqual({ references: [ref("this")], verb: "open" });
    expect(readTurnWords("mở ảnh biển bên trái")).toEqual({ references: [ref("place", { place: "left", named: "ảnh biển" })], verb: "open" });
    expect(readTurnWords("xóa bảng ngân sách này")).toEqual({ references: [ref("this", { named: "bảng ngân sách" })], verb: "remove" });
  });

  it("keeps a piece of a thing apart from the whole of it", () => {
    expect(readTurnWords("xóa dòng này")).toEqual({ references: [ref("this", { part: "row" })], verb: null });
    expect(readTurnWords("explain this section")).toEqual({ references: [ref("this", { part: "section" })], verb: null });
    expect(readTurnWords("tô đậm hàng trên cùng")).toEqual({ references: [ref("place", { place: "top", part: "row" })], verb: null });
  });

  it("reads what was there before", () => {
    for (const said of ["mở cái lúc nãy", "mở lại cái hồi nãy", "open the one before", "open the previous one", "mở cái trước đó"]) {
      expect(readTurnWords(said)?.references, said).toEqual([ref("before")]);
    }
  });

  it("keeps every thing a sentence names, in order, and leaves another verb to Clark", () => {
    expect(readTurnWords("so sánh cái này với cái kia")).toEqual({ references: [ref("this"), ref("this")], verb: null });
    expect(readTurnWords("compare this photo with the one on the right")).toEqual({ references: [ref("this", { named: "photo" }), ref("place", { place: "right" })], verb: null });
    expect(readTurnWords("xóa cái bên trái rồi gửi báo cáo cho Lan")?.verb).toBeNull();
    expect(readTurnWords("đừng xóa cái bên trái")?.verb).toBeNull();
  });

  it("takes the last one when the person corrects themselves", () => {
    expect(readTurnWords("xóa cái bên trái, à không, cái bên phải")).toEqual({ references: [ref("place", { place: "right" })], verb: "remove" });
    expect(readTurnWords("delete the left one, no wait, the right one")).toEqual({ references: [ref("place", { place: "right" })], verb: "remove" });
  });

  it("does not take a word for another that only looks like it without its marks", () => {
    expect(readTurnWords("mở cái đỏ")).toBeUndefined();
    expect(readTurnWords("hôm đó trời mưa")).toBeUndefined();
    expect(readTurnWords("what is the plan this week")).toBeUndefined();
    expect(readTurnWords("I think that we should go")).toBeUndefined();
    expect(readTurnWords("rẽ bên trái ở ngã tư")).toBeUndefined();
    expect(readTurnWords("mở settings")).toBeUndefined();
  });

  it("knows when a question is called off", () => {
    for (const said of ["thôi", "bỏ qua đi", "hủy", "không cần", "never mind", "Cancel that"]) expect(callsOff(said), said).toBe(true);
    for (const said of ["không phải cái đó", "cái bên trái", "no, the left one"]) expect(callsOff(said), said).toBe(false);
  });
});

describe("pictures that were just taken", () => {
  it("reads how many were asked for", () => {
    expect(readCaptureWords("xem mấy ảnh vừa chụp")).toEqual({ count: null });
    expect(readCaptureWords("so sánh 3 ảnh vừa chụp")).toEqual({ count: 3 });
    expect(readCaptureWords("hai ảnh màn hình tôi vừa chụp có gì khác nhau")).toEqual({ count: 2 });
    expect(readCaptureWords("đọc ảnh vừa chụp")).toEqual({ count: 1 });
    expect(readCaptureWords("compare the screenshots I just took")).toEqual({ count: null });
    expect(readCaptureWords("look at the 2 photos I just took")).toEqual({ count: 2 });
    expect(readCaptureWords("chụp ảnh màn hình")).toBeUndefined();
    expect(readCaptureWords("mở ảnh lúc nãy")).toBeUndefined();
  });

  it.each([
    "Đừng gửi ảnh vừa chụp", "đừng có dùng mấy ảnh vừa chụp nhé", "dung gui anh vua chup", "không cần xem hai ảnh tôi vừa chụp", "không dùng ảnh vừa chụp", "Ảnh vừa chụp thì đừng gửi", "Ảnh vừa chụp, đừng gửi nhé",
    "gửi hết cho Nam trừ ảnh vừa chụp", "bỏ qua ảnh vừa chụp", "Don't send the screenshot I just took", "do not use the 2 photos I just took", "write it without the photos I just took", "the photo I just took, don't send it",
    "Đừng xóa ảnh vừa chụp", "Ảnh vừa chụp thì đừng xóa", "Đừng xóa ảnh vừa chụp, xem file này", "đừng xóa ảnh vừa chụp, đừng gửi cho ai", "đừng xóa ảnh vừa chụp, thêm vào README mấy ảnh cũ", "đừng gửi ảnh vừa chụp, thêm vào README phần cài đặt",
    "don't delete the photo I just took", "don't delete the photo I just took, open the report",
  ])("looks for none when they are not to be used: %s", (text) => {
    expect(readCaptureWords(text)).toBeUndefined();
  });

  it.each([
    "Dùng ảnh vừa chụp", "dung anh vua chup", "Đừng quên gửi ảnh vừa chụp", "đừng dịch, chỉ tóm tắt ảnh vừa chụp", "đừng mở cái bên trái mà xem ảnh vừa chụp", "Xem ảnh vừa chụp, đừng gửi cho ai", "tôi không mở được ảnh vừa chụp", "không hiểu sao ảnh vừa chụp bị mờ",
    "don't forget to attach the photo I just took", "I don't know why the screenshot I just took is blurry", "đừng gửi ảnh vừa chụp hôm qua, gửi ảnh vừa chụp",
    "Đừng xóa ảnh vừa chụp, thêm vào README", "dung xoa anh vua chup, them vao README", "đừng xoá ảnh vừa chụp mà gửi cho Nam", "Đừng xóa ảnh vừa chụp, hãy đính kèm nó vào báo cáo", "Don't delete the photo I just took, add it to the README",
    "do not delete the screenshot I just took, just send it to Nam", "Ảnh vừa chụp thì đừng xóa, thêm vào README", "Ảnh vừa chụp, đừng xóa nhé, thêm vào README", "Sao không gửi ảnh vừa chụp", "why don't you add the photo I just took",
  ])("still looks for them when something else is refused: %s", (text) => {
    expect(readCaptureWords(text)).toEqual({ count: 1 });
  });
});
