import { describe, expect, it } from "vitest";

import { readNameCorrection, readNameRequest } from "../src/index.ts";

describe("what a sentence asks about a learned name", () => {
  it.each([
    ["nhớ tên này", "everywhere"], ["ừ, nhớ tên này nhé", "everywhere"], ["Nhớ tên này giùm mình nhé", "everywhere"], ["nhớ luôn cái tên này", "everywhere"],
    ["lưu tên đó lại giúp em", "everywhere"], ["nho ten nay", "everywhere"], ["đừng quên tên này", "everywhere"], ["dùng tên này ở mọi cuộc trò chuyện", "everywhere"],
    ["yes, remember this name", "everywhere"], ["please save that name", "everywhere"], ["keep this name everywhere", "everywhere"],
    ["chỉ nhớ tên này ở đây thôi", "here"], ["dùng tên này ở đây thôi", "here"], ["only use this name in this chat", "here"], ["remember this name only here", "here"],
    ["quên tên này đi", "forget"], ["thôi, quên cái tên đó đi", "forget"], ["đừng nhớ tên này nữa", "forget"], ["bỏ cái tên này nhé", "forget"], ["không nhớ tên này", "forget"],
    ["forget this name", "forget"], ["don't remember that name", "forget"], ["quen ten nay di", "forget"],
  ])("“%s” is about this name", (text, ask) => {
    expect(readNameRequest(text)).toEqual({ ask, meant: "this" });
  });

  it.each([
    ["ừ nhớ đi", "everywhere"], ["nhớ nhé", "everywhere"], ["ok, remember it", "everywhere"], ["nhớ nó luôn", "everywhere"],
    ["quên đi", "forget"], ["quên nó đi", "forget"], ["thôi khỏi nhớ", "forget"], ["đừng nhớ", "forget"], ["forget it", "forget"], ["don't save it", "forget"],
    ["chỉ ở đây thôi", "here"], ["chỉ trong cuộc trò chuyện này", "here"], ["only here", "here"], ["chỉ nhớ ở đây thôi", "here"],
  ])("“%s” is about the one just spoken of", (text, ask) => {
    expect(readNameRequest(text)).toEqual({ ask, meant: "just" });
  });

  it.each([
    ["quên tên Clark Can đi", { ask: "forget", name: "clark can" }],
    ["xóa tên gọi Clark Can giúp mình", { ask: "forget", name: "clark can" }],
    ["forget the name Clark Can", { ask: "forget", name: "clark can" }],
    ["quên Clark Can đi", { ask: "forget", name: "clark can" }],
    ["chỉ dùng tên Clark Can ở đây thôi", { ask: "here", name: "clark can" }],
    ["nhớ tên Clark Can ở mọi cuộc trò chuyện", { ask: "everywhere", name: "clark can" }],
    ["nhớ Clark Can là clarkcant", { ask: "everywhere", name: "clark can", project: "clarkcant" }],
    ["nhớ Clark Can là dự án clarkcant nhé", { ask: "everywhere", name: "clark can", project: "clarkcant" }],
    ["remember that Clark Can means clarkcant", { ask: "everywhere", name: "clark can", project: "clarkcant" }],
    ["đừng gọi clarkcant là Clark Can nữa", { ask: "forget", name: "clark can", project: "clarkcant" }],
  ])("“%s” spells the name out", (text, read) => {
    expect(readNameRequest(text)).toEqual({ meant: "called", ...read });
  });

  it.each([
    "bạn nhớ những tên nào", "Bạn đang nhớ những tên gọi nào?", "Clark đã học được các tên nào rồi", "liệt kê các tên bạn đã nhớ", "cho mình xem những tên bạn nhớ",
    "ban nho nhung ten nao", "what names do you remember?", "which names have you learned", "list the names you remember", "show me the saved names",
  ])("“%s” asks which there are", (text) => {
    expect(readNameRequest(text)).toEqual({ ask: "list", meant: "all" });
  });

  it.each([
    "tôi quên tên này rồi", "mình không nhớ", "không nhớ", "bỏ nó đi", "xóa nó", "dùng cái này", "giữ lại", "xóa ảnh biển", "tên này nghe hay đấy", "chỉ dùng tên này",
    "bỏ Clark Can đi", "ở đây", "nhớ", "what is your name", "",
  ])("“%s” is no request about a name it could act on", (text) => {
    const read = readNameRequest(text);
    expect(read === undefined || (text === "nhớ" && read.meant === "just")).toBe(true);
  });
});

describe("the right name in a correction", () => {
  it.each([
    "nhầm rồi, clarkcant", "à nhầm, clarkcant", "ý là clarkcant", "ý em là clarkcant", "y toi la clarkcant", "không, clarkcant", "không phải, là clarkcant",
    "không phải Clark Can mà là clarkcant", "mình nói clarkcant", "tôi nói clarkcant cơ", "clarkcant chứ không phải Clark Can", "à không phải, dự án clarkcant cơ",
    "no, clarkcant", "no, I said clarkcant", "sorry, I meant clarkcant", "not Clark Can, clarkcant", "not Clark Can but clarkcant", "it's clarkcant, not Clark Can",
  ])("“%s”", (text) => {
    expect(readNameCorrection(text)).toEqual({ name: "clarkcant", corrected: true });
  });

  it("keeps the letters of the name, and says when nothing was called wrong", () => {
    expect(readNameCorrection("Nhầm, Payments-API nhé.")).toEqual({ name: "Payments-API", corrected: true });
    expect(readNameCorrection("dự án clarkcant cơ")).toEqual({ name: "clarkcant", corrected: false });
  });

  it.each(["không phải clarkcant", "not clarkcant", "không", "nhầm rồi", "is it clarkcant?", ""])("finds no right name in “%s”", (text) => {
    expect(readNameCorrection(text)).toBeUndefined();
  });
});
