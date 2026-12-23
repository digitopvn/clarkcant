import { describe, expect, it } from "vitest";

import { canvasCommandIntent, matchCanvasIntent } from "../src/canvas-intents.ts";

/** What a sentence asks of the canvas, and what it leaves for Clark. */

const everything = () => true;
const nothing = () => false;

describe("a sentence about the canvas", () => {
  it("goes to one thing named on it, in the words and spelling the person used", () => {
    expect(matchCanvasIntent("mở bảng ngân sách trên canvas", nothing)).toEqual({ kind: "canvas.focus", canvasQuery: "bảng ngân sách" });
    expect(matchCanvasIntent("Go to the budget table on the canvas.", nothing)).toEqual({ kind: "canvas.focus", canvasQuery: "the budget table" });
  });

  it("goes back to something from before only when the canvas holds something like it", () => {
    for (const said of ["quay lại ảnh hồi nãy", "Quay lại ảnh hồi nãy giúp tôi.", "go back to the photo from earlier"]) {
      expect(matchCanvasIntent(said, everything)?.kind, said).toBe("canvas.focus");
      // With no such photo, or no canvas to ask, it is something said to Clark like any other sentence.
      expect(matchCanvasIntent(said, nothing), said).toBeUndefined();
      expect(matchCanvasIntent(said, undefined), said).toBeUndefined();
    }
    expect(matchCanvasIntent("quay lại ảnh hồi nãy", everything)?.canvasQuery).toBe("ảnh hồi nãy");
  });

  it("selects by number or by kind, with a range kept a range", () => {
    expect(matchCanvasIntent("chọn mục 2-5 trừ 3 trên canvas", nothing)).toEqual({ kind: "canvas.select", canvasQuery: "mục 2 đến 5 trừ 3" });
    expect(matchCanvasIntent("Select all the photos on the canvas", nothing)).toEqual({ kind: "canvas.select", canvasQuery: "all the photos" });
  });

  it("opens it where the person said, and leaves the place alone when they did not", () => {
    for (const said of ["mở canvas cạnh chat", "Mở canvas bên cạnh cuộc trò chuyện nhé", "open the canvas next to the chat", "Open the canvas beside the chat please"]) {
      expect(matchCanvasIntent(said, nothing), said).toEqual({ kind: "canvas.open", canvasPlace: "beside" });
    }
    expect(matchCanvasIntent("mở canvas toàn màn hình", nothing)).toEqual({ kind: "canvas.open", canvasPlace: "instead" });
    expect(matchCanvasIntent("mở canvas", nothing)).toEqual({ kind: "canvas.open" });
  });

  it("leaves ordinary sentences to Clark", () => {
    for (const said of [
      "canvas element trong HTML là gì", "vẽ cho tôi một canvas", "mở canvas và vẽ một con mèo", "quay lại cuộc trò chuyện hồi nãy", "chọn số 2", "select the second one",
      "ảnh hồi nãy có mấy người", "quay lại chủ đề giá vé", "nhóm các mục này theo tháng rồi gửi cho tôi", "overview", "undo",
    ]) expect(matchCanvasIntent(said, everything), said).toBeUndefined();
  });
});

describe("/canvas", () => {
  it("opens it, runs one of its actions, or goes to what the words name", () => {
    expect(canvasCommandIntent("")).toEqual({ kind: "canvas.open" });
    expect(canvasCommandIntent("cạnh")).toEqual({ kind: "canvas.open", canvasPlace: "beside" });
    expect(canvasCommandIntent("beside")).toEqual({ kind: "canvas.open", canvasPlace: "beside" });
    expect(canvasCommandIntent("full screen")).toEqual({ kind: "canvas.open", canvasPlace: "instead" });
    expect(canvasCommandIntent("sắp xếp")).toEqual({ kind: "canvas.arrange" });
    expect(canvasCommandIntent("đóng")).toEqual({ kind: "nav.conversation" });
    expect(canvasCommandIntent("chọn 1-3")).toEqual({ kind: "canvas.select", canvasQuery: "1 đến 3" });
    expect(canvasCommandIntent("ảnh hồi nãy")).toEqual({ kind: "canvas.focus", canvasQuery: "ảnh hồi nãy" });
  });
});
