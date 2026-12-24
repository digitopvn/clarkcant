import { describe, expect, it } from "vitest";

import { asksForRemoved, matchOnCanvas, mayAskCanvas, nameOnCanvas } from "../src/index.ts";

/** What is done to things on the canvas in front of a person, called by their name or their kind. */

describe("things called by name or by kind", () => {
  it.each([
    ["xóa bảng lương", { verb: "remove", query: "bảng lương", all: false }],
    ["xoá ghi chú khách mời đi", { verb: "remove", query: "ghi chú khách mời", all: false }],
    ["Clark ơi xóa cái biểu đồ doanh thu giúp mình", { verb: "remove", query: "cái biểu đồ doanh thu", all: false }],
    ["gỡ bản đồ khỏi canvas", { verb: "remove", query: "bản đồ", all: false }],
    ["delete the map please", { verb: "remove", query: "the map", all: false }],
    ["xóa hết ảnh", { verb: "remove", query: "ảnh", all: true }],
    ["chọn tất cả ảnh", { verb: "select", query: "ảnh", all: true }],
    ["select all the notes", { verb: "select", query: "notes", all: true }],
    ["chọn tất cả", { verb: "select", query: "", all: true }],
    ["select everything", { verb: "select", query: "", all: true }],
    ["gom mấy cái ảnh lại", { verb: "group", query: "ảnh", all: true }],
    ["nhóm tất cả ghi chú thành một nhóm", { verb: "group", query: "ghi chú", all: true }],
    ["group the notes together", { verb: "group", query: "the notes", all: true }],
  ])("%s", (said, meant) => {
    expect(nameOnCanvas(said)).toEqual(meant);
    expect(mayAskCanvas(said)).toBe(true);
  });

  it("does not take a question whether it was done for a request", () => {
    for (const said of ["bạn xóa ảnh biển à?", "xóa tất cả ảnh à?", "hoàn tác à?", "phóng to à", "mở bảng lương à"]) {
      expect(nameOnCanvas(said), said).toBeUndefined();
      expect(matchOnCanvas(said, () => true), said).toBeUndefined();
    }
    expect(matchOnCanvas("hoan tac a")).toEqual({ kind: "canvas.undo" });
  });

  it("never empties the canvas, and leaves what is said of much else to Clark", () => {
    for (const said of ["xóa hết", "xóa tất cả", "delete everything", "bỏ lịch họp", "bỏ bảng lương", "bảng lương", "mở bảng lương", "chọn một ghi chú mới"]) expect(nameOnCanvas(said), said).toBeUndefined();
  });
});

describe("asking for what was removed", () => {
  it.each(["lấy lại mục vừa xoá", "lay lai cai vua xoa", "khôi phục ghi chú mình vừa xóa đi", "lấy lại mục vừa xoá trên canvas", "bring back the removed note", "restore what I just deleted"])("reads %j", (said) => {
    expect(matchOnCanvas(said)).toEqual({ kind: "canvas.undo", canvasRemoval: true });
  });

  it.each(["hoàn tác", "bring it back", "put it back", "trả lại như cũ"])("keeps %j the plain undo", (said) => {
    expect(matchOnCanvas(said)).toEqual({ kind: "canvas.undo" });
  });
});

describe("what was typed is not what was taken off", () => {
  it("leaves \"gõ\" alone and still hears \"gỡ\"", () => {
    expect(matchOnCanvas("lấy lại cái tôi vừa gõ")).toBeUndefined();
    expect(asksForRemoved("đưa lại ảnh tôi vừa gõ")).toBe(false);
    expect(asksForRemoved("lấy lại mục vừa gỡ")).toBe(true);
    expect(matchOnCanvas("lấy lại mục vừa gỡ")).toEqual({ kind: "canvas.undo", canvasRemoval: true });
  });
});
