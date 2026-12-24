import { describe, expect, it } from "vitest";

import { callsOff, chooseCaptures, readCaptureWords, readTurnWords, type TurnReference } from "../src/index.ts";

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

  it("does not take “đúng” for “dừng”, which it looks like without its marks", () => {
    for (const said of ["đúng", "Đúng nhé.", "Đúng"]) expect(callsOff(said), said).toBe(false);
    for (const said of ["dừng", "đừng nhé", "dung"]) expect(callsOff(said), said).toBe(true);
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

  it.each([
    ["Mấy ảnh trang giá vừa chụp có gì khác nhau?", null, "trang giá"], ["so sánh hai ảnh trang giá tôi vừa chụp", 2, "trang giá"], ["thêm tấm ảnh trang giá mà mình mới chụp vào README", 1, "trang giá"],
    ["đọc ảnh chụp màn hình trang giá vừa chụp", 1, "trang giá"], ["gửi mấy ảnh vừa chụp trang giá cho Nam", null, "trang giá"], ["xem ảnh vừa chụp của trang giá nhé", 1, "trang giá"], ["may anh trang gia vua chup", null, "trang gia"],
    ["compare the pricing page shots I just took", null, "pricing page"], ["use two pricing page screenshots I just took", 2, "pricing page"], ["look at the latest pricing page screenshot I just took", 1, "pricing page"],
    ["compare the screenshots of the pricing page I just took", null, "pricing page"], ["compare the shots I've just taken of the pricing page and tell me", null, "pricing page"],
    ["mấy ảnh trang thanh toán vừa chụp", null, "trang thanh toán"], ["may anh trang thanh toan vua chup", null, "trang thanh toan"], ["gửi hai ảnh bản di động tôi vừa chụp cho Nam", 2, "bản di động"],
    ["xem ảnh vừa chụp của trang đăng nhập nhé", 1, "trang đăng nhập"], ["gửi mấy ảnh vừa chụp trang thành viên cho Nam", null, "trang thành viên"], ["ảnh vừa chụp trang giá thành file PDF", 1, "trang giá"],
    ["đừng gửi ảnh trang giá vừa chụp, gửi ảnh trang chủ vừa chụp", 1, "trang chủ"], ["đừng xóa ảnh trang giá vừa chụp, thêm vào README", 1, "trang giá"],
  ])("keeps what they were said to be of: %s", (text, count, about) => {
    expect(readCaptureWords(text)).toEqual({ count, about });
  });

  it.each([
    ["thêm ảnh vừa chụp vào trang giá", 1], ["xem ảnh vừa chụp của tôi", 1], ["gửi ảnh vừa chụp màn hình cho Nam", 1], ["send Nam the shots I just took", null], ["send Nam shots I just took", null],
    ["add to the README the shots I just took", null], ["look at the last 2 photos I just took", 2],
  ])("takes nothing else in the sentence for what they are of: %s", (text, count) => {
    expect(readCaptureWords(text)).toEqual({ count });
  });

  it.each([
    "khách gửi ảnh vừa chụp cho tôi", "Khách hàng vừa gửi mấy ảnh vừa chụp cho mình", "khach gui anh vua chup cho toi", "khách mới gửi cho tôi ảnh trang giá vừa chụp", "Sếp gửi ảnh vừa chụp, trả lời giúp tôi",
  ])("looks for none when somebody else sent them: %s", (text) => {
    expect(readCaptureWords(text)).toBeUndefined();
  });

  it.each([
    "gửi khách ảnh vừa chụp", "khách bảo gửi ảnh vừa chụp cho họ", "Clark gửi ảnh vừa chụp cho tôi", "anh nhớ gửi ảnh vừa chụp cho khách", "co the gui anh vua chup cho toi khong", "em gửi ảnh vừa chụp cho khách", "Khách hỏi, gửi ảnh vừa chụp cho họ", "khách gửi ảnh vừa chụp cho tôi, so sánh với ảnh vừa chụp",
  ])("still looks for them when somebody else is only spoken of: %s", (text) => {
    expect(readCaptureWords(text)).toEqual({ count: 1 });
  });

  it.each(["hỏi anh Nam vừa chụp cái gì", "chụp ảnh trang giá", "mở ảnh trang giá lúc nãy", "đừng gửi ảnh trang giá vừa chụp", "Don't send the pricing page shots I just took"])("asks for none: %s", (text) => {
    expect(readCaptureWords(text)).toBeUndefined();
  });
});

describe("which of the pictures just taken are the ones that were named", () => {
  const files = (...names: string[]) => names.map((name) => ({ name }));

  it("is sure when the names, or the windows they are of, settle it", () => {
    expect(chooseCaptures("trang giá", null, files("trang-gia-1.png", "Trang giá 2.png", "Báo cáo.png"))).toEqual({ sure: true, at: [0, 1] });
    expect(chooseCaptures("trang giá", 1, files("Screenshot 2026-12-24 at 10.01.22.png", "trang-gia-1.png"))).toEqual({ sure: true, at: [1] });
    expect(chooseCaptures("pricing page", null, [{ name: "Screenshot 1.png", window: "Pricing | Acme" }, { name: "PricingPage2.png" }, { name: "Screenshot 2.png", window: "Inbox" }])).toEqual({ sure: true, at: [0, 1] });
  });

  it("is never sure because they are the newest, and puts the likeliest first", () => {
    expect(chooseCaptures("trang giá", null, files("Screenshot 1.png", "Screenshot 2.png"))).toEqual({ sure: false, at: [0, 1] });
    // One that says nothing about itself may be one more of them.
    expect(chooseCaptures("trang giá", null, files("Screenshot 1.png", "trang-gia-1.png"))).toEqual({ sure: false, at: [1, 0] });
    // More of them than were asked for, and fewer.
    expect(chooseCaptures("trang giá", 1, files("a.png", "trang-gia-1.png", "trang-gia-2.png"))).toEqual({ sure: false, at: [1, 2] });
    expect(chooseCaptures("trang giá", 2, files("Trang gia đình.png", "trang-gia-1.png"))).toEqual({ sure: false, at: [1, 0] });
    // Words every capture has tell none of them apart.
    expect(chooseCaptures("trang web", null, files("trang web.png"))).toEqual({ sure: false, at: [0] });
    expect(chooseCaptures("trang giá", null, [])).toEqual({ sure: false, at: [] });
  });
});
